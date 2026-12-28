import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import vm from 'node:vm'
import { FILES, PLUGIN_DIR } from '../scripts/package.mjs'

const read = file => readFileSync('tally/' + file, 'utf8')
const manifest = JSON.parse(read('ghost.json'))

function loadTally() {
  const context = { __TALLY_TEST__: true, console, setTimeout, clearTimeout, setInterval, clearInterval, Date, JSON, Math, Promise }
  context.globalThis = context
  vm.createContext(context)
  vm.runInContext(read('main.js'), context, { filename: 'main.js' })
  return context.__TALLY__
}
const T = loadTally()

const T0 = Date.UTC(2026, 11, 28, 10, 0, 0)
const ROUTE = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6.3-astra', effort: 'medium', fastMode: false }

function kvStore() {
  let value = '{}'
  return {
    read: () => JSON.parse(value),
    size: () => Buffer.byteLength(value),
    fetch: async (path, options) => {
      assert.equal(path, '/kv')
      if (options) {
        assert.equal(options.method, 'PUT')
        assert.ok(Buffer.byteLength(options.body) <= 65536, 'kv body must stay under 64 KiB')
        value = options.body
      }
      return { ok: true, json: async () => JSON.parse(value) }
    }
  }
}

function text(obj) { return { content: [{ type: 'text', text: JSON.stringify(obj) }] } }

function fakeHost(opts = {}) {
  const calls = { host: [], create: [], send: [], notify: [], badge: [], confirm: [] }
  const world = {
    devices: opts.devices || [
      { deviceId: 'local', deviceName: 'XD-MBA', local: true, online: true, available: true },
      { deviceId: 'win-1', deviceName: 'XD-Win', local: false, online: true, available: true },
      { deviceId: 'cloud-1', deviceName: 'CindyGcpSG', local: false, online: true, available: true },
      { deviceId: 'stale-dev-1', deviceName: 'Dev-Old', local: false, online: false, available: false, unavailableReason: 'REMOTE_DEVICE_OFFLINE' }
    ],
    sshHosts: opts.sshHosts || [
      { id: 'sg-ubuntu', displayName: 'CindyUbuntuSG', hostname: '43.128.85.85', port: 22, status: 'ready' },
      { id: 'sg-gcp', displayName: 'CindyGcpSG', hostname: '127.0.0.1', port: 61230, status: 'ready' }
    ],
    sshStatus: opts.sshStatus || { 'sg-ubuntu': { ok: true, status: 'ready' }, 'sg-gcp': { ok: true, status: 'ready' } },
    sshExec: opts.sshExec || { 'sg-ubuntu': { ok: true, exitCode: 0, stdout: 'tally-ok\n', stderr: '' }, 'sg-gcp': { ok: true, exitCode: 0, stdout: 'tally-ok\n', stderr: '' } },
    subscriptions: opts.subscriptions || {
      local: [{ providerId: 'openai', provider: 'openai', accountId: 'acc-1', status: 'connected', plan: { type: 'promax' }, usageStatus: 'available' }],
      'win-1': [{ providerId: 'openai', provider: 'openai', accountId: 'acc-2', status: 'connected', plan: { type: 'promax' }, usageStatus: 'available' }],
      'cloud-1': [{ providerId: 'openai', provider: 'openai', accountId: 'acc-3', status: 'connected', plan: { type: 'promax' }, usageStatus: 'available' }]
    },
    providerGroups: opts.providerGroups || {
      local: { openai: { ok: true, providerId: 'openai', config: { strategy: 'expiring', autoSwitch: true, allowFast: true }, members: [{ key: 'm1', paused: false }] } },
      'win-1': { openai: { ok: true, providerId: 'openai', config: { strategy: 'expiring', autoSwitch: true, allowFast: true }, members: [{ key: 'm1', paused: false }] } },
      'cloud-1': { openai: { ok: true, providerId: 'openai', config: { strategy: 'expiring', autoSwitch: true, allowFast: true }, members: [{ key: 'm1', paused: false }] } }
    },
    routes: opts.routes || {
      ok: true,
      routes: [
        { id: 'r-sota', name: 'SOTA', strategy: 'expiring', effort: 'high', models: ['claude-opus-5-5', 'gemini-4-neon'], sources: 4 }
      ],
      mergedRoutes: [
        { id: 'auto:openai', name: 'OpenAI', strategy: 'expiring', autoSwitch: true, sources: 3, models: 10 }
      ]
    },
    defaultModel: opts.defaultModel || {
      ok: true,
      current: { harness: 'codex', model: 'gpt-6.3-astra', providerId: 'openai', modelGroup: 'r-sota', modelGroupName: 'SOTA' },
      locations: [
        { provider_device_id: 'win-1', name: 'XD-Win' },
        { provider_device_id: 'cloud-1', name: 'CindyGcpSG' }
      ]
    }
  }

  const cindy = {
    host: {
      call: async (server, tool, args = {}) => {
        calls.host.push({ server, tool, args })
        if (server === 'cindy_helper') {
          if (tool === 'host_devices') return text({ ok: true, devices: world.devices, crossDeviceAvailable: true })
          if (tool === 'get_subscription_usage') {
            const dev = args.device || 'local'
            return text({ ok: true, scope: dev === 'local' ? 'local' : 'remote', accounts: world.subscriptions[dev] || [] })
          }
          if (tool === 'get_provider_group') {
            const dev = args.device || 'local'
            const res = world.providerGroups[dev]?.[args.providerId] || { ok: true, providerId: args.providerId, config: null, members: [] }
            return text(res)
          }
          if (tool === 'manage_custom_routes') return text(world.routes)
          if (tool === 'get_app_default_model') return text(world.defaultModel)
        }
        if (server === 'cindy_ssh') {
          if (tool === 'ssh_list_hosts') return text({ ok: true, hosts: world.sshHosts })
          if (tool === 'ssh_host_status') return text(world.sshStatus[args.host] || { ok: true, status: 'disconnected' })
          if (tool === 'ssh_exec') {
            const res = world.sshExec[args.host]
            if (res instanceof Error) throw res
            return text(res || { ok: true, exitCode: 1, stdout: '', stderr: 'connection refused' })
          }
        }
        throw Error(`unexpected host call ${server}.${tool}`)
      }
    },
    send: async msg => {
      if (msg.type === 'notify') calls.notify.push(msg)
      if (msg.type === 'badge') calls.badge.push(msg)
      return { ok: true }
    },
    confirm: async req => {
      calls.confirm.push(req)
      return { confirmed: opts.confirmResult !== false }
    },
    tasks: {
      capabilities: async () => opts.caps || { operations: ['models', 'create', 'send', 'getRun', 'open'], createPermissionMode: true, messageContext: true, remoteRoutes: true },
      models: async () => ({ models: [{ route: ROUTE }] }),
      create: async args => {
        calls.create.push(args)
        if (opts.createError) { const e = opts.createError(calls.create.length, args); if (e) throw e }
        return { taskId: 'task-' + calls.create.length, revision: 1 }
      },
      send: async args => { calls.send.push(args); return { runId: 'run-' + calls.send.length } },
      open: async () => ({ opened: true })
    }
  }
  if (opts.deviceSync !== false) {
    cindy.deviceSync = async req => {
      if (req.op === 'automationHost') return { ok: true, revision: 2, selected: true, isPrimary: opts.primary !== false, deviceId: 'local', deviceName: 'XD-MBA' }
      if (req.op === 'selectAutomationHost') return { ok: true }
      return { ok: false, errorCode: 'INVALID_PARAMS' }
    }
  }
  return { cindy, calls, world }
}

async function setup(opts = {}) {
  const host = fakeHost(opts)
  const kv = kvStore()
  let clock = T0
  const tally = T.createTally(host.cindy, { fetch: kv.fetch, now: () => clock, lang: () => opts.lang || 'zh' })
  await tally.load()
  tally.state.config = T.normalizeConfig({
    route: opts.route === undefined ? ROUTE : opts.route,
    selectedSshHosts: opts.selectedSshHosts || [],
    providerIds: opts.providerIds || ['openai'],
    ...opts.config
  }, tally.state.config)
  return { ...host, kv, tally, advance: ms => { clock += ms; return clock } }
}

// ------------------------------------------------------------------ manifest & package

test('manifest, locales, icon and package file allowlist stay in sync', () => {
  assert.equal(manifest.schemaVersion, 3)
  assert.equal(manifest.id, 'tally')
  assert.equal(manifest.name, '合符 Tally')
  assert.equal(manifest.minCindyVersion, '0.1.174')
  assert.equal(manifest.githubRelease, 'qsoyq/cindy-tally-plugin')
  assert.equal(manifest.launch, 'resident')
  assert.equal(manifest.deviceSync, true)
  assert.deepEqual(manifest.agent.hostTools, ['discovery', 'settings', 'usage', 'ssh'])
  assert.equal(manifest.agent.tasks, true)

  for (const rel of FILES) {
    assert.ok(existsSync(`${PLUGIN_DIR}/${rel}`), `missing packaged file: ${rel}`)
  }
  const iconStat = statSync(`${PLUGIN_DIR}/${manifest.icon}`)
  assert.ok(iconStat.size > 0 && iconStat.size <= 180 * 1024, `icon must be <= 180 KiB, got ${iconStat.size}`)

  for (const localeFile of Object.values(manifest.locales)) {
    const loc = JSON.parse(read(localeFile))
    assert.equal('releaseNotes' in loc, false, 'locales must not include releaseNotes')
    for (const tool of manifest.tools) {
      assert.ok(loc.tools?.[tool.name]?.description, `missing tool localization ${tool.name} in ${localeFile}`)
    }
  }
})

// ------------------------------------------------------------------ baseline & host liveness

test('first patrol establishes baseline, ignores pre-existing stale offline hosts, and creates zero tasks', async () => {
  const { tally, calls } = await setup()
  const c1 = await tally.patrol('timer')
  assert.equal(c1.status, 'baseline')
  assert.equal(c1.devices, 4)
  assert.equal(c1.online, 3)
  assert.equal(calls.create.length, 0)
  assert.equal(tally.state.trackedDevices.includes('stale-dev-1'), false)
  assert.equal(tally.state.trackedDevices.includes('cloud-1'), true)

  // Second patrol with identical state stays clean
  const c2 = await tally.patrol('timer')
  assert.equal(c2.status, 'ok')
  assert.equal(c2.hostIssues, 0)
  assert.equal(c2.configDrift, 0)
  assert.equal(calls.create.length, 0)
})

test('host offline transition alerts once, deduplicates while offline, and clears on recovery', async () => {
  const { tally, world, calls } = await setup()
  await tally.patrol('timer')

  // CindyGcpSG goes offline
  world.devices[2].online = false
  world.devices[2].available = false
  world.devices[2].unavailableReason = 'REMOTE_DEVICE_OFFLINE'

  const c2 = await tally.patrol('timer')
  assert.equal(c2.status, 'drift')
  assert.equal(c2.hostIssues, 1)
  assert.equal(c2.newIssues, 1)
  assert.equal(calls.create.length, 1)
  assert.equal(calls.create[0].permissionMode, 'auto')
  assert.equal(calls.send.length, 1)

  // Still offline -> deduplicated, no second task
  const c3 = await tally.patrol('timer')
  assert.equal(c3.hostIssues, 1)
  assert.equal(c3.newIssues, 0)
  assert.equal(calls.create.length, 1)

  // Recovers -> active findings clear and unread badge resets
  world.devices[2].online = true
  world.devices[2].available = true
  world.devices[2].unavailableReason = ''
  const c4 = await tally.patrol('timer')
  assert.equal(c4.status, 'ok')
  assert.equal(c4.recovered, 1)
  assert.equal(calls.badge.at(-1).unread, false)
})

// ------------------------------------------------------------------ SSH probes

test('SSH probing only touches selected hosts and reports unreachable transitions', async () => {
  const { tally, world, calls } = await setup({ selectedSshHosts: ['sg-ubuntu'] })
  await tally.patrol('timer')
  assert.ok(calls.host.some(c => c.server === 'cindy_ssh' && c.tool === 'ssh_exec' && c.args.host === 'sg-ubuntu'))
  assert.equal(calls.host.some(c => c.server === 'cindy_ssh' && c.args.host === 'sg-gcp'), false)

  // sg-ubuntu becomes unreachable
  world.sshExec['sg-ubuntu'] = { ok: true, exitCode: 255, stdout: '', stderr: 'Connection timed out' }
  const c2 = await tally.patrol('timer')
  assert.equal(c2.hostIssues, 1)
  assert.equal(c2.newIssues, 1)
  assert.equal(c2.items[0].kind, 'ssh_unreachable')
  assert.equal(calls.create.length, 1)
})

// ------------------------------------------------------------------ config drift & baseline acceptance

test('detects subscription, provider group, and smart-route drift, then clears after tally_baseline', async () => {
  const { tally, world, calls } = await setup()
  await tally.patrol('timer')

  // Introduce 3 distinct config drifts
  world.subscriptions['win-1'] = [{ providerId: 'openai', provider: 'openai', accountId: 'acc-2', status: 'disconnected', plan: { type: 'promax' }, usageStatus: 'unavailable' }]
  world.providerGroups['cloud-1'].openai.config.strategy = 'order'
  world.routes.routes[0].sources = 2

  // Read-only tally_check reports drift without creating a task
  const check = await tally.handleTool({ tool: 'tally_check', args: {} })
  assert.equal(check.cycle.status, 'drift')
  assert.ok(check.findings.some(f => f.kind === 'subscription_unhealthy'))
  assert.ok(check.findings.some(f => f.kind === 'provider_group_drift'))
  assert.ok(check.findings.some(f => f.kind === 'route_drift'))
  assert.equal(calls.create.length, 0)

  // tally_reconcile dryRun previews without creating a task
  const preview = await tally.handleTool({ tool: 'tally_reconcile', args: { dryRun: true, scope: 'config' } })
  assert.equal(preview.dryRun, true)
  assert.ok(preview.count >= 3)
  assert.equal(calls.create.length, 0)

  // Accept current state as new baseline -> route & provider-group drift clear (only unhealthy subscription remains)
  world.subscriptions['win-1'][0].status = 'connected'
  world.subscriptions['win-1'][0].usageStatus = 'available'
  world.providerGroups['cloud-1'].openai.config.strategy = 'expiring'
  await tally.handleTool({ tool: 'tally_baseline', args: { refresh: true } })
  const after = await tally.handleTool({ tool: 'tally_check', args: {} })
  assert.equal(after.cycle.status, 'ok')
  assert.equal(after.findings.length, 0)
})

// ------------------------------------------------------------------ autoFix confirmation & permission cap

test('enabling autoFix requires confirmation and steps down permission ladder when capped', async () => {
  const { tally, world, calls } = await setup({
    createError: (_n, args) => args.permissionMode === 'bypassPermissions'
      ? Object.assign(new Error('Permission cap exceeded'), { code: 'PERMISSION_DENIED' })
      : null
  })
  await tally.patrol('timer')

  await tally.handleRequest('set-auto-fix', { enable: true })
  assert.equal(calls.confirm.length, 1)
  assert.equal(tally.state.config.autoFix, true)

  world.routes.routes[0].effort = 'max'
  const c2 = await tally.patrol('timer')
  assert.equal(c2.outcome.status, 'dispatched')
  assert.equal(c2.outcome.autoFix, true)
  assert.equal(c2.outcome.permission, 'auto')
  assert.equal(calls.create.length, 2)
  assert.equal(calls.create[0].permissionMode, 'bypassPermissions')
  assert.equal(calls.create[1].permissionMode, 'auto')
})

// ------------------------------------------------------------------ non-patrol host

test('non-patrol host skips scheduled patrol without calling host tools', async () => {
  const { tally, calls } = await setup({ primary: false })
  const c = await tally.patrol('timer')
  assert.equal(c.status, 'not-host')
  assert.equal(calls.host.length, 0)
  assert.equal(calls.create.length, 0)
})
