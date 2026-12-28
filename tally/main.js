'use strict'
// 合符 Tally — logic page.
// Periodically probes same-account Cindy computers and selected SSH hosts with zero tokens,
// reconciles cross-device subscriptions, provider groups, and local smart-route baselines, and
// opens ONE merged triage/sync task only when new host outages or config drift appear.
//
// Host floor: 0.1.174 (deviceSync + agent.hostTools discovery/settings/usage/ssh + cindy.tasks).

const CHANNEL = 'tally'
const SCHEMA = 1
const DEFAULT_INTERVAL = 30
const MIN_INTERVAL = 5
const MAX_INTERVAL = 1440
const TICK_MS = 60 * 1000
const FIRST_PATROL_DELAY_MS = 60 * 1000
const ROLE_CACHE_MS = 24 * 60 * 60 * 1000
const FETCH_CONCURRENCY = 4
const HISTORY_MAX = 12
const MAX_ITEMS_PER_TASK = 40
const ERROR_SNIPPET = 400
const CONTEXT_MAX = 14000
const KV_MAX_BYTES = 60000
const DEFAULT_PROVIDERS = ['openai', 'anthropic']
const MODEL_UNAVAILABLE_CODES = new Set(['ROUTE_UNAVAILABLE', 'MODEL_UNAVAILABLE', 'INVALID_ROUTE', 'PROVIDER_UNAVAILABLE'])
const RETRY_CODES = new Set(['DELIVERY_UNCERTAIN', 'HOST_NOT_READY', 'TASK_BUSY'])

const env = {
  now: () => Date.now(),
  lang: () => {
    try { return String(globalThis.navigator?.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en' } catch { return 'zh' }
  }
}

// ---------------------------------------------------------------- config

function defaultConfig() {
  return {
    intervalMinutes: DEFAULT_INTERVAL,
    deviceScope: 'all',
    selectedDevices: [],
    selectedSshHosts: [],
    sshActiveProbe: true,
    checks: { subscriptions: true, providerGroups: true, routes: true },
    providerIds: [...DEFAULT_PROVIDERS],
    compareAgainstBaseline: true,
    baselineDeviceId: 'local',
    route: null,
    notifyInstruction: '',
    localEnabled: false,
    autoFix: false
  }
}

function normalizeRoute(route) {
  if (!route || typeof route !== 'object') return null
  const { agentKind, providerId, model } = route
  if (typeof agentKind !== 'string' || !agentKind || typeof model !== 'string' || !model) return null
  const out = { agentKind, model, providerId: typeof providerId === 'string' ? providerId : '' }
  out.effort = typeof route.effort === 'string' ? route.effort : ''
  out.fastMode = route.fastMode === true || route.fastMode === 'ultrafast' ? route.fastMode : false
  if (typeof route.agentDeviceId === 'string' && route.agentDeviceId) out.agentDeviceId = route.agentDeviceId
  if (typeof route.modelGroup === 'string' && route.modelGroup) out.modelGroup = route.modelGroup
  return out
}

function uniqueStrings(list, maxLen = 100, itemMax = 200) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const v = raw.trim()
    if (!v || v.length > itemMax || seen.has(v)) continue
    seen.add(v)
    out.push(v)
    if (out.length >= maxLen) break
  }
  return out
}

function normalizeConfig(input, base = defaultConfig()) {
  const src = input && typeof input === 'object' ? input : {}
  const prev = base && typeof base === 'object' ? base : defaultConfig()
  const out = {
    ...defaultConfig(),
    ...prev,
    checks: { ...defaultConfig().checks, ...(prev.checks || {}) },
    providerIds: Array.isArray(prev.providerIds) ? [...prev.providerIds] : [...DEFAULT_PROVIDERS],
    selectedDevices: Array.isArray(prev.selectedDevices) ? [...prev.selectedDevices] : [],
    selectedSshHosts: Array.isArray(prev.selectedSshHosts) ? [...prev.selectedSshHosts] : []
  }
  if (src.intervalMinutes !== undefined) {
    const n = Math.round(Number(src.intervalMinutes))
    out.intervalMinutes = Number.isFinite(n) ? Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n)) : DEFAULT_INTERVAL
  }
  if (src.deviceScope !== undefined) out.deviceScope = src.deviceScope === 'selected' ? 'selected' : 'all'
  if (src.selectedDevices !== undefined) out.selectedDevices = uniqueStrings(src.selectedDevices, 100, 200)
  if (src.selectedSshHosts !== undefined) out.selectedSshHosts = uniqueStrings(src.selectedSshHosts, 100, 200)
  if (src.sshActiveProbe !== undefined) out.sshActiveProbe = src.sshActiveProbe !== false
  if (src.checks && typeof src.checks === 'object') {
    if (src.checks.subscriptions !== undefined) out.checks.subscriptions = src.checks.subscriptions !== false
    if (src.checks.providerGroups !== undefined) out.checks.providerGroups = src.checks.providerGroups !== false
    if (src.checks.routes !== undefined) out.checks.routes = src.checks.routes !== false
  }
  if (src.providerIds !== undefined) {
    const raw = typeof src.providerIds === 'string'
      ? src.providerIds.split(/[\s,]+/)
      : src.providerIds
    out.providerIds = uniqueStrings(raw, 20, 64)
  }
  if (src.compareAgainstBaseline !== undefined) out.compareAgainstBaseline = src.compareAgainstBaseline !== false
  if (src.baselineDeviceId !== undefined) {
    const id = String(src.baselineDeviceId || 'local').trim().slice(0, 200)
    out.baselineDeviceId = id || 'local'
  }
  if (src.route !== undefined) out.route = normalizeRoute(src.route)
  if (src.notifyInstruction !== undefined) out.notifyInstruction = String(src.notifyInstruction || '').slice(0, 1000)
  if (src.localEnabled !== undefined) out.localEnabled = src.localEnabled === true
  if (src.autoFix !== undefined) out.autoFix = src.autoFix === true
  return out
}

function emptyState() {
  return {
    v: SCHEMA,
    config: defaultConfig(),
    baseline: null,
    trackedDevices: [],
    latest: null,
    activeFindings: {},
    latestFindings: [],
    lastCycleAt: 0,
    lastCycle: null,
    history: [],
    pending: null,
    role: null,
    seq: 0
  }
}

// ---------------------------------------------------------------- pure helpers

function codeError(code, message) {
  return Object.assign(new Error(message || code), { code })
}

function snippet(text, max = ERROR_SNIPPET) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

function parseToolResult(result) {
  if (!result || typeof result !== 'object') throw codeError('HOST_CALL_FAILED', 'Empty host tool result')
  const text = Array.isArray(result.content) ? result.content.filter(c => c && c.type === 'text').map(c => c.text).join('') : ''
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  if (result.isError) {
    const code = data?.errorCode || data?.code || 'HOST_TOOL_ERROR'
    throw codeError(code, data?.message || text || code)
  }
  if (data && data.ok === false) throw codeError(data.errorCode || data.code || 'HOST_TOOL_ERROR', data.message || data.errorCode || 'Tool failed')
  return data
}

function sameRoute(a, b) {
  if (!a || !b) return false
  if (a.modelGroup || b.modelGroup) return (a.modelGroup || '') === (b.modelGroup || '')
  return a.agentKind === b.agentKind
    && (a.providerId || '') === (b.providerId || '')
    && a.model === b.model
    && (a.agentDeviceId || '') === (b.agentDeviceId || '')
}

function routeLabel(route, groupName) {
  if (!route) return ''
  if (route.modelGroup) return (groupName || route.modelGroup) + ' · smart route'
  return [route.agentKind, route.providerId, route.model, route.effort, route.fastMode ? 'fast' : '', route.agentDeviceId ? 'remote' : ''].filter(Boolean).join(' / ')
}

function permissionLadder(caps, autoFix) {
  if (!caps || caps.createPermissionMode !== true) return [null]
  return autoFix ? ['bypassPermissions', 'auto', null] : ['auto', null]
}

function isPermissionCap(err) {
  return err?.code === 'PERMISSION_DENIED' || /permission|exceed|cap|not allowed/i.test(String(err?.message || ''))
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const idx = next++
      results[idx] = await fn(items[idx], idx)
    }
  }
  const n = Math.min(Math.max(1, limit), items.length)
  await Promise.all(Array.from({ length: n }, worker))
  return results
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}'
}

// ---------------------------------------------------------------- snapshot normalization

function normalizeDevices(data) {
  const raw = Array.isArray(data?.devices) ? data.devices : []
  const seen = new Set()
  const out = []
  for (const d of raw) {
    if (!d || typeof d !== 'object') continue
    const deviceId = d.local === true ? 'local' : String(d.deviceId || '').trim()
    if (!deviceId || seen.has(deviceId)) continue
    seen.add(deviceId)
    out.push({
      deviceId,
      deviceName: String(d.deviceName || d.name || deviceId).slice(0, 120),
      local: d.local === true || deviceId === 'local',
      online: d.online === true || d.local === true,
      available: d.available === true || d.local === true,
      unavailableReason: d.unavailableReason ? String(d.unavailableReason).slice(0, 80) : ''
    })
  }
  out.sort((a, b) => (a.local === b.local ? a.deviceName.localeCompare(b.deviceName) : (a.local ? -1 : 1)))
  return out
}

function normalizeSshHosts(data) {
  const raw = Array.isArray(data?.hosts) ? data.hosts : []
  const out = []
  for (const h of raw) {
    if (!h || typeof h !== 'object') continue
    const id = String(h.id || '').trim()
    if (!id) continue
    out.push({
      id,
      displayName: String(h.displayName || id).slice(0, 120),
      hostname: String(h.hostname || '').slice(0, 120),
      port: Number(h.port) || 22,
      status: String(h.status || 'unknown').slice(0, 40)
    })
  }
  out.sort((a, b) => a.displayName.localeCompare(b.displayName))
  return out
}

function normalizeSubscriptions(data) {
  const raw = Array.isArray(data?.accounts) ? data.accounts : []
  const out = []
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue
    out.push({
      providerId: String(a.providerId || a.provider || '').slice(0, 80),
      provider: String(a.provider || a.providerId || '').slice(0, 80),
      accountId: String(a.accountId || '').slice(0, 120),
      status: String(a.status || 'unknown').slice(0, 40),
      planType: String(a.plan?.type || '').slice(0, 40),
      usageStatus: String(a.usageStatus || 'unknown').slice(0, 40)
    })
  }
  out.sort((a, b) => `${a.providerId}:${a.accountId}`.localeCompare(`${b.providerId}:${b.accountId}`))
  return out
}

function normalizeProviderGroup(providerId, data) {
  if (!data || typeof data !== 'object') return null
  const cfg = data.config && typeof data.config === 'object' ? data.config : null
  const membersRaw = Array.isArray(data.members) ? data.members : []
  const members = membersRaw.map(m => ({
    key: String(m?.key || m?.id || m?.accountId || m?.providerId || '').slice(0, 120),
    paused: m?.paused === true,
    limit: m?.limit ?? null,
    weight: m?.weight ?? null
  })).sort((a, b) => a.key.localeCompare(b.key))
  if (!cfg && members.length === 0) return { providerId, configured: false, strategy: '', autoSwitch: null, allowFast: null, members: [] }
  return {
    providerId,
    configured: true,
    strategy: String(cfg?.strategy || '').slice(0, 40),
    autoSwitch: typeof cfg?.autoSwitch === 'boolean' ? cfg.autoSwitch : null,
    allowFast: typeof cfg?.allowFast === 'boolean' ? cfg.allowFast : null,
    members
  }
}

function normalizeRoutes(routesData, defaultModelData) {
  const customRoutes = (Array.isArray(routesData?.routes) ? routesData.routes : []).map(r => ({
    id: String(r?.id || '').slice(0, 80),
    name: String(r?.name || '').slice(0, 60),
    strategy: String(r?.strategy || '').slice(0, 32),
    effort: String(r?.effort || '').slice(0, 32),
    models: uniqueStrings(Array.isArray(r?.models) ? r.models : [], 24, 120).sort(),
    sources: Number(r?.sources) || 0
  })).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id))

  const mergedRoutes = (Array.isArray(routesData?.mergedRoutes) ? routesData.mergedRoutes : []).map(r => ({
    id: String(r?.id || '').slice(0, 80),
    name: String(r?.name || '').slice(0, 60),
    strategy: String(r?.strategy || '').slice(0, 32),
    autoSwitch: r?.autoSwitch === true,
    sources: Number(r?.sources) || 0,
    models: Number(r?.models) || 0
  })).sort((a, b) => a.id.localeCompare(b.id))

  const cur = defaultModelData?.current && typeof defaultModelData.current === 'object' ? defaultModelData.current : null
  const defaultModel = cur ? {
    modelGroup: String(cur.modelGroup || '').slice(0, 80),
    modelGroupName: String(cur.modelGroupName || '').slice(0, 60),
    harness: String(cur.harness || '').slice(0, 32),
    providerId: String(cur.providerId || '').slice(0, 120),
    model: String(cur.model || '').slice(0, 120)
  } : null

  const locations = (Array.isArray(defaultModelData?.locations) ? defaultModelData.locations : [])
    .map(loc => String(loc?.provider_device_id || loc?.agent_device_id || '').trim())
    .filter(Boolean)
    .sort()

  return { customRoutes, mergedRoutes, defaultModel, locations }
}

// ---------------------------------------------------------------- diff engine

function monitoredDeviceIds(devices, config, trackedDevices) {
  if (config.deviceScope === 'selected') return new Set(config.selectedDevices || [])
  const set = new Set(Array.isArray(trackedDevices) ? trackedDevices : [])
  for (const d of devices) {
    if (d.online || d.local) set.add(d.deviceId)
  }
  return set
}

function subscriptionProviderSummary(accounts) {
  const byProvider = {}
  for (const a of accounts || []) {
    const p = a.providerId || a.provider || 'unknown'
    if (!byProvider[p]) byProvider[p] = { connected: 0, total: 0, statuses: [] }
    byProvider[p].total += 1
    if (a.status === 'connected') byProvider[p].connected += 1
    byProvider[p].statuses.push(`${a.accountId}:${a.status}`)
  }
  for (const p of Object.keys(byProvider)) byProvider[p].statuses.sort()
  return byProvider
}

function diffFleet({ snapshot, baseline, config, trackedDevices }) {
  const findings = []
  const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : []
  const monitored = monitoredDeviceIds(devices, config, trackedDevices)
  const baseDeviceMap = new Map((baseline?.devices || []).map(d => [d.deviceId, d]))
  const currentDeviceMap = new Map(devices.map(d => [d.deviceId, d]))

  // 1. Cindy host liveness
  for (const deviceId of monitored) {
    const dev = currentDeviceMap.get(deviceId)
    const fallbackName = baseDeviceMap.get(deviceId)?.deviceName || deviceId
    if (!dev) {
      findings.push({
        key: `host_offline:${deviceId}`,
        category: 'host',
        kind: 'host_offline',
        deviceId,
        target: fallbackName,
        fingerprint: 'missing',
        detail: `Device ${fallbackName} is no longer in host_devices`
      })
      continue
    }
    if (!dev.online) {
      findings.push({
        key: `host_offline:${deviceId}`,
        category: 'host',
        kind: 'host_offline',
        deviceId,
        target: dev.deviceName,
        fingerprint: `offline:${dev.unavailableReason || 'OFFLINE'}`,
        detail: `${dev.deviceName} offline (${dev.unavailableReason || 'REMOTE_DEVICE_OFFLINE'})`
      })
    } else if (!dev.available && !dev.local) {
      findings.push({
        key: `host_unavailable:${deviceId}`,
        category: 'host',
        kind: 'host_unavailable',
        deviceId,
        target: dev.deviceName,
        fingerprint: `unavailable:${dev.unavailableReason || 'UNAVAILABLE'}`,
        detail: `${dev.deviceName} online but remote calls unavailable (${dev.unavailableReason || 'UNKNOWN'})`
      })
    }
  }

  // 2. Selected SSH hosts
  for (const probe of snapshot?.ssh || []) {
    if (probe.ok === false) {
      findings.push({
        key: `ssh_unreachable:${probe.id}`,
        category: 'host',
        kind: 'ssh_unreachable',
        target: probe.displayName || probe.id,
        fingerprint: `ssh:${probe.errorCode || probe.status || 'unreachable'}`,
        detail: `SSH ${probe.displayName || probe.id} (${probe.hostname || probe.id}): ${snippet(probe.error || probe.status || 'unreachable', 160)}`
      })
    }
  }

  // 3. Cross-device subscriptions
  if (config.checks?.subscriptions !== false && snapshot?.subscriptions) {
    const baseSubByDevice = baseline?.subscriptions || {}
    const refDeviceId = config.baselineDeviceId || 'local'
    const refAccounts = snapshot.subscriptions[refDeviceId]?.ok ? snapshot.subscriptions[refDeviceId].accounts : null
    const refProviders = refAccounts ? subscriptionProviderSummary(refAccounts) : null

    for (const [deviceId, entry] of Object.entries(snapshot.subscriptions)) {
      if (!monitored.has(deviceId)) continue
      const devName = currentDeviceMap.get(deviceId)?.deviceName || deviceId
      if (!entry || entry.ok !== true) {
        if (entry?.errorCode && entry.errorCode !== 'UNSUPPORTED_CAPABILITY') {
          findings.push({
            key: `sub_error:${deviceId}`,
            category: 'config',
            kind: 'subscription_drift',
            deviceId,
            target: devName,
            fingerprint: `sub_err:${entry.errorCode}`,
            detail: `${devName} subscription read failed (${entry.errorCode})`
          })
        }
        continue
      }
      // Unhealthy connected accounts
      for (const acc of entry.accounts || []) {
        if (acc.status !== 'connected' || acc.usageStatus === 'error') {
          findings.push({
            key: `sub_unhealthy:${deviceId}:${acc.providerId}:${acc.accountId}`,
            category: 'config',
            kind: 'subscription_unhealthy',
            deviceId,
            target: `${devName} · ${acc.providerId}`,
            fingerprint: `${acc.status}:${acc.usageStatus}`,
            detail: `${devName} subscription ${acc.providerId}/${acc.accountId} status=${acc.status} usage=${acc.usageStatus}`
          })
        }
      }
      // Compare against device's accepted baseline
      const prevEntry = baseSubByDevice[deviceId]
      if (prevEntry && prevEntry.ok === true) {
        const curSummary = subscriptionProviderSummary(entry.accounts)
        const prevSummary = subscriptionProviderSummary(prevEntry.accounts)
        const curFp = stableJson(curSummary)
        const prevFp = stableJson(prevSummary)
        if (curFp !== prevFp) {
          const allProviders = [...new Set([...Object.keys(curSummary), ...Object.keys(prevSummary)])].sort()
          const diffs = allProviders
            .filter(p => stableJson(curSummary[p] || null) !== stableJson(prevSummary[p] || null))
            .map(p => `${p}: ${prevSummary[p]?.connected ?? 0}→${curSummary[p]?.connected ?? 0} connected`)
          findings.push({
            key: `sub_drift:${deviceId}`,
            category: 'config',
            kind: 'subscription_drift',
            deviceId,
            target: devName,
            fingerprint: curFp,
            detail: `${devName} subscription drift vs baseline (${diffs.join('; ')})`
          })
        }
      } else if (config.compareAgainstBaseline && refProviders && deviceId !== refDeviceId) {
        // Device had no baseline entry yet: compare provider coverage against reference baseline device
        const curSummary = subscriptionProviderSummary(entry.accounts)
        const missing = Object.keys(refProviders).filter(p => (refProviders[p].connected > 0) && ((curSummary[p]?.connected || 0) === 0))
        if (missing.length > 0) {
          findings.push({
            key: `sub_ref_drift:${deviceId}`,
            category: 'config',
            kind: 'subscription_drift',
            deviceId,
            target: devName,
            fingerprint: missing.sort().join(','),
            detail: `${devName} missing connected provider(s) present on baseline host: ${missing.join(', ')}`
          })
        }
      }
    }
  }

  // 4. Cross-device provider groups
  if (config.checks?.providerGroups !== false && snapshot?.providerGroups) {
    const refDeviceId = config.baselineDeviceId || 'local'
    const refGroups = snapshot.providerGroups[refDeviceId] || {}
    const baseGroupsByDevice = baseline?.providerGroups || {}

    for (const [deviceId, groups] of Object.entries(snapshot.providerGroups)) {
      if (!monitored.has(deviceId)) continue
      const devName = currentDeviceMap.get(deviceId)?.deviceName || deviceId
      for (const [providerId, cur] of Object.entries(groups || {})) {
        if (!cur || cur.ok !== true) continue
        const curShape = {
          configured: cur.group?.configured === true,
          strategy: cur.group?.strategy || '',
          autoSwitch: cur.group?.autoSwitch ?? null,
          allowFast: cur.group?.allowFast ?? null,
          memberCount: (cur.group?.members || []).length,
          pausedCount: (cur.group?.members || []).filter(m => m.paused).length
        }
        const curFp = stableJson(curShape)
        const prev = baseGroupsByDevice[deviceId]?.[providerId]
        if (prev && prev.ok === true) {
          const prevShape = {
            configured: prev.group?.configured === true,
            strategy: prev.group?.strategy || '',
            autoSwitch: prev.group?.autoSwitch ?? null,
            allowFast: prev.group?.allowFast ?? null,
            memberCount: (prev.group?.members || []).length,
            pausedCount: (prev.group?.members || []).filter(m => m.paused).length
          }
          if (curFp !== stableJson(prevShape)) {
            findings.push({
              key: `pg_drift:${deviceId}:${providerId}`,
              category: 'config',
              kind: 'provider_group_drift',
              deviceId,
              target: `${devName} · ${providerId}`,
              fingerprint: curFp,
              detail: `${devName} provider group "${providerId}" changed (${prevShape.strategy || 'none'}/${prevShape.memberCount}→${curShape.strategy || 'none'}/${curShape.memberCount})`
            })
            continue
          }
        }
        if (config.compareAgainstBaseline && deviceId !== refDeviceId && refGroups[providerId]?.ok === true) {
          const refG = refGroups[providerId].group
          const refShape = {
            configured: refG?.configured === true,
            strategy: refG?.strategy || '',
            autoSwitch: refG?.autoSwitch ?? null,
            allowFast: refG?.allowFast ?? null,
            memberCount: (refG?.members || []).length,
            pausedCount: (refG?.members || []).filter(m => m.paused).length
          }
          if (curFp !== stableJson(refShape)) {
            findings.push({
              key: `pg_ref_drift:${deviceId}:${providerId}`,
              category: 'config',
              kind: 'provider_group_drift',
              deviceId,
              target: `${devName} · ${providerId}`,
              fingerprint: `${curFp}|ref:${stableJson(refShape)}`,
              detail: `${devName} provider group "${providerId}" differs from baseline host (strategy=${curShape.strategy || 'none'} vs ${refShape.strategy || 'none'}, members=${curShape.memberCount} vs ${refShape.memberCount})`
            })
          }
        }
      }
    }
  }

  // 5. Local smart routes & cross-device route location reachability
  if (config.checks?.routes !== false && snapshot?.routes && snapshot.routes.ok === true) {
    const curRoutes = snapshot.routes.data
    const baseRoutes = baseline?.routes?.ok === true ? baseline.routes.data : null
    if (baseRoutes) {
      const baseCustomMap = new Map((baseRoutes.customRoutes || []).map(r => [r.name || r.id, r]))
      const curCustomMap = new Map((curRoutes.customRoutes || []).map(r => [r.name || r.id, r]))
      const allRouteKeys = [...new Set([...baseCustomMap.keys(), ...curCustomMap.keys()])].sort()
      for (const rk of allRouteKeys) {
        const b = baseCustomMap.get(rk)
        const c = curCustomMap.get(rk)
        if (!c) {
          findings.push({
            key: `route_drift:${rk}`,
            category: 'config',
            kind: 'route_drift',
            target: rk,
            fingerprint: 'removed',
            detail: `Custom route "${rk}" removed compared to baseline`
          })
        } else if (!b) {
          findings.push({
            key: `route_drift:${rk}`,
            category: 'config',
            kind: 'route_drift',
            target: rk,
            fingerprint: `added:${stableJson(c)}`,
            detail: `Custom route "${rk}" added (strategy=${c.strategy}, sources=${c.sources})`
          })
        } else {
          const bNorm = { strategy: b.strategy, effort: b.effort, models: b.models, sources: b.sources }
          const cNorm = { strategy: c.strategy, effort: c.effort, models: c.models, sources: c.sources }
          if (stableJson(bNorm) !== stableJson(cNorm)) {
            findings.push({
              key: `route_drift:${rk}`,
              category: 'config',
              kind: 'route_drift',
              target: rk,
              fingerprint: stableJson(cNorm),
              detail: `Custom route "${rk}" drifted (strategy ${b.strategy}→${c.strategy}, effort ${b.effort}→${c.effort}, sources ${b.sources}→${c.sources})`
            })
          }
        }
      }
      if (stableJson(baseRoutes.defaultModel) !== stableJson(curRoutes.defaultModel)) {
        const prevLabel = baseRoutes.defaultModel?.modelGroupName || baseRoutes.defaultModel?.model || 'none'
        const curLabel = curRoutes.defaultModel?.modelGroupName || curRoutes.defaultModel?.model || 'none'
        findings.push({
          key: 'route_default_model',
          category: 'config',
          kind: 'route_drift',
          target: 'default-model',
          fingerprint: stableJson(curRoutes.defaultModel),
          detail: `Default model changed: ${prevLabel} → ${curLabel}`
        })
      }
    }
    // Check whether monitored online non-local computers appear in model routing locations
    const locSet = new Set(curRoutes.locations || [])
    if (locSet.size > 0) {
      for (const dev of devices) {
        if (!monitored.has(dev.deviceId) || dev.local || !dev.online || !dev.available) continue
        if (baseline?.routes?.ok === true && (baseline.routes.data?.locations || []).includes(dev.deviceId) && !locSet.has(dev.deviceId)) {
          findings.push({
            key: `route_loc_missing:${dev.deviceId}`,
            category: 'config',
            kind: 'route_location_missing',
            deviceId: dev.deviceId,
            target: dev.deviceName,
            fingerprint: 'missing_location',
            detail: `${dev.deviceName} is online but missing from available model routing locations`
          })
        }
      }
    }
  }

  findings.sort((a, b) => a.key.localeCompare(b.key))
  const hosts = findings.filter(f => f.category === 'host').length
  const configDrift = findings.filter(f => f.category === 'config').length
  return { findings, summary: { total: findings.length, hosts, configDrift } }
}

// ---------------------------------------------------------------- task prompt

function buildTaskMessage({ findings, snapshot, patrolAt, hostName, notifyInstruction, lang, autoFix }) {
  const zh = lang === 'zh'
  const shown = findings.slice(0, MAX_ITEMS_PER_TASK)
  const omitted = findings.length - shown.length
  const hostCount = findings.filter(f => f.category === 'host').length
  const driftCount = findings.filter(f => f.category === 'config').length

  const text = zh
    ? [
        `合符 Tally 于 ${new Date(patrolAt).toISOString()} 在巡查主机${hostName ? `（${hostName}）` : ''}发现 ${findings.length} 项多机异常（主机探活 ${hostCount}、配置漂移 ${driftCount}）。`,
        autoFix
          ? '本轮已开启自动同步/修复模式：请先核实每项离线主机或配置漂移的真实原因，再执行安全范围内的修复或跨机配置同步，并在修复后只读复验一次。严禁删除账号、路由或用户数据，严禁暴露凭证或私钥，也不要新建或改动定时任务。'
          : '本轮为只读排查模式：请仅使用只读工具核实离线原因、SSH 连接状态与配置漂移差异，给出可执行的恢复或同步建议；不要修改任何配置、路由、供应商设置、文件或定时任务。',
        notifyInstruction
          ? `排查完成后，请严格按以下通知方式发送简明摘要：\n${notifyInstruction}`
          : '无需发送外部通知，在当前对话清晰汇总结论即可。'
      ].join('\n\n')
    : [
        `Tally detected ${findings.length} fleet issue(s) at ${new Date(patrolAt).toISOString()}${hostName ? ` on patrol host (${hostName})` : ''} (${hostCount} host liveness, ${driftCount} config drift).`,
        autoFix
          ? 'Auto-fix / sync is enabled for this run: verify the root cause of each offline host or configuration drift, apply safe reconciliation or recovery steps, and verify with a read-only check. Never delete accounts, routes, or user data, never expose credentials, and do not create or modify schedules.'
          : 'Read-only triage mode: inspect the cause of each host outage or configuration drift using read-only tools and provide actionable remediation steps. Do not modify routes, provider settings, files, or schedules.',
        notifyInstruction
          ? `After triage, send a concise summary using the notification instruction below:\n${notifyInstruction}`
          : 'No external notification requested; summarize clearly in this conversation.'
      ].join('\n\n')

  const lines = [
    `## Tally Findings (${shown.length}${omitted > 0 ? ` shown, ${omitted} omitted` : ''})`,
    ...shown.map((f, i) => `${i + 1}. [${f.kind}] ${f.target} — ${f.detail}`)
  ]
  const devs = (snapshot?.devices || []).filter(d => d.online || !d.available).slice(0, 20)
  if (devs.length) {
    lines.push('', '## Host Matrix Snapshot')
    for (const d of devs) {
      lines.push(`- ${d.deviceName} (${d.deviceId}): online=${d.online}, available=${d.available}${d.unavailableReason ? `, reason=${d.unavailableReason}` : ''}`)
    }
  }
  const ssh = (snapshot?.ssh || []).slice(0, 20)
  if (ssh.length) {
    lines.push('', '## SSH Probes')
    for (const s of ssh) {
      lines.push(`- ${s.displayName || s.id} (${s.hostname || s.id}): ok=${s.ok}, status=${s.status}${s.latencyMs != null ? `, rtt=${s.latencyMs}ms` : ''}${s.error ? `, error=${snippet(s.error, 120)}` : ''}`)
    }
  }
  return { text, context: lines.join('\n').slice(0, CONTEXT_MAX) }
}

// ---------------------------------------------------------------- runtime

function createTally(cindy, overrides = {}) {
  const fetchFn = overrides.fetch || globalThis.fetch
  const now = overrides.now || env.now
  const lang = overrides.lang || env.lang

  let state = emptyState()
  let loaded = false
  let patrolling = false
  let channel = null
  let cachedGroupName = ''
  const answered = new Map()

  function nextDueAt() {
    if (!state.lastCycleAt) return now() + FIRST_PATROL_DELAY_MS
    return state.lastCycleAt + state.config.intervalMinutes * 60 * 1000
  }

  function compactSnapshot(snap) {
    if (!snap) return null
    return {
      at: snap.at,
      devices: (snap.devices || []).slice(0, 40),
      ssh: (snap.ssh || []).slice(0, 30),
      subscriptions: snap.subscriptions || {},
      providerGroups: snap.providerGroups || {},
      routes: snap.routes || null
    }
  }

  function serializeState() {
    const copy = {
      ...state,
      baseline: compactSnapshot(state.baseline),
      latest: compactSnapshot(state.latest),
      history: (state.history || []).slice(0, HISTORY_MAX),
      latestFindings: (state.latestFindings || []).slice(0, 60)
    }
    let body = JSON.stringify(copy)
    while (body.length > KV_MAX_BYTES && copy.history.length > 1) {
      copy.history.pop()
      body = JSON.stringify(copy)
    }
    if (body.length > KV_MAX_BYTES && copy.latest) {
      copy.latest = { at: copy.latest.at, devices: copy.latest.devices, ssh: copy.latest.ssh }
      body = JSON.stringify(copy)
    }
    return body
  }

  async function persist() {
    const body = serializeState()
    const res = await fetchFn('/kv', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body })
    if (!res || res.ok === false) throw codeError('KV_WRITE_FAILED', 'Failed to save state')
  }

  async function load() {
    try {
      const res = await fetchFn('/kv')
      if (res && res.ok) {
        const raw = await res.json()
        if (raw && typeof raw === 'object' && raw.v === SCHEMA) {
          state = {
            ...emptyState(),
            ...raw,
            config: normalizeConfig(raw.config),
            trackedDevices: uniqueStrings(raw.trackedDevices, 100, 200),
            activeFindings: raw.activeFindings && typeof raw.activeFindings === 'object' ? raw.activeFindings : {},
            latestFindings: Array.isArray(raw.latestFindings) ? raw.latestFindings : [],
            history: Array.isArray(raw.history) ? raw.history.slice(0, HISTORY_MAX) : []
          }
        }
      }
    } catch { /* start clean */ }
    loaded = true
    return state
  }

  function publicState() {
    return {
      config: state.config,
      baselineAt: state.baseline?.at || 0,
      trackedDevices: state.trackedDevices,
      latest: state.latest,
      latestFindings: state.latestFindings,
      activeCount: Object.keys(state.activeFindings || {}).length,
      lastCycleAt: state.lastCycleAt,
      lastCycle: state.lastCycle,
      history: state.history,
      nextDueAt: nextDueAt(),
      patrolling,
      routeLabel: routeLabel(state.config.route, cachedGroupName)
    }
  }

  function broadcastState() {
    if (!channel) return
    try { channel.postMessage({ type: 'state', data: publicState() }) } catch { /* ignore */ }
  }

  async function callHost(server, tool, args = {}) {
    if (typeof cindy.host?.call !== 'function') throw codeError('HOST_TOOLS_UNSUPPORTED', 'cindy.host.call unavailable')
    return parseToolResult(await cindy.host.call(server, tool, args))
  }

  async function resolveGroupName() {
    const mg = state.config.route?.modelGroup
    if (!mg) { cachedGroupName = ''; return }
    try {
      const data = await callHost('cindy_helper', 'manage_custom_routes', { change: { action: 'list' } })
      const hit = (data?.routes || []).find(r => r.id === mg) || (data?.mergedRoutes || []).find(r => r.id === mg)
      if (hit?.name) cachedGroupName = hit.name
    } catch { /* optional */ }
  }

  async function resolveRole() {
    if (typeof cindy.deviceSync === 'function') {
      let r
      try { r = await cindy.deviceSync({ op: 'automationHost' }) } catch (err) { r = { ok: false, errorCode: err?.code || 'SYNC_ERROR' } }
      if (r && r.ok === true) {
        const role = { mode: 'account', active: r.isPrimary === true, selected: r.selected === true, deviceName: r.deviceName || '', deviceId: r.deviceId || '', revision: r.revision, at: now() }
        state.role = role
        return role
      }
      const code = r?.errorCode || 'SYNC_ERROR'
      if (code !== 'UNSUPPORTED_CAPABILITY') {
        const cached = state.role
        if (cached?.mode === 'account' && now() - (cached.at || 0) < ROLE_CACHE_MS) return { ...cached, stale: true, error: code }
        return { mode: 'account', active: false, error: code }
      }
    }
    return { mode: 'local', active: state.config.localEnabled === true }
  }

  async function selectHost(useThisDevice) {
    const current = await resolveRole()
    if (current.mode !== 'account') {
      state.config = normalizeConfig({ localEnabled: useThisDevice }, state.config)
      await persist()
      broadcastState()
      return resolveRole()
    }
    const r = await cindy.deviceSync({ op: 'selectAutomationHost', revision: current.revision ?? 0, useThisDevice })
    if (!r || r.ok !== true) throw codeError(r?.errorCode || 'SYNC_ERROR', r?.errorCode || 'Host selection failed')
    state.role = null
    const role = await resolveRole()
    await persist()
    broadcastState()
    return role
  }

  async function listInventory() {
    let devices = []
    let devicesError = ''
    try {
      devices = normalizeDevices(await callHost('cindy_helper', 'host_devices', {}))
    } catch (err) {
      devicesError = err?.code || snippet(err?.message, 120)
    }
    let sshHosts = []
    let sshError = ''
    try {
      sshHosts = normalizeSshHosts(await callHost('cindy_ssh', 'ssh_list_hosts', {}))
    } catch (err) {
      sshError = err?.code || snippet(err?.message, 120)
    }
    return { devices, devicesError, sshHosts, sshError }
  }

  async function collectSnapshot(opts = {}) {
    const at = now()
    const cfg = state.config
    const includeSsh = opts.includeSsh !== undefined ? opts.includeSsh === true : cfg.selectedSshHosts.length > 0
    const devicesData = await callHost('cindy_helper', 'host_devices', {})
    const devices = normalizeDevices(devicesData)
    const monitored = monitoredDeviceIds(devices, cfg, state.trackedDevices)
    const onlineMonitored = devices.filter(d => monitored.has(d.deviceId) && d.online && (d.local || d.available))

    // SSH probes (only explicitly selected SSH hosts)
    const ssh = []
    if (includeSsh && cfg.selectedSshHosts.length > 0) {
      let sshCatalog = []
      let sshAvailable = true
      try {
        sshCatalog = normalizeSshHosts(await callHost('cindy_ssh', 'ssh_list_hosts', {}))
      } catch (err) {
        sshAvailable = false
        for (const id of cfg.selectedSshHosts) {
          ssh.push({ id, displayName: id, hostname: '', ok: false, status: 'error', errorCode: err?.code || 'SSH_UNAVAILABLE', error: snippet(err?.message, 160), latencyMs: null })
        }
      }
      if (sshAvailable) {
        const byId = new Map(sshCatalog.map(h => [h.id, h]))
        const probed = await mapLimit(cfg.selectedSshHosts, FETCH_CONCURRENCY, async hostId => {
          const meta = byId.get(hostId) || { id: hostId, displayName: hostId, hostname: '', status: 'unknown' }
          const t0 = now()
          try {
            const st = await callHost('cindy_ssh', 'ssh_host_status', { host: hostId })
            const status = String(st?.status || meta.status || 'unknown')
            if (!cfg.sshActiveProbe) {
              const ok = status === 'ready' || status === 'connected'
              return { id: hostId, displayName: meta.displayName, hostname: meta.hostname, ok, status, errorCode: ok ? '' : 'SSH_NOT_READY', error: ok ? '' : String(st?.lastError || status), latencyMs: now() - t0 }
            }
            const execRes = await callHost('cindy_ssh', 'ssh_exec', { host: hostId, command: 'echo tally-ok', timeout: 15 })
            const exitCode = Number(execRes?.exitCode ?? -1)
            const stdout = String(execRes?.stdout || '').trim()
            const ok = exitCode === 0 && stdout.includes('tally-ok')
            return {
              id: hostId,
              displayName: meta.displayName,
              hostname: meta.hostname,
              ok,
              status: ok ? 'ready' : status,
              errorCode: ok ? '' : `EXIT_${exitCode}`,
              error: ok ? '' : snippet(execRes?.stderr || execRes?.stdout || `exitCode=${exitCode}`, 160),
              latencyMs: now() - t0
            }
          } catch (err) {
            return {
              id: hostId,
              displayName: meta.displayName,
              hostname: meta.hostname,
              ok: false,
              status: 'error',
              errorCode: err?.code || 'SSH_PROBE_FAILED',
              error: snippet(err?.message, 160),
              latencyMs: now() - t0
            }
          }
        })
        ssh.push(...probed)
      }
    }

    // Cross-device subscriptions
    const subscriptions = {}
    if (cfg.checks.subscriptions) {
      await mapLimit(onlineMonitored, FETCH_CONCURRENCY, async dev => {
        try {
          const args = dev.local ? {} : { device: dev.deviceId }
          const data = await callHost('cindy_helper', 'get_subscription_usage', args)
          subscriptions[dev.deviceId] = { ok: true, accounts: normalizeSubscriptions(data) }
        } catch (err) {
          subscriptions[dev.deviceId] = { ok: false, errorCode: err?.code || 'USAGE_ERROR', error: snippet(err?.message, 120) }
        }
      })
    }

    // Cross-device provider groups
    const providerGroups = {}
    if (cfg.checks.providerGroups && cfg.providerIds.length > 0) {
      const pairs = []
      for (const dev of onlineMonitored) {
        for (const providerId of cfg.providerIds) pairs.push({ dev, providerId })
      }
      await mapLimit(pairs, FETCH_CONCURRENCY, async ({ dev, providerId }) => {
        if (!providerGroups[dev.deviceId]) providerGroups[dev.deviceId] = {}
        try {
          const args = dev.local ? { providerId } : { providerId, device: dev.deviceId }
          const data = await callHost('cindy_helper', 'get_provider_group', args)
          providerGroups[dev.deviceId][providerId] = { ok: true, group: normalizeProviderGroup(providerId, data) }
        } catch (err) {
          providerGroups[dev.deviceId][providerId] = { ok: false, errorCode: err?.code || 'GROUP_ERROR' }
        }
      })
    }

    // Local smart routes + default model + routing locations
    let routes = null
    if (cfg.checks.routes) {
      try {
        const [routesData, defaultModelData] = await Promise.all([
          callHost('cindy_helper', 'manage_custom_routes', { change: { action: 'list' } }),
          callHost('cindy_helper', 'get_app_default_model', {}).catch(() => null)
        ])
        routes = { ok: true, data: normalizeRoutes(routesData, defaultModelData) }
      } catch (err) {
        routes = { ok: false, errorCode: err?.code || 'ROUTES_ERROR', error: snippet(err?.message, 120) }
      }
    }

    return { at, devices, ssh, subscriptions, providerGroups, routes }
  }

  async function taskCaps() {
    if (!cindy.tasks || typeof cindy.tasks.capabilities !== 'function') return null
    try { return await cindy.tasks.capabilities() } catch { return null }
  }

  async function dispatch(findings, snapshot, patrolAt, role, cycleId, reuse) {
    const route = reuse ? reuse.route : state.config.route
    if (!route) return { status: 'skipped', reason: 'no-model' }
    const caps = await taskCaps()
    if (!caps) return { status: 'skipped', reason: 'tasks-unsupported' }
    const ops = Array.isArray(caps.operations) ? caps.operations : []
    if (route.agentDeviceId && caps.remoteRoutes !== true) return { status: 'skipped', reason: 'model-unavailable' }
    if (!reuse && !route.agentDeviceId && !route.modelGroup && (ops.length === 0 || ops.includes('models')) && typeof cindy.tasks.models === 'function') {
      try {
        const list = await cindy.tasks.models()
        const items = Array.isArray(list?.models) ? list.models : Array.isArray(list) ? list : []
        if (items.length && !items.some(m => sameRoute(m.route || m, route))) return { status: 'skipped', reason: 'model-unavailable' }
      } catch { /* create re-validates */ }
    }

    const pending = reuse || (() => {
      const autoFix = state.config.autoFix === true
      const message = buildTaskMessage({ findings, snapshot, patrolAt, hostName: role.deviceName || '', notifyInstruction: state.config.notifyInstruction, lang: lang(), autoFix })
      const stamp = new Date(patrolAt).toISOString().slice(0, 16).replace('T', ' ')
      return {
        cycleId,
        createKey: `tally-${cycleId}-create`,
        sendKey: `tally-${cycleId}-send`,
        title: (lang() === 'zh' ? (autoFix ? '合符 · 多机同步与修复 · ' : '合符 · 多机异常排查 · ') : (autoFix ? 'Tally · fleet sync & fix · ' : 'Tally · fleet triage · ')) + stamp + ' UTC',
        text: message.text,
        context: message.context,
        route,
        autoFix,
        permIdx: 0,
        taskId: null
      }
    })()

    state.pending = pending
    await persist()
    try {
      if (!pending.taskId) {
        const ladder = permissionLadder(caps, pending.autoFix)
        let task
        for (;;) {
          const mode = ladder[pending.permIdx || 0]
          const args = { requestKey: pending.createKey, title: pending.title, route: pending.route }
          if (mode) args.permissionMode = mode
          try {
            task = await cindy.tasks.create(args)
            break
          } catch (err) {
            if (!mode || !isPermissionCap(err)) throw err
            pending.permIdx = (pending.permIdx || 0) + 1
            pending.createKey = pending.createKey.replace(/-p\d+$/, '') + '-p' + pending.permIdx
            await persist()
          }
        }
        pending.permission = ladder[pending.permIdx || 0] || 'default'
        pending.taskId = task.taskId
        pending.revision = task.revision
        await persist()
      }
      const sendArgs = { taskId: pending.taskId, requestKey: pending.sendKey, text: pending.text }
      if (pending.revision !== undefined) sendArgs.expectedRevision = pending.revision
      if (caps.messageContext === true) sendArgs.context = pending.context
      else sendArgs.text = (pending.text + '\n\n' + pending.context).slice(0, 32000)
      const run = await cindy.tasks.send(sendArgs)
      state.pending = null
      return { status: 'dispatched', taskId: pending.taskId, runId: run?.runId || '', title: pending.title, openable: ops.includes('open'), autoFix: pending.autoFix === true, permission: pending.permission || 'default' }
    } catch (err) {
      const code = err?.code || 'TASK_FAILED'
      if (MODEL_UNAVAILABLE_CODES.has(code)) { state.pending = null; return { status: 'skipped', reason: 'model-unavailable', code } }
      if (RETRY_CODES.has(code) || err?.retryable === true) return { status: 'retry', code, taskId: pending.taskId }
      state.pending = null
      return { status: 'failed', code, message: snippet(err?.message, 200), taskId: pending.taskId }
    }
  }

  async function signal(outcome, findings) {
    const zh = lang() === 'zh'
    const n = findings.length
    const kind = outcome.autoFix ? (zh ? '同步修复任务' : 'sync task') : (zh ? '排查任务' : 'triage task')
    let summary
    if (outcome.status === 'dispatched' && outcome.permission === 'default') summary = zh ? `发现 ${n} 项多机异常，已新建${kind}（默认权限）` : `${n} fleet issue(s); ${kind} opened with default permission`
    else if (outcome.status === 'dispatched' && outcome.autoFix && outcome.permission !== 'bypassPermissions') summary = zh ? `发现 ${n} 项多机异常，已新建同步任务（权限受限为自动审批）` : `${n} fleet issue(s); sync task capped at Auto approval`
    else if (outcome.status === 'dispatched') summary = zh ? `发现 ${n} 项多机异常，已新建${kind}` : `${n} fleet issue(s); ${kind} opened`
    else if (outcome.reason === 'no-model') summary = zh ? `发现 ${n} 项多机异常；未选模型，仅在面板记录` : `${n} fleet issue(s); no model selected`
    else if (outcome.reason === 'model-unavailable') summary = zh ? `发现 ${n} 项多机异常；所选模型不可用，已跳过` : `${n} fleet issue(s); selected model unavailable`
    else if (outcome.status === 'retry') summary = zh ? `发现 ${n} 项多机异常；任务状态未知，下轮重试` : `${n} fleet issue(s); task pending, retrying next patrol`
    else summary = zh ? `发现 ${n} 项多机异常；未能新建任务` : `${n} fleet issue(s); task could not be created`
    try { await cindy.send({ type: 'badge', unread: true, summary: summary.slice(0, 80) }) } catch { /* optional */ }
    if (outcome.status !== 'dispatched') {
      try { await cindy.send({ type: 'notify', text: (zh ? '合符：' : 'Tally: ') + summary, tone: 'warning' }) } catch { /* optional */ }
    }
  }

  async function finishCycle(cycle) {
    state.lastCycle = cycle
    state.lastCycleAt = cycle.at
    await persist()
    broadcastState()
    return cycle
  }

  async function patrolOnce(trigger, opts = {}) {
    if (!loaded) await load()
    const patrolAt = now()
    const role = await resolveRole()
    const readOnlyCheck = opts.readOnly === true
    const cycle = { at: patrolAt, trigger, role: role.mode, host: role.deviceName || '', status: 'ok', devices: 0, online: 0, sshChecked: 0, hostIssues: 0, configDrift: 0, newIssues: 0, recovered: 0, items: [], outcome: null }

    if (!readOnlyCheck && !role.active) {
      cycle.status = 'not-host'
      return finishCycle(cycle)
    }

    if (!readOnlyCheck && state.pending) {
      const outcome = await dispatch([], state.latest, patrolAt, role, state.pending.cycleId, state.pending)
      cycle.status = outcome.status === 'retry' ? 'waiting-previous' : 'ok'
      cycle.outcome = outcome
      if (outcome.status === 'retry') return finishCycle(cycle)
    }

    let snapshot
    try {
      snapshot = await collectSnapshot({ includeSsh: opts.includeSsh })
    } catch (err) {
      cycle.status = 'error'
      cycle.error = err?.code || snippet(err?.message, 160)
      return finishCycle(cycle)
    }

    state.latest = snapshot
    cycle.devices = snapshot.devices.length
    cycle.online = snapshot.devices.filter(d => d.online).length
    cycle.sshChecked = snapshot.ssh.length

    // Auto-track newly seen online devices in 'all' mode
    if (state.config.deviceScope === 'all') {
      const tracked = new Set(state.trackedDevices)
      for (const d of snapshot.devices) {
        if (d.online || d.local) tracked.add(d.deviceId)
      }
      state.trackedDevices = [...tracked]
    }

    // First patrol establishes baseline cleanly without flooding past drift
    if (!state.baseline) {
      state.baseline = snapshot
      state.activeFindings = {}
      state.latestFindings = []
      cycle.status = 'baseline'
      return finishCycle(cycle)
    }

    const { findings, summary } = diffFleet({ snapshot, baseline: state.baseline, config: state.config, trackedDevices: state.trackedDevices })
    state.latestFindings = findings
    cycle.hostIssues = summary.hosts
    cycle.configDrift = summary.configDrift

    const prevMap = state.activeFindings || {}
    const nextMap = {}
    const newFindings = []
    for (const f of findings) {
      nextMap[f.key] = f.fingerprint
      if (prevMap[f.key] !== f.fingerprint) newFindings.push(f)
    }
    const recoveredKeys = Object.keys(prevMap).filter(k => !Object.prototype.hasOwnProperty.call(nextMap, k))
    cycle.newIssues = newFindings.length
    cycle.recovered = recoveredKeys.length
    cycle.items = findings.slice(0, MAX_ITEMS_PER_TASK)

    if (readOnlyCheck) {
      cycle.status = findings.length > 0 ? 'drift' : 'ok'
      return finishCycle(cycle)
    }

    state.activeFindings = nextMap
    if (newFindings.length > 0) {
      state.seq = (state.seq || 0) + 1
      const outcome = await dispatch(newFindings, snapshot, patrolAt, role, state.seq, null)
      cycle.outcome = outcome
      cycle.status = 'drift'
      state.history = [{ at: patrolAt, hostIssues: summary.hosts, configDrift: summary.configDrift, newIssues: newFindings.length, recovered: recoveredKeys.length, items: newFindings.slice(0, MAX_ITEMS_PER_TASK), outcome }, ...(state.history || [])].slice(0, HISTORY_MAX)
      await signal(outcome, newFindings)
    } else if (findings.length === 0) {
      try { await cindy.send({ type: 'badge', unread: false }) } catch { /* optional */ }
    } else {
      cycle.status = 'drift'
    }
    return finishCycle(cycle)
  }

  async function patrol(trigger, opts = {}) {
    if (patrolling) throw codeError('PATROL_RUNNING', 'A check is already running')
    patrolling = true
    broadcastState()
    try { return await patrolOnce(trigger, opts) } finally { patrolling = false; broadcastState() }
  }

  async function acceptBaseline({ refresh = true } = {}) {
    if (!loaded) await load()
    let snapshot = state.latest
    if (refresh || !snapshot) snapshot = await collectSnapshot()
    state.latest = snapshot
    state.baseline = snapshot
    state.trackedDevices = snapshot.devices.filter(d => d.online || d.local).map(d => d.deviceId)
    state.activeFindings = {}
    state.latestFindings = []
    await persist()
    try { await cindy.send({ type: 'badge', unread: false }) } catch { /* optional */ }
    broadcastState()
    return { ok: true, baselineAt: snapshot.at, trackedDevices: state.trackedDevices.length, sshChecked: snapshot.ssh.length }
  }

  async function reconcile({ dryRun = false, scope = 'all' } = {}) {
    if (!loaded) await load()
    const role = await resolveRole()
    const all = Array.isArray(state.latestFindings) ? state.latestFindings : []
    const filtered = all.filter(f => scope === 'all' || (scope === 'hosts' && f.category === 'host') || (scope === 'config' && f.category === 'config'))
    if (filtered.length === 0) return { ok: true, dryRun: !!dryRun, count: 0, findings: [], message: 'No active findings in requested scope.' }
    const patrolAt = now()
    const message = buildTaskMessage({ findings: filtered, snapshot: state.latest, patrolAt, hostName: role.deviceName || '', notifyInstruction: state.config.notifyInstruction, lang: lang(), autoFix: state.config.autoFix === true })
    if (dryRun) {
      return { ok: true, dryRun: true, count: filtered.length, findings: filtered, autoFix: state.config.autoFix === true, route: state.config.route, promptPreview: message.text }
    }
    state.seq = (state.seq || 0) + 1
    const outcome = await dispatch(filtered, state.latest, patrolAt, role, state.seq, null)
    state.history = [{ at: patrolAt, hostIssues: filtered.filter(f => f.category === 'host').length, configDrift: filtered.filter(f => f.category === 'config').length, newIssues: filtered.length, recovered: 0, items: filtered.slice(0, MAX_ITEMS_PER_TASK), outcome }, ...(state.history || [])].slice(0, HISTORY_MAX)
    await persist()
    broadcastState()
    return { ok: outcome.status === 'dispatched', dryRun: false, count: filtered.length, findings: filtered, outcome }
  }

  async function setAutoFix(enable) {
    if (!loaded) await load()
    if (!enable) {
      state.config = normalizeConfig({ autoFix: false }, state.config)
      await persist()
      broadcastState()
      return publicState()
    }
    if (typeof cindy.confirm !== 'function') throw codeError('CONFIRM_UNAVAILABLE', 'cindy.confirm unavailable')
    const zh = lang() === 'zh'
    const res = await cindy.confirm({
      title: zh ? '开启自动同步与修复？' : 'Enable auto-sync and fix?',
      message: zh
        ? '开启后，合符新建的排查任务将以「完全访问」权限运行，可跨机同步路由/供应商配置并尝试恢复异常服务，但提示词仍禁止删除账号、路由或泄露凭证。'
        : 'When enabled, Tally tasks run with Full access to reconcile configurations across computers and recover services. Deleting accounts/routes or exposing credentials remains forbidden.',
      confirmText: zh ? '确认开启' : 'Enable',
      cancelText: zh ? '保持只读' : 'Keep read-only',
      destructive: true
    })
    if (res?.confirmed === true) {
      state.config = normalizeConfig({ autoFix: true }, state.config)
      await persist()
      broadcastState()
    }
    return publicState()
  }

  async function tick() {
    if (!loaded) await load()
    if (patrolling || now() < nextDueAt()) return null
    return patrol('timer').catch(() => null)
  }

  // ------------------------------------------------------------ UI IPC

  async function handleRequest(op, payload) {
    if (!loaded) await load()
    switch (op) {
      case 'get-state': {
        await resolveGroupName()
        const role = await resolveRole()
        const caps = await taskCaps()
        return {
          ...publicState(),
          role,
          caps: caps ? { tasks: true, remoteRoutes: caps.remoteRoutes === true, open: Array.isArray(caps.operations) && caps.operations.includes('open'), createPermissionMode: caps.createPermissionMode === true, messageContext: caps.messageContext === true } : { tasks: false },
          pickModel: typeof cindy.pickModel === 'function',
          deviceSync: typeof cindy.deviceSync === 'function'
        }
      }
      case 'save-config': {
        const { autoFix: _ignored, ...patch } = payload?.config || {}
        state.config = normalizeConfig(patch, state.config)
        await persist()
        await resolveGroupName()
        broadcastState()
        return publicState()
      }
      case 'set-auto-fix': return setAutoFix(payload?.enable === true)
      case 'list-inventory': return listInventory()
      case 'select-host': return selectHost(payload?.useThisDevice === true)
      case 'scan-now': return patrol('manual')
      case 'accept-baseline': return acceptBaseline({ refresh: payload?.refresh !== false })
      case 'open-task': {
        if (typeof cindy.tasks?.open !== 'function') throw codeError('UNSUPPORTED_CAPABILITY', 'tasks.open unavailable')
        return cindy.tasks.open({ taskId: String(payload?.taskId || '') })
      }
      case 'pick-model': {
        if (typeof cindy.pickModel !== 'function') throw codeError('UNSUPPORTED_CAPABILITY', 'pickModel unavailable')
        const caps = await taskCaps()
        const args = { allowRemote: caps?.remoteRoutes === true }
        if (state.config.route) args.initial = state.config.route
        if (payload?.mobilePageId) args.mobilePageId = payload.mobilePageId
        return cindy.pickModel(args)
      }
      default: throw codeError('UNKNOWN_OP', String(op))
    }
  }

  function attachChannel(Channel = globalThis.BroadcastChannel) {
    if (typeof Channel !== 'function') return
    channel = new Channel(CHANNEL)
    channel.onmessage = async ev => {
      const msg = ev?.data
      if (!msg || msg.type !== 'req' || typeof msg.reqId !== 'string') return
      if (answered.has(msg.reqId)) { const cached = answered.get(msg.reqId); if (cached) channel.postMessage(cached); return }
      answered.set(msg.reqId, null)
      let reply
      try { reply = { type: 'res', reqId: msg.reqId, ok: true, data: await handleRequest(msg.op, msg) } } catch (err) {
        reply = { type: 'res', reqId: msg.reqId, ok: false, error: { code: err?.code || 'ERROR', message: snippet(err?.message, 300) } }
      }
      answered.set(msg.reqId, reply)
      setTimeout(() => answered.delete(msg.reqId), 120000)
      channel.postMessage(reply)
    }
  }

  // ------------------------------------------------------------ agent tools

  async function handleTool(msg) {
    if (!loaded) await load()
    const args = msg.args && typeof msg.args === 'object' ? msg.args : {}
    if (msg.tool === 'tally_status') {
      await resolveGroupName()
      return { ...publicState(), role: await resolveRole() }
    }
    if (msg.tool === 'tally_check') {
      const cycle = await patrol('agent-check', { readOnly: true, includeSsh: args.includeSsh })
      return { cycle, latest: state.latest, findings: state.latestFindings, baselineAt: state.baseline?.at || 0 }
    }
    if (msg.tool === 'tally_reconcile') {
      return reconcile({ dryRun: args.dryRun === true, scope: args.scope || 'all' })
    }
    if (msg.tool === 'tally_baseline') {
      return acceptBaseline({ refresh: args.refresh !== false })
    }
    throw codeError('UNKNOWN_TOOL', String(msg.tool))
  }

  return {
    load, patrol, tick, acceptBaseline, reconcile, handleRequest, handleTool, attachChannel, publicState, resolveRole, nextDueAt,
    get state() { return state },
    set state(v) { state = v }
  }
}

// ---------------------------------------------------------------- boot

if (typeof cindy !== 'undefined' && cindy && typeof cindy.onHostMessage === 'function' && !globalThis.__TALLY_TEST__) {
  const tally = createTally(cindy)
  tally.attachChannel()
  tally.load().then(() => setInterval(() => { tally.tick().catch(() => {}) }, TICK_MS))
  cindy.onHostMessage(async msg => {
    if (!msg || msg.type !== 'tool-call') return
    let response
    try { response = { ok: true, result: await tally.handleTool(msg) } } catch (err) {
      response = { ok: false, errorCode: 'TALLY_' + String(err?.code || 'ERROR').replace(/[^A-Z0-9_]/gi, '_').toUpperCase(), message: 'Tally could not finish: ' + snippet(err?.message, 200) + '. Open Tally settings to check the patrol host and model.' }
    }
    await cindy.send({ type: 'tool-result', callId: msg.callId, ...response })
  })
}

if (globalThis.__TALLY_TEST__) {
  globalThis.__TALLY__ = {
    createTally, normalizeConfig, normalizeRoute, normalizeDevices, normalizeSshHosts,
    normalizeSubscriptions, normalizeProviderGroup, normalizeRoutes, diffFleet,
    buildTaskMessage, parseToolResult, routeLabel, sameRoute,
    DEFAULT_INTERVAL, MIN_INTERVAL, MAX_INTERVAL
  }
}
