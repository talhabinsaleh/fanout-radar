/* Fanout Radar: popup */
(function () {
  'use strict';
  var R = window.FanoutRows;
  var settings = {}, tab = null, platform = null;
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function bg(msg) { return new Promise(function (res) { chrome.runtime.sendMessage(msg, function (r) { res(r || { ok: false, error: chrome.runtime.lastError && chrome.runtime.lastError.message }); }); }); }
  function save(patch) { settings = Object.assign({}, settings, patch); return new Promise(function (r) { chrome.storage.sync.set({ settings: settings }, r); }); }
  function msg(el, text, cls) { el.textContent = text || ''; el.className = 'msg ' + (cls || ''); }
  function platformOf(url) { return /^https:\/\/gemini\.google\.com\//.test(url || '') ? 'gemini' : (/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(url || '') ? 'chatgpt' : null); }

  async function openDashboard() {
    try { await chrome.sidePanel.open({ windowId: tab ? tab.windowId : undefined }); window.close(); }
    catch (e) { chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel/sidepanel.html') }); }
  }
  $('openDash').onclick = openDashboard;
  $('dashBtn').onclick = openDashboard;

  // ---- setup ----
  function showSetup() {
    $('setup').classList.remove('hidden'); $('main').classList.add('hidden');
    $('sheetInput').value = settings.sheetUrl || '';
    fetch(FR_CONFIG.API_BASE + '/api/info').then(function (r) { return r.json(); }).then(function (j) {
      $('saEmail').textContent = j.serviceAccountEmail || 'server not configured yet';
    }).catch(function () { $('saEmail').textContent = 'could not reach the Fanout Radar server'; });
  }
  $('copySa').onclick = function () { navigator.clipboard.writeText($('saEmail').textContent); $('copySa').textContent = 'Copied'; };
  $('connectBtn').onclick = async function () {
    var url = $('sheetInput').value.trim();
    if (!/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(url)) return msg($('setupMsg'), 'That doesn’t look like a Google Sheet link.', 'err');
    $('connectBtn').disabled = true; msg($('setupMsg'), 'Checking access…');
    var r = await bg({ type: 'connectSheet', settings: { sheetUrl: url, webhookUrl: '' } });
    $('connectBtn').disabled = false;
    if (!r.ok) return msg($('setupMsg'), r.error, 'err');
    await save({ sheetUrl: url, sheetTitle: r.title || 'Google Sheet', setupDone: true });
    msg($('setupMsg'), 'Connected to “' + (r.title || 'your sheet') + '”', 'ok');
    setTimeout(showMain, 600);
  };
  $('skipSetup').onclick = function () { showMain(); };
  $('changeSheet').onclick = showSetup;
  $('dropSheet').onclick = async function () { await save({ sheetUrl: '', sheetTitle: '', webhookUrl: '' }); showMain(); };

  // ---- main ----
  function renderPlatforms() {
    var p = settings.platforms || { chatgpt: true, gemini: true };
    $('pfChatgpt').checked = p.chatgpt !== false; $('pfGemini').checked = p.gemini !== false;
    $('platChatgpt').classList.toggle('on', p.chatgpt !== false); $('platGemini').classList.toggle('on', p.gemini !== false);
    $('platChatgpt').classList.toggle('current', platform === 'chatgpt'); $('platGemini').classList.toggle('current', platform === 'gemini');
  }
  function onPlat() {
    save({ platforms: { chatgpt: $('pfChatgpt').checked, gemini: $('pfGemini').checked } }).then(renderPlatforms);
  }
  $('pfChatgpt').onchange = onPlat; $('pfGemini').onchange = onPlat;

  function renderRec() {
    var on = settings.recording === true;
    $('recToggle').checked = on;
    $('master').classList.toggle('on', on);
    $('masterTitle').textContent = on ? 'Recording is ON' : 'Recording is OFF';
    $('masterDesc').textContent = on ? 'New ChatGPT / Gemini answers are captured. Turn off when you’re done.'
      : 'Use ChatGPT and Gemini normally: nothing is recorded. Batch turns it on by itself while it runs.';
    $('recOnly').classList.toggle('dim', !on);
  }
  $('recToggle').onchange = function () {
    save({ recording: $('recToggle').checked }).then(function () {
      renderRec(); renderAuto(); refreshCapture();
      if (settings.recording && tab && platform) msg($('captureMsg'), 'Reload this ' + (platform === 'gemini' ? 'Gemini' : 'ChatGPT') + ' tab if the answer box doesn’t appear.', '');
      else msg($('captureMsg'), '');
    });
  };

  function renderAuto() {
    var on = settings.autoCapture !== false;
    $('autoToggle').checked = on;
    var sheet = !!(settings.sheetUrl || settings.webhookUrl);
    $('autoDesc').textContent = on ? 'ON: every answer is saved' + (sheet ? ' and sent to your Sheet.' : '. Download them anytime as Excel.') : 'OFF: answers wait until you click Capture.';
  }
  $('autoToggle').onchange = function () { save({ autoCapture: $('autoToggle').checked }).then(function () { renderAuto(); refreshCapture(); }); };

  function card(c, label) {
    if (!c) return '';
    var web = (c.queries || []).filter(function (q) { return q.type !== 'image'; });
    var srcs = c.sources || [], cited = srcs.filter(function (s) { return s.cited; }).length;
    var t = R.parseTargets(settings.targetDomains || '');
    var ts = R.targetStats(c, t);
    return '<div class="tabinfo">' + esc(label) + '</div><div class="card"><div class="prompt">' + esc((c.prompt || '(prompt not captured)').slice(0, 140)) + '</div>' +
      '<div class="badges"><span class="b ' + (c.platform === 'gemini' ? 'g' : 'brand') + '">' + (c.platform === 'gemini' ? 'Gemini' : 'ChatGPT') + '</span>' +
      (c.platform === 'gemini' && !web.length ? '' : '<span class="b brand">' + web.length + ' fan-outs</span>') +
      '<span class="b">' + srcs.length + ' read</span><span class="b">' + cited + ' cited</span>' +
      (t.length ? (ts.cited ? '<span class="b ok">target cited</span>' : '<span class="b warn">target not cited</span>') : '') + '</div>' +
      (web.length ? '<ul class="q">' + web.slice(0, 6).map(function (q) { return '<li>' + esc(q.q) + '</li>'; }).join('') + (web.length > 6 ? '<li>+' + (web.length - 6) + ' more…</li>' : '') + '</ul>' : '') +
      (c.platform === 'gemini' && !web.length ? '<div class="note">Gemini doesn’t reveal its search queries, so its sources and citations are captured instead.</div>' : '') + '</div>';
  }

  async function refreshCapture() {
    var btn = $('captureBtn');
    if (!tab || !platform) {
      btn.disabled = true; btn.textContent = 'Open ChatGPT or Gemini to capture';
      $('tabInfo').innerHTML = '<a class="mini-link" href="https://chatgpt.com/" target="_blank">Open ChatGPT</a> · <a class="mini-link" href="https://gemini.google.com/app" target="_blank">Open Gemini</a>';
      chrome.storage.local.get('captures', function (r) { var c = (r.captures || [])[0]; $('lastCard').innerHTML = card(c, 'Last saved capture'); });
      return;
    }
    var pend = await bg({ type: 'pendingCount', tabId: tab.id });
    var status = await new Promise(function (res) { chrome.tabs.sendMessage(tab.id, { cmd: 'status' }, function (r) { void chrome.runtime.lastError; res(r || null); }); });
    if (!status) {
      btn.disabled = true; btn.textContent = 'Reload this tab once to start capturing';
      $('tabInfo').textContent = 'Fanout Radar starts listening when the page loads. Reload, then ask your question.';
      $('lastCard').innerHTML = '';
      return;
    }
    var n = pend.count || 0;
    if (n) { btn.disabled = false; btn.textContent = n > 1 ? 'Capture ' + n + ' answers' : 'Capture last answer'; }
    else if (status.latest && status.latest.final && status.state === 'saved') { btn.disabled = true; btn.textContent = 'Last answer saved ✓'; }
    else if (status.latest && !status.latest.final) { btn.disabled = true; btn.textContent = 'Capturing… wait for the answer to finish'; }
    else if (settings.recording !== true) { btn.disabled = true; btn.textContent = 'Turn recording on to capture'; }
    else { btn.disabled = true; btn.textContent = settings.autoCapture !== false ? 'Listening: answers save automatically' : 'Ask a question, then click Capture'; }
    $('tabInfo').textContent = '';
    $('lastCard').innerHTML = card(pend.last || status.latest, n ? 'Waiting to be saved' : 'This tab');
  }
  $('captureBtn').onclick = async function () {
    $('captureBtn').disabled = true;
    var r = await bg({ type: 'captureNow', tabId: tab.id });
    msg($('captureMsg'), r.ok ? 'Saved ' + r.count + ' answer' + (r.count === 1 ? '' : 's') + (settings.sheetUrl ? ' and sent to your Sheet.' : '.') : r.error, r.ok ? 'ok' : 'err');
    refreshCapture();
  };

  function showMain() {
    $('setup').classList.add('hidden'); $('main').classList.remove('hidden');
    $('sheetDot').classList.toggle('on', !!(settings.sheetUrl || settings.webhookUrl));
    $('sheetName').textContent = settings.sheetUrl ? (settings.sheetTitle || 'Google Sheet') : (settings.webhookUrl ? 'Apps Script sheet' : 'Saved in this browser · Google Sheet optional');
    $('openSheet').classList.toggle('hidden', !settings.sheetUrl);
    if (settings.sheetUrl) $('openSheet').href = settings.sheetUrl;
    $('changeSheet').textContent = settings.sheetUrl ? 'Change' : 'Connect';
    $('dropSheet').classList.toggle('hidden', !(settings.sheetUrl || settings.webhookUrl));
    renderRec(); renderPlatforms(); renderAuto(); refreshCapture(); showLoc();
  }

  async function showLoc() {
    var C = window.FanoutCountries;
    var st = await chrome.storage.local.get(['proxies', 'activeProxy']);
    var want = (st.proxies || []).find(function (p) { return p.id === st.activeProxy; });
    var r = await bg({ type: 'whereAmI' });
    var row = $('locRow');
    if (!r.ok) { $('locText').textContent = '⚠ ' + r.error; row.className = 'loc-row warn'; return; }
    $('locText').innerHTML = 'Searching from <b>' + C.flag(r.country) + ' ' + esc(C.name(r.country)) + '</b>' + (want ? (want.country === r.country ? ' ✓' : ' ⚠') : ' (your real location)');
    row.className = 'loc-row ' + (want && want.country === r.country ? 'ok' : 'warn');
  }
  $('locChange').onclick = function () { chrome.storage.local.set({ openTab: 'settings' }, openDashboard); };

  $('xlsxBtn').onclick = function () {
    chrome.storage.local.get('captures', function (r) {
      var caps = r.captures || [];
      if (!caps.length) return msg($('xlsxMsg'), 'Nothing captured yet.', 'err');
      var data = FanoutXlsx.build(R.workbook(caps, R.parseTargets(settings.targetDomains || ''), settings));
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = 'fanout-radar-report-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '.xlsx';
      a.click();
      msg($('xlsxMsg'), 'Downloaded: ' + caps.length + ' answers, 4 tabs.', 'ok');
    });
  };

  chrome.runtime.onMessage.addListener(function (m) {
    if (m.type === 'pendingChanged' || m.type === 'captureSaved' || m.type === 'liveProgress') refreshCapture();
  });

  chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
    tab = tabs[0] || null; platform = tab ? platformOf(tab.url) : null;
    chrome.storage.sync.get('settings', function (r) {
      settings = Object.assign({ autoCapture: true, platforms: { chatgpt: true, gemini: true } }, (r && r.settings) || {});
      showMain();
    });
  });
})();
