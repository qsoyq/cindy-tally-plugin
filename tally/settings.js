/* 合符 Tally — settings page. All writes go through the logic page (single /kv writer). */
(function () {
  'use strict'
  var UI = window.TallyUI
  var t = UI.t, el = UI.el
  var $ = function (s) { return document.querySelector(s) }
  var current = null
  var inventory = { devices: [], sshHosts: [] }
  var selectedDevices = new Set()
  var selectedSsh = new Set()
  var saveTimer = null

  Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (n) { n.textContent = t(n.getAttribute('data-t')) })
  $('#notify').setAttribute('placeholder', t('notifyPlaceholder'))
  if (/^https:\/\//.test(UI.barkInstallUrl || '')) { $('#installBark').href = UI.barkInstallUrl; $('#installBark').hidden = false }

  function setStatus(text, warn) { var s = $('#status'); s.textContent = text || ''; s.className = 'status' + (warn ? ' warn' : '') }

  function save(patch) {
    setStatus(t('saving'))
    return UI.request('save-config', { config: patch }).then(function (data) {
      current = Object.assign({}, current || {}, data)
      setStatus(t('saved'))
      renderModel()
    }).catch(function (err) { setStatus(t('saveFailed') + (err.code || err.message), true) })
  }

  function debounceSave(patch) {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(function () { save(patch) }, 450)
  }

  function renderSuggest() { $('#notifySuggest').hidden = !!$('#notify').value.trim() }

  function renderHost(state) {
    var box = $('#hostBody')
    box.textContent = ''
    var role = state.role || {}
    if (role.mode === 'account') {
      var name = role.selected ? (role.deviceName || role.deviceId || '?') : t('hostNone')
      box.appendChild(el('span', { text: t('hostAccount') + name + (role.active ? t('hostThis') : '') + (role.stale ? t('hostStale') : '') }))
      if (role.error && !role.stale) box.appendChild(el('span', { class: 'warn', text: t('hostError') + role.error }))
      box.appendChild(el('button', {
        class: role.active ? '' : 'primary', text: role.active ? t('hostStop') : t('hostUse'),
        onclick: function (ev) { selectHost(!role.active, ev.target) }
      }))
    } else {
      var cb = el('input', { type: 'checkbox', id: 'localHost' })
      cb.checked = !!(state.config && state.config.localEnabled)
      cb.addEventListener('change', function () { selectHost(cb.checked, cb) })
      box.appendChild(el('label', { class: 'row' }, [cb, el('span', { text: t('hostLocal') })]))
    }
  }

  function selectHost(useThisDevice, control) {
    control.disabled = true
    UI.request('select-host', { useThisDevice: useThisDevice }).then(function (role) {
      current = Object.assign({}, current || {}, { role: role })
      renderHost(current)
      setStatus(t('saved'))
    }).catch(function (err) {
      control.disabled = false
      setStatus(t('saveFailed') + (err.code || err.message), true)
    })
  }

  function renderModel() {
    $('#model').textContent = (current && current.routeLabel) || t('modelNone')
    $('#clear').disabled = !(current && current.config && current.config.route)
    $('#pick').disabled = !(current && current.pickModel)
  }

  function renderBaselineSelect() {
    var sel = $('#baselineDevice')
    sel.textContent = ''
    var list = inventory.devices && inventory.devices.length ? inventory.devices : [{ deviceId: 'local', deviceName: t('localTag') }]
    var target = (current && current.config && current.config.baselineDeviceId) || 'local'
    var found = false
    list.forEach(function (d) {
      var opt = el('option', { value: d.deviceId, text: d.deviceName + (d.local ? ' (' + t('localTag') + ')' : '') })
      if (d.deviceId === target) { opt.selected = true; found = true }
      sel.appendChild(opt)
    })
    if (!found) {
      var extra = el('option', { value: target, text: target })
      extra.selected = true
      sel.appendChild(extra)
    }
  }

  function renderDevices() {
    var box = $('#devices')
    box.textContent = ''
    var list = inventory.devices || []
    if (!list.length) { box.appendChild(el('div', { class: 'hint', text: t('noDevices') })); return }
    list.forEach(function (d) {
      var cb = el('input', { type: 'checkbox' })
      cb.checked = selectedDevices.has(d.deviceId)
      cb.addEventListener('change', function () {
        if (cb.checked) selectedDevices.add(d.deviceId)
        else selectedDevices.delete(d.deviceId)
        save({ selectedDevices: Array.from(selectedDevices) })
      })
      var statusText = d.online ? t('online') : t('offline')
      box.appendChild(el('label', { class: 'item device' + (d.online ? '' : ' offline') }, [
        cb,
        el('span', { text: d.deviceName }),
        el('small', { text: (d.local ? t('localTag') + ' · ' : '') + statusText })
      ]))
    })
  }

  function renderSsh() {
    var box = $('#sshHosts')
    box.textContent = ''
    var list = inventory.sshHosts || []
    if (!list.length) { box.appendChild(el('div', { class: 'hint', text: t('noSsh') })); return }
    list.forEach(function (h) {
      var cb = el('input', { type: 'checkbox' })
      cb.checked = selectedSsh.has(h.id)
      cb.addEventListener('change', function () {
        if (cb.checked) selectedSsh.add(h.id)
        else selectedSsh.delete(h.id)
        save({ selectedSshHosts: Array.from(selectedSsh) })
      })
      box.appendChild(el('label', { class: 'item' }, [
        cb,
        el('span', { text: h.displayName }),
        el('small', { text: (h.hostname ? h.hostname + ':' + h.port + ' · ' : '') + h.status })
      ]))
    })
  }

  function loadInventory() {
    $('#invStatus').textContent = t('loading')
    $('#sshStatus').textContent = t('loading')
    return UI.request('list-inventory', {}, 30000).then(function (data) {
      inventory = data || { devices: [], sshHosts: [] }
      $('#invStatus').textContent = data.devicesError || ''
      $('#sshStatus').textContent = data.sshError || ''
      renderDevices()
      renderSsh()
      renderBaselineSelect()
    }).catch(function (err) {
      $('#invStatus').textContent = err.code || err.message
      $('#sshStatus').textContent = err.code || err.message
    })
  }

  function render(state) {
    current = state
    var cfg = state.config || {}
    selectedDevices = new Set(cfg.selectedDevices || [])
    selectedSsh = new Set(cfg.selectedSshHosts || [])
    renderHost(state)
    $('#interval').value = cfg.intervalMinutes || 30
    Array.prototype.forEach.call(document.querySelectorAll('input[name=deviceScope]'), function (r) {
      r.checked = r.value === (cfg.deviceScope || 'all')
    })
    $('#devicePicker').hidden = (cfg.deviceScope || 'all') !== 'selected'
    $('#sshActiveProbe').checked = cfg.sshActiveProbe !== false
    var checks = cfg.checks || {}
    $('#checkSubs').checked = checks.subscriptions !== false
    $('#checkGroups').checked = checks.providerGroups !== false
    $('#checkRoutes').checked = checks.routes !== false
    $('#compareBaseline').checked = cfg.compareAgainstBaseline !== false
    $('#providerIds').value = (cfg.providerIds || []).join(', ')
    $('#autoFix').checked = cfg.autoFix === true
    $('#notify').value = cfg.notifyInstruction || ''
    renderSuggest()
    renderModel()
    renderBaselineSelect()
    renderDevices()
    renderSsh()
  }

  $('#interval').addEventListener('change', function () { save({ intervalMinutes: Number($('#interval').value) }) })
  Array.prototype.forEach.call(document.querySelectorAll('input[name=deviceScope]'), function (r) {
    r.addEventListener('change', function () {
      $('#devicePicker').hidden = r.value !== 'selected'
      save({ deviceScope: r.value })
    })
  })
  $('#refreshInv').addEventListener('click', loadInventory)
  $('#refreshSsh').addEventListener('click', loadInventory)
  $('#sshActiveProbe').addEventListener('change', function () { save({ sshActiveProbe: $('#sshActiveProbe').checked }) })
  function saveChecks() {
    save({ checks: { subscriptions: $('#checkSubs').checked, providerGroups: $('#checkGroups').checked, routes: $('#checkRoutes').checked } })
  }
  $('#checkSubs').addEventListener('change', saveChecks)
  $('#checkGroups').addEventListener('change', saveChecks)
  $('#checkRoutes').addEventListener('change', saveChecks)
  $('#compareBaseline').addEventListener('change', function () { save({ compareAgainstBaseline: $('#compareBaseline').checked }) })
  $('#baselineDevice').addEventListener('change', function () { save({ baselineDeviceId: $('#baselineDevice').value }) })
  $('#providerIds').addEventListener('input', function () { debounceSave({ providerIds: $('#providerIds').value }) })

  $('#pick').addEventListener('click', function () {
    $('#pick').disabled = true
    UI.request('pick-model', {}, 120000).then(function (res) {
      $('#pick').disabled = false
      if (res && res.picked && res.route) save({ route: res.route })
    }).catch(function (err) {
      $('#pick').disabled = false
      setStatus(err.code || err.message, true)
    })
  })
  $('#clear').addEventListener('click', function () { save({ route: null }) })

  $('#autoFix').addEventListener('change', function () {
    var want = $('#autoFix').checked
    $('#autoFix').disabled = true
    UI.request('set-auto-fix', { enable: want }, 120000).then(function (data) {
      $('#autoFix').disabled = false
      current = Object.assign({}, current || {}, data)
      $('#autoFix').checked = !!(data && data.config && data.config.autoFix)
      setStatus(t('saved'))
    }).catch(function (err) {
      $('#autoFix').disabled = false
      $('#autoFix').checked = false
      setStatus(t('fixConfirmUnavailable') + (err.code || err.message), true)
    })
  })

  $('#notify').addEventListener('input', function () {
    renderSuggest()
    debounceSave({ notifyInstruction: $('#notify').value })
  })
  $('#useBark').addEventListener('click', function () {
    $('#notify').value = t('suggestText')
    renderSuggest()
    save({ notifyInstruction: $('#notify').value })
  })

  UI.request('get-state').then(function (state) {
    render(state)
    return loadInventory()
  }).catch(function (err) { setStatus(t('loadFailed') + (err.code || err.message), true) })
})()
