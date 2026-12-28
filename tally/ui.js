/* 合符 Tally — shared i18n and BroadcastChannel RPC for settings.html and panel.html. */
(function () {
  'use strict'
  var zh = String(navigator.language || 'zh').toLowerCase().indexOf('zh') === 0
  var BARK_INSTALL_URL = ''
  var DICT = {
    zh: {
      hostTitle: '巡查主机',
      hostHint: '同一账号只需要一台电脑巡查，由它统一探活同账号电脑、已选 SSH 主机并做多机配置对账。',
      hostAccount: '当前巡查主机：',
      hostNone: '未指定',
      hostThis: '（这台电脑）',
      hostUse: '由这台电脑巡查',
      hostStop: '停止在这台电脑巡查',
      hostLocal: '在这台电脑上巡查',
      hostStale: '（离线沿用上次记录）',
      hostError: '同步暂不可用：',
      intervalTitle: '巡查间隔',
      intervalUnit: '分钟（5–1440）',
      devicesTitle: 'Cindy 主机监控范围',
      scopeAll: '自动跟踪基线时在线的同账号电脑（忽略早已离线的旧主机）',
      scopeSelected: '只监控以下勾选的电脑',
      refresh: '刷新清单',
      loading: '正在加载…',
      noDevices: '未获取到同账号电脑列表。',
      sshTitle: 'SSH 主机探活（可选）',
      sshHint: '默认不勾选，避免未经确认发起 SSH 连接。勾选后每轮检查状态并可执行只读探活。',
      sshActiveProbe: '对勾选的 SSH 主机执行只读实连探活（echo tally-ok）',
      noSsh: '本机未配置 SSH 主机或当前宿主不支持 SSH 工具。',
      checksTitle: '多机配置对账项',
      checkSubs: '核验各在线电脑的订阅连接与基线漂移（usage）',
      checkGroups: '核验各在线电脑的供应商组配置一致性（usage）',
      checkRoutes: '核验本机智能路由、默认模型与跨机路由位置可达性（settings）',
      compareBaseline: '与基准主机横向比对订阅覆盖与供应商组配置',
      baselineHostLabel: '基准主机：',
      providersLabel: '供应商组对账 ID（逗号分隔）：',
      modelTitle: '排查 / 同步模型',
      modelNone: '未选择（发现新异常只在面板提示并显示角标，不建任务）',
      modelPick: '选择模型',
      modelClear: '清除',
      modelHint: '固定模型和智能路由均可；平时巡检零 Token，仅在发现新离线或新漂移时才新建任务。',
      permHint: '只读排查使用「自动审批」，自动同步使用「完全访问」；若插件「模型与任务」卡权限上限更低则按上限降级。',
      fixTitle: '处理方式',
      fixLabel: '允许自动同步 / 修复（完全访问）',
      fixHint: '默认关闭：仅只读排查。开启后任务可按基线同步配置或恢复服务，但仍禁止删除账号/路由或泄露凭证；开启时需在 Cindy 弹窗确认。',
      fixConfirmUnavailable: '无法弹出确认框，保持只读模式：',
      notifyTitle: '通知方式说明（可选）',
      notifyHint: '原样放进排查任务提示词，可写任意已装通知插件的用法；留空只在 Cindy 内提醒。',
      notifyPlaceholder: '例如：发现异常时用 bark-push 插件发一条简短摘要，标题带「合符」',
      suggestTitle: '需要推送到手机？',
      suggestBody: '可安装 bark-push 插件后，点击下方按钮一键填入通知说明。',
      suggestInstall: '去市场安装 bark-push',
      suggestUse: '填入 bark-push 通知说明',
      suggestText: '排查完成后，使用 bark-push 插件的 bark_push 推送简洁汇总（标题带「合符」，正文列明离线主机或配置漂移项及建议，不超过 120 字）。',
      saving: '正在保存…',
      saved: '已保存',
      saveFailed: '保存失败：',
      loadFailed: '加载失败：',
      statusIdle: '待命中',
      statusRunning: '正在探活对账…',
      statusInactive: '未启用：这台电脑不是巡查主机',
      lastPatrol: '上次巡检',
      nextPatrol: '下次巡检',
      baselineAt: '当前基线',
      never: '尚未执行',
      model: '排查模型',
      scanNow: '立即探活对账',
      scanning: '正在巡检…',
      acceptBaseline: '接受当前基线',
      baselineSaved: '已将当前多机状态设为新基线',
      hostsTitle: '多机与 SSH 状态矩阵',
      hostsEmpty: '尚未采集主机状态，点击「立即探活对账」开始首次基线采集。',
      findingsTitle: '当前活跃异常与漂移',
      findingsEmpty: '多机在线状态与配置均符合基线，无活跃漂移。',
      history: '最近异常记录',
      historyEmpty: '暂未发现需要派发任务的新异常。',
      openTask: '打开排查任务',
      hostIssues: '主机异常',
      configDrift: '配置漂移',
      online: '在线',
      offline: '离线',
      unavailable: '远控不可用',
      localTag: '本机',
      sshOk: 'SSH 正常',
      sshFail: 'SSH 不可达',
      outcome_dispatched: '已新建排查任务',
      outcome_dispatched_fix: '已新建同步修复任务（完全访问）',
      outcome_dispatched_capped: '已新建同步任务（权限受限为自动审批）',
      outcome_dispatched_default: '已新建任务（默认权限）',
      'outcome_no-model': '未选模型，仅本地记录',
      'outcome_model-unavailable': '所选模型不可用，已跳过',
      'outcome_tasks-unsupported': '当前 Cindy 版本不支持新建任务',
      outcome_retry: '任务状态未知，下轮重试',
      outcome_failed: '未能新建任务',
      cycle_baseline: '已建立基线（不补报历史差异）',
      cycle_ok: '全部正常',
      cycle_drift: '发现异常/漂移',
      'cycle_not-host': '非巡查主机，已跳过',
      cycle_error: '巡检失败',
      'cycle_waiting-previous': '等待上一轮任务',
      devices: '台电脑',
      onlineCount: '台在线',
      settingsHint: '在插件设置中指定巡查主机、监控范围、对账项与排查模型。'
    },
    en: {
      hostTitle: 'Patrol host',
      hostHint: 'Only one computer per account needs to patrol; it probes same-account computers, selected SSH hosts, and multi-device configuration.',
      hostAccount: 'Current patrol host: ',
      hostNone: 'Not set',
      hostThis: ' (this computer)',
      hostUse: 'Patrol on this computer',
      hostStop: 'Stop patrolling here',
      hostLocal: 'Patrol on this computer',
      hostStale: ' (cached while offline)',
      hostError: 'Sync unavailable: ',
      intervalTitle: 'Check interval',
      intervalUnit: 'minutes (5–1440)',
      devicesTitle: 'Cindy host scope',
      scopeAll: 'Auto-track computers online at baseline (ignore already-offline stale hosts)',
      scopeSelected: 'Monitor only selected computers',
      refresh: 'Refresh inventory',
      loading: 'Loading…',
      noDevices: 'No same-account computers returned.',
      sshTitle: 'SSH host probes (optional)',
      sshHint: 'None selected by default so Tally never initiates unapproved SSH connections.',
      sshActiveProbe: 'Run read-only live probe (echo tally-ok) on selected SSH hosts',
      noSsh: 'No SSH hosts configured or SSH tool unavailable.',
      checksTitle: 'Configuration reconciliation checks',
      checkSubs: 'Verify cross-device subscription connections and drift (usage)',
      checkGroups: 'Verify cross-device provider group consistency (usage)',
      checkRoutes: 'Verify local smart routes, default model, and remote routing locations (settings)',
      compareBaseline: 'Compare subscription coverage and provider groups against baseline host',
      baselineHostLabel: 'Baseline host:',
      providersLabel: 'Provider group IDs (comma-separated):',
      modelTitle: 'Triage / sync model',
      modelNone: 'Not selected (record in panel and badge only; zero tasks)',
      modelPick: 'Choose model',
      modelClear: 'Clear',
      modelHint: 'Fixed models and smart routes both work. Regular checks use zero tokens; tasks open only on new outages or drift.',
      permHint: 'Read-only triage uses Auto approval and auto-sync uses Full access; lower caps in the Model & tasks card apply.',
      fixTitle: 'Handling',
      fixLabel: 'Allow auto-sync / fix (Full access)',
      fixHint: 'Off by default (read-only triage). When enabled, tasks may sync config or recover services while still forbidden from deleting accounts/routes or exposing credentials.',
      fixConfirmUnavailable: 'Could not open confirmation; staying read-only: ',
      notifyTitle: 'Notification instruction (optional)',
      notifyHint: 'Passed verbatim into the triage prompt. Leave empty to notify inside Cindy only.',
      notifyPlaceholder: 'Example: Send a short summary via bark-push titled "Tally"',
      suggestTitle: 'Want phone notifications?',
      suggestBody: 'Install bark-push and click below to fill a ready-to-use notification instruction.',
      suggestInstall: 'Install bark-push',
      suggestUse: 'Use bark-push instruction',
      suggestText: 'After triage, send a concise summary via bark-push (bark_push) titled "Tally" listing offline hosts or config drift in under 120 characters.',
      saving: 'Saving…',
      saved: 'Saved',
      saveFailed: 'Save failed: ',
      loadFailed: 'Load failed: ',
      statusIdle: 'Standing by',
      statusRunning: 'Probing & reconciling…',
      statusInactive: 'Inactive: this computer is not the patrol host',
      lastPatrol: 'Last check',
      nextPatrol: 'Next check',
      baselineAt: 'Baseline',
      never: 'Not yet',
      model: 'Triage model',
      scanNow: 'Check now',
      scanning: 'Checking…',
      acceptBaseline: 'Accept baseline',
      baselineSaved: 'Current fleet state accepted as new baseline',
      hostsTitle: 'Host & SSH matrix',
      hostsEmpty: 'No snapshot yet. Click "Check now" to establish the initial baseline.',
      findingsTitle: 'Active issues & drift',
      findingsEmpty: 'All monitored hosts and configurations match the baseline.',
      history: 'Recent issue cycles',
      historyEmpty: 'No new issues recorded yet.',
      openTask: 'Open task',
      hostIssues: 'Host issues',
      configDrift: 'Config drift',
      online: 'Online',
      offline: 'Offline',
      unavailable: 'Unavailable',
      localTag: 'local',
      sshOk: 'SSH OK',
      sshFail: 'SSH unreachable',
      outcome_dispatched: 'Triage task opened',
      outcome_dispatched_fix: 'Sync/fix task opened (Full access)',
      outcome_dispatched_capped: 'Sync task opened (capped at Auto)',
      outcome_dispatched_default: 'Task opened (default permission)',
      'outcome_no-model': 'No model selected',
      'outcome_model-unavailable': 'Selected model unavailable, skipped',
      'outcome_tasks-unsupported': 'This Cindy version cannot create tasks',
      outcome_retry: 'Outcome unknown, retrying next check',
      outcome_failed: 'Task not created',
      cycle_baseline: 'Baseline recorded',
      cycle_ok: 'All clear',
      cycle_drift: 'Issues detected',
      'cycle_not-host': 'Not patrol host, skipped',
      cycle_error: 'Check failed',
      'cycle_waiting-previous': 'Waiting for previous task',
      devices: 'computers',
      onlineCount: 'online',
      settingsHint: 'Configure patrol host, monitored devices, checks, and model in plugin settings.'
    }
  }
  var dict = zh ? DICT.zh : DICT.en
  function t(key) { return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key }

  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tally') : null
  var waiters = {}
  var listeners = []
  if (channel) {
    channel.onmessage = function (ev) {
      var m = ev && ev.data
      if (!m) return
      if (m.type === 'res' && waiters[m.reqId]) { waiters[m.reqId](m); return }
      if (m.type === 'state') listeners.forEach(function (fn) { try { fn(m.data) } catch (e) { /* ignore */ } })
    }
  }

  function request(op, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!channel) { reject(Object.assign(new Error('BroadcastChannel unavailable'), { code: 'UNSUPPORTED' })); return }
      var reqId = op + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
      var msg = Object.assign({}, payload || {}, { type: 'req', reqId: reqId, op: op })
      var resend, timer
      function done() { clearInterval(resend); clearTimeout(timer); delete waiters[reqId] }
      waiters[reqId] = function (res) {
        done()
        if (res.ok) resolve(res.data)
        else reject(Object.assign(new Error((res.error && res.error.message) || 'Request failed'), { code: res.error && res.error.code }))
      }
      fetch('/wake').catch(function () {}).then(function () {
        channel.postMessage(msg)
        resend = setInterval(function () { channel.postMessage(msg) }, 800)
      })
      timer = setTimeout(function () { done(); reject(Object.assign(new Error('Timed out'), { code: 'TIMEOUT' })) }, timeoutMs || 20000)
    })
  }

  function fmtTime(ms) {
    if (!ms) return t('never')
    try { return new Date(ms).toLocaleString(zh ? 'zh-CN' : undefined, { hour12: false }) } catch (e) { return new Date(ms).toISOString() }
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag)
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') node.textContent = attrs[k]
      else if (k === 'class') node.className = attrs[k]
      else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2), attrs[k])
      else if (attrs[k] === true) node.setAttribute(k, '')
      else if (attrs[k] !== false && attrs[k] != null) node.setAttribute(k, attrs[k])
    })
    ;(children || []).forEach(function (c) { if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c) })
    return node
  }

  window.TallyUI = { t: t, zh: zh, barkInstallUrl: BARK_INSTALL_URL, request: request, onState: function (fn) { listeners.push(fn) }, fmtTime: fmtTime, el: el }
})()
