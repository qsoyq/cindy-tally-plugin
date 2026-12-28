/* 合符 Tally — status panel. */
(function () {
  'use strict'
  var UI = window.TallyUI
  var t = UI.t, el = UI.el
  var $ = function (s) { return document.querySelector(s) }
  var current = null

  Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (n) { n.textContent = t(n.getAttribute('data-t')) })

  function setStatus(text, warn) { var s = $('#status'); s.textContent = text || ''; s.className = 'status' + (warn ? ' warn' : '') }

  function cycleLine(c) {
    if (!c) return t('never')
    var parts = [UI.fmtTime(c.at), t('cycle_' + c.status)]
    if (c.devices) parts.push((c.online || 0) + '/' + c.devices + ' ' + t('onlineCount'))
    if (c.error) parts.push(c.error)
    return parts.join(' · ')
  }

  function renderHosts(state) {
    var box = $('#hosts')
    box.textContent = ''
    var latest = state.latest
    var devices = (latest && latest.devices) || []
    var ssh = (latest && latest.ssh) || []
    var tracked = new Set(state.trackedDevices || [])
    var cfg = state.config || {}
    var selected = new Set(cfg.selectedDevices || [])
    var visible = devices.filter(function (d) {
      return d.online || d.local || tracked.has(d.deviceId) || (cfg.deviceScope === 'selected' && selected.has(d.deviceId))
    })
    if (!visible.length && !ssh.length) {
      box.appendChild(el('div', { class: 'hint', text: t('hostsEmpty') }))
      return
    }
    visible.forEach(function (d) {
      var badgeClass = d.online && (d.available || d.local) ? 'badge ok' : 'badge off'
      var badgeText = d.online ? ((d.available || d.local) ? t('online') : t('unavailable')) : t('offline')
      var left = el('div', { class: 'row' }, [
        el('strong', { text: d.deviceName }),
        d.local ? el('span', { class: 'badge indigo', text: t('localTag') }) : null
      ])
      box.appendChild(el('div', { class: 'host-row' }, [left, el('span', { class: badgeClass, text: badgeText })]))
    })
    ssh.forEach(function (s) {
      var badgeClass = s.ok ? 'badge ok' : 'badge off'
      var label = s.ok ? (t('sshOk') + (s.latencyMs != null ? ' ' + s.latencyMs + 'ms' : '')) : t('sshFail')
      var left = el('div', { class: 'row' }, [
        el('strong', { text: 'SSH · ' + (s.displayName || s.id) }),
        s.hostname ? el('span', { class: 'hint', text: s.hostname }) : null
      ])
      box.appendChild(el('div', { class: 'host-row' }, [left, el('span', { class: badgeClass, text: label })]))
    })
  }

  function renderFindings(state) {
    var box = $('#findings')
    box.textContent = ''
    var items = state.latestFindings || []
    if (!items.length) {
      box.appendChild(el('div', { class: 'hint', text: t('findingsEmpty') }))
      return
    }
    var ul = el('ul')
    items.forEach(function (it) {
      var prefix = it.category === 'host' ? '● ' : '≈ '
      ul.appendChild(el('li', { text: prefix + '[' + it.kind + '] ' + it.target + ' — ' + it.detail }))
    })
    box.appendChild(el('div', { class: 'cycle' }, [ul]))
  }

  function renderHistory(state) {
    var box = $('#history')
    box.textContent = ''
    var history = state.history || []
    if (!history.length) { box.appendChild(el('div', { class: 'hint', text: t('historyEmpty') })); return }
    history.forEach(function (c) {
      var o = c.outcome || {}
      var key = o.status === 'dispatched'
        ? (o.permission === 'default' ? 'outcome_dispatched_default' : o.autoFix ? (o.permission === 'bypassPermissions' ? 'outcome_dispatched_fix' : 'outcome_dispatched_capped') : 'outcome_dispatched')
        : o.reason ? 'outcome_' + o.reason : 'outcome_' + (o.status || 'failed')
      var head = el('div', { class: 'row' }, [
        el('strong', { text: UI.fmtTime(c.at) }),
        el('span', { class: 'badge', text: t('hostIssues') + ' ' + (c.hostIssues || 0) }),
        el('span', { class: 'badge', text: t('configDrift') + ' ' + (c.configDrift || 0) }),
        el('span', { class: o.status === 'dispatched' ? 'hint' : 'warn', text: t(key) })
      ])
      var wrap = el('div', { class: 'cycle' }, [head])
      if (o.taskId && current.caps && current.caps.open) {
        wrap.appendChild(el('div', {}, [el('button', { text: t('openTask'), onclick: function () {
          UI.request('open-task', { taskId: o.taskId }).catch(function (err) { setStatus(err.code || err.message, true) })
        } })]))
      } else if (o.title) {
        wrap.appendChild(el('div', { class: 'hint', text: o.title }))
      }
      var list = el('ul')
      ;(c.items || []).forEach(function (it) {
        list.appendChild(el('li', { text: '[' + it.kind + '] ' + it.target + ' — ' + it.detail }))
      })
      wrap.appendChild(list)
      box.appendChild(wrap)
    })
  }

  function render(state) {
    current = state
    var role = state.role || {}
    $('#state').textContent = state.patrolling ? t('statusRunning') : (role.active ? t('statusIdle') : t('statusInactive'))
    $('#last').textContent = cycleLine(state.lastCycle)
    $('#next').textContent = role.active ? UI.fmtTime(state.nextDueAt) : '—'
    $('#baselineAt').textContent = UI.fmtTime(state.baselineAt)
    $('#model').textContent = state.routeLabel || t('modelNone')
    $('#scan').disabled = !!state.patrolling || !role.active
    $('#scan').textContent = state.patrolling ? t('scanning') : t('scanNow')
    $('#baseline').disabled = !!state.patrolling
    renderHosts(state)
    renderFindings(state)
    renderHistory(state)
  }

  function load() {
    return UI.request('get-state').then(render).catch(function (err) { setStatus(t('loadFailed') + (err.code || err.message), true) })
  }

  $('#scan').addEventListener('click', function () {
    $('#scan').disabled = true
    $('#scan').textContent = t('scanning')
    setStatus('')
    UI.request('scan-now', {}, 120000).then(load).catch(function (err) { setStatus(err.code || err.message, true); load() })
  })
  $('#baseline').addEventListener('click', function () {
    $('#baseline').disabled = true
    setStatus('')
    UI.request('accept-baseline', { refresh: true }, 120000).then(function () {
      setStatus(t('baselineSaved'))
      return load()
    }).catch(function (err) { setStatus(err.code || err.message, true); load() })
  })
  UI.onState(function (state) { render(Object.assign({}, current || {}, state)) })
  load()
  setInterval(load, 60000)
})()
