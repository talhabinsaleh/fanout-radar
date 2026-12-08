/* Fanout Radar: background service worker (v2: ChatGPT + Gemini, Google Sheet by link). */
importScripts('config.js', 'rows.js');

var DEFAULT_SETTINGS = {
  sheetUrl: '',            // Google Sheet link (written through the Fanout Radar web API)
  sheetTitle: '',
  autoCapture: true,       // ON: every answer is saved; OFF: answers wait for "Capture"
  platforms: { chatgpt: true, gemini: true },
  autoSync: true,
  targetDomains: '',
  showWidget: true,
  includeImages: false,
  fanoutTab: 'AI Fan-Outs',
  sourcesTab: 'AI Sources',
  freqTab: 'Fan-Out Frequency',
  webhookUrl: '',          // advanced: own Apps Script instead of the web API
  secret: '',
  maxCaptures: 5000
};

function getSettings() {
  return new Promise(function (res) {
    chrome.storage.sync.get('settings', function (r) {
      var s = Object.assign({}, DEFAULT_SETTINGS, (r && r.settings) || {});
      s.platforms = Object.assign({}, DEFAULT_SETTINGS.platforms, s.platforms || {});
      res(s);
    });
  });
}
function getCaptures() { return new Promise(function (res) { chrome.storage.local.get('captures', function (r) { res((r && r.captures) || []); }); }); }
function getAll() { return Promise.all([getSettings(), getCaptures()]).then(function (a) { return { settings: a[0], captures: a[1] }; }); }
function setCaptures(caps) { return new Promise(function (res) { chrome.storage.local.set({ captures: caps }, res); }); }
function session(key) { return new Promise(function (res) { chrome.storage.session.get(key, function (r) { res((r && r[key]) || {}); }); }); }
function setSession(obj) { return new Promise(function (res) { chrome.storage.session.set(obj, res); }); }

chrome.runtime.onInstalled.addListener(function () {
  chrome.storage.local.get(['settings'], function (r) {
    // migrate v1 local settings into synced settings
    chrome.storage.sync.get('settings', function (s) {
      var merged = Object.assign({}, DEFAULT_SETTINGS, (r && r.settings) || {}, (s && s.settings) || {});
      chrome.storage.sync.set({ settings: merged });
    });
  });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(function () {});
});

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
var queue = Promise.resolve();
function serial(fn) { queue = queue.then(fn, fn); return queue; }

function broadcast(msg) { try { chrome.runtime.sendMessage(msg, function () { void chrome.runtime.lastError; }); } catch (e) {} }

function updateBadge(cap, tabId) {
  var n = (cap.queries || []).filter(function (q) { return q.type !== 'image'; }).length;
  if (!n && cap.platform === 'gemini') n = (cap.sources || []).length;
  var o = { text: n ? String(n) : '' };
  if (tabId != null) o.tabId = tabId;
  chrome.action.setBadgeText(o).catch(function () {});
  var c = { color: cap.platform === 'gemini' ? '#1a73e8' : '#4f46e5' };
  if (tabId != null) { c.tabId = tabId; chrome.action.setBadgeBackgroundColor(c).catch(function () {}); }
}

/** Save one capture (merging duplicates of the same stream). */
function saveCapture(cap, tabId, temporary, tag) {
  return serial(async function () {
    var all = await getAll();
    var caps = all.captures;
    var merged = null;
    if (cap.viaWebSocket || (!cap.prompt && cap.platform !== 'gemini')) {
      merged = caps.find(function (c) {
        return c.conversationId && c.conversationId === cap.conversationId && !c.complete && (Date.now() - c.savedAt) < 10 * 60 * 1000;
      });
    }
    if (merged) {
      mergeInto(merged, cap);
    } else {
      var same = caps.find(function (c) { return c.streamId && c.streamId === cap.streamId; });
      var rec = same || { id: uid(), savedAt: Date.now() };
      Object.assign(rec, {
        streamId: cap.streamId, platform: cap.platform || 'chatgpt', prompt: cap.prompt, model: cap.model,
        conversationId: cap.conversationId, chatUrl: cap.chatUrl || '', messageId: cap.messageId,
        complete: cap.complete !== false, queries: cap.queries || [], sources: cap.sources || [],
        citations: cap.citations || [], opened: cap.opened || [], url: cap.url, location: cap.location || '', ipCountry: cap.ipCountry || '',
        temporary: !!temporary, fromSaved: !!cap.fromSaved, title: cap.title || rec.title || ''
      });
      if (same) rec.synced = false;
      if (tag && !rec.tags && !cap.fromSaved) { rec.tags = tag.tags || {}; rec.run = tag.run; rec.basePrompt = tag.basePrompt; rec.batchId = tag.batchId; }
      if (!same) caps.unshift(rec);
      merged = rec;
    }
    if (caps.length > all.settings.maxCaptures) caps.length = all.settings.maxCaptures;
    await setCaptures(caps);
    updateBadge(merged, tabId);
    broadcast({ type: 'captureSaved', capture: merged, tabId: tabId });
    if (all.settings.autoSync && (all.settings.sheetUrl || all.settings.webhookUrl) && merged.complete !== false) {
      syncCaptures([merged.id]).catch(function (e) { broadcast({ type: 'syncError', error: e.message }); });
    }
    return merged;
  });
}

function mergeInto(target, cap) {
  function addAll(list, items, key) {
    var seen = {}; list.forEach(function (x) { seen[key(x)] = 1; });
    (items || []).forEach(function (x) { if (!seen[key(x)]) { seen[key(x)] = 1; list.push(x); } });
  }
  addAll(target.queries, cap.queries, function (q) { return q.q.toLowerCase(); });
  target.queries.forEach(function (q, i) { q.order = i + 1; });
  addAll(target.sources, cap.sources, function (s) { return s.url; });
  addAll(target.citations, cap.citations, function (u) { return u; });
  addAll(target.opened, cap.opened, function (u) { return u; });
  if (cap.complete) target.complete = true;
  target.synced = false;
}

/** A final answer arrived from a tab: save it, or hold it if Auto-capture is off. */
async function onFinal(cap, tabId, temporary) {
  var s = await getSettings();
  var platform = cap.platform || 'chatgpt';
  if (s.platforms[platform] === false) return { ok: true, ignored: true };
  var tags = await session('batchTags');
  var tag = tabId != null ? tags[tabId] : null;
  if (s.autoCapture || tag || cap.fromSaved) {
    var rec = await saveCapture(cap, tabId, temporary, tag);
    return { ok: true, saved: true, id: rec && rec.id };
  }
  var pending = await session('pending');
  var list = pending[tabId] || [];
  var i = list.findIndex(function (c) { return c.streamId === cap.streamId; });
  var entry = { cap: cap, temporary: !!temporary };
  if (i >= 0) list[i] = entry; else list.push(entry);
  pending[tabId] = list.slice(-20);
  await setSession({ pending: pending });
  updateBadge(cap, tabId);
  chrome.action.setBadgeBackgroundColor({ tabId: tabId, color: '#f97316' }).catch(function () {});
  broadcast({ type: 'pendingChanged', tabId: tabId, count: pending[tabId].length });
  return { ok: true, pending: true };
}

/** "Capture" button: save the answers that are waiting for this tab. */
async function captureNow(tabId, onlyLast) {
  var pending = await session('pending');
  var list = pending[tabId] || [];
  if (onlyLast && list.length) list = list.slice(-1);
  var saved = [];
  for (var i = 0; i < list.length; i++) saved.push(await saveCapture(list[i].cap, tabId, list[i].temporary, null));
  delete pending[tabId];
  await setSession({ pending: pending });
  if (saved.length) chrome.tabs.sendMessage(tabId, { cmd: 'markSaved' }, function () { void chrome.runtime.lastError; });
  broadcast({ type: 'pendingChanged', tabId: tabId, count: 0 });
  return { ok: true, count: saved.length, ids: saved.map(function (c) { return c.id; }) };
}

chrome.tabs.onRemoved.addListener(function (tabId) {
  session('pending').then(function (p) { if (p[tabId]) { delete p[tabId]; setSession({ pending: p }); } });
});

// ---- Google Sheets -----------------------------------------------------------
async function postToSheet(settings, payload) {
  if (settings.sheetUrl) {
    var path = payload.action === 'ping' ? '/api/connect' : '/api/append';
    var res = await fetch(FR_CONFIG.API_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Fanout-Radar': FR_CONFIG.VERSION },
      body: JSON.stringify(Object.assign({ sheetUrl: settings.sheetUrl }, payload))
    });
    var j;
    try { j = await res.json(); } catch (e) { throw new Error('Fanout Radar server did not answer (HTTP ' + res.status + ')'); }
    if (!j.ok) throw new Error(j.error || ('HTTP ' + res.status));
    return j;
  }
  if (settings.webhookUrl) {
    var r2 = await fetch(settings.webhookUrl, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ secret: settings.secret || '' }, payload)), redirect: 'follow'
    });
    var t = await r2.text(), j2;
    try { j2 = JSON.parse(t); } catch (e) { throw new Error(/<html/i.test(t) ? 'The Apps Script URL answered with a web page. Check it ends in /exec and access is "Anyone".' : t.slice(0, 200)); }
    if (!j2.ok) throw new Error(j2.error || 'Sheet rejected the data');
    return j2;
  }
  throw new Error('No Google Sheet connected yet. Open the extension and paste your Sheet link.');
}

function syncCaptures(ids) {
  return serial(async function () {
    var all = await getAll();
    var targets = FanoutRows.parseTargets(all.settings.targetDomains);
    var want = ids ? all.captures.filter(function (c) { return ids.indexOf(c.id) >= 0; }) : all.captures.filter(function (c) { return !c.synced; });
    want = want.filter(function (c) { return c.complete !== false || (c.queries && c.queries.length); });
    if (!want.length) return { ok: true, fanouts: 0, sources: 0, captures: 0 };
    want = want.slice().sort(function (a, b) { return a.savedAt - b.savedAt; });
    var fan = [], src = [];
    want.forEach(function (c) { fan = fan.concat(FanoutRows.fanoutRows(c, targets, all.settings)); src = src.concat(FanoutRows.sourceRows(c, targets)); });
    // keep each request comfortably small
    var CH = 1500;
    for (var i = 0; i < Math.max(fan.length, src.length); i += CH) {
      await postToSheet(all.settings, {
        action: 'append',
        tabs: [
          { name: all.settings.fanoutTab, headers: FanoutRows.FANOUT_HEADERS, rows: fan.slice(i, i + CH), idColumn: 'Capture ID' },
          { name: all.settings.sourcesTab, headers: FanoutRows.SOURCE_HEADERS, rows: src.slice(i, i + CH), idColumn: 'Capture ID' }
        ]
      });
    }
    var fresh = await getCaptures();
    var done = {}; want.forEach(function (c) { done[c.id] = 1; });
    fresh.forEach(function (c) { if (done[c.id]) { c.synced = true; c.syncedAt = Date.now(); } });
    await setCaptures(fresh);
    broadcast({ type: 'synced', ids: Object.keys(done) });
    return { ok: true, fanouts: fan.length, sources: src.length, captures: want.length };
  });
}

async function syncFrequency() {
  var all = await getAll();
  var targets = FanoutRows.parseTargets(all.settings.targetDomains);
  var groups = FanoutRows.aggregate(all.captures.filter(function (c) { return !c.fromSaved; }), targets, all.settings);
  var rows = FanoutRows.freqRows(groups);
  await postToSheet(all.settings, { action: 'replace', tabs: [{ name: all.settings.freqTab, headers: FanoutRows.FREQ_HEADERS, rows: rows }] });
  return { ok: true, rows: rows.length };
}

chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
  if (!msg || !msg.type) return;
  var tabId = sender && sender.tab ? sender.tab.id : (msg.tabId != null ? msg.tabId : null);
  function ok(p) { p.then(reply, function (e) { reply({ ok: false, error: e && e.message || String(e) }); }); return true; }
  switch (msg.type) {
    case 'capture': return ok(onFinal(msg.capture, tabId, msg.temporary));
    case 'progress':
      if (tabId != null) {
        var c = msg.capture, n = (c.queries || []).filter(function (q) { return q.type !== 'image'; }).length || (c.platform === 'gemini' ? (c.sources || []).length : 0);
        chrome.action.setBadgeText({ tabId: tabId, text: n ? String(n) : '…' }).catch(function () {});
      }
      broadcast({ type: 'liveProgress', capture: msg.capture, tabId: tabId });
      return;
    case 'captureNow': return ok(captureNow(tabId, msg.onlyLast));
    case 'pendingCount': return ok(session('pending').then(function (p) { return { ok: true, count: (p[tabId] || []).length, last: (p[tabId] || []).slice(-1).map(function (e) { return e.cap; })[0] || null }; }));
    case 'saveScanned':
      return ok((async function () {
        for (var i = 0; i < msg.captures.length; i++) { var c = msg.captures[i]; c.streamId = 'saved-' + c.conversationId + '-' + i; await saveCapture(c, null, false, null); }
        return { ok: true, count: msg.captures.length };
      })());
    case 'sync': return ok(syncCaptures(msg.ids || null));
    case 'syncFrequency': return ok(syncFrequency());
    case 'connectSheet':
      return ok(getSettings().then(function (s) {
        var t = Object.assign({}, s, msg.settings || {});
        return postToSheet(t, { action: 'ping', tabs: [
          { name: t.fanoutTab, headers: FanoutRows.FANOUT_HEADERS },
          { name: t.sourcesTab, headers: FanoutRows.SOURCE_HEADERS }
        ] });
      }));
  }
});

// ---------- Search location: route ONLY ChatGPT + Gemini through a country proxy ----------
// Proxies live in chrome.storage.local (never synced, they can hold passwords).
var AI_HOSTS = ['chatgpt.com', 'chat.openai.com', 'openai.com', 'oaistatic.com', 'oaiusercontent.com', 'gemini.google.com', 'geminiweb-pa.clients6.google.com'];
var proxyAuth = null, authTries = {};

function pacFor(p) {
  var kind = p.scheme === 'socks5' ? 'SOCKS5' : p.scheme === 'socks4' ? 'SOCKS' : (p.scheme === 'https' ? 'HTTPS' : 'PROXY');
  var target = kind + ' ' + p.host + ':' + p.port;
  // No DIRECT fallback: if the proxy is down, ChatGPT/Gemini fail instead of silently using your real location.
  // The id comment makes every country a different proxy config, so Chrome drops the old connections.
  return '// fanout-radar ' + p.id + ' ' + Date.now() + '\n' +
    'function FindProxyForURL(url, host) {\n' +
    '  var h = host.toLowerCase();\n' +
    '  var list = ' + JSON.stringify(AI_HOSTS) + ';\n' +
    '  for (var i = 0; i < list.length; i++) { if (h === list[i] || dnsDomainIs(h, "." + list[i])) return "' + target + '"; }\n' +
    '  return "DIRECT";\n}';
}

/** A proxy account whose username/password/host contain {country} (lower case) or {COUNTRY} (upper case):
    one login, every country. activeProxy = 'acct:US' selects it for a country. */
function fillCountry(str, code) {
  return String(str || '').replace(/\{country\}/g, code.toLowerCase()).replace(/\{COUNTRY\}/g, code.toUpperCase());
}
function resolveProxy(r) {
  var a = r.activeProxy || '';
  if (a.indexOf('acct:') === 0 && r.proxyAccount && r.proxyAccount.host) {
    var code = a.slice(5), acc = r.proxyAccount;
    return { id: a, country: code, scheme: acc.scheme || 'http', host: fillCountry(acc.host, code), port: +fillCountry(String(acc.port), code),
      user: fillCountry(acc.user, code), pass: fillCountry(acc.pass, code) };
  }
  if (a.indexOf('free:') === 0) {               // free:CC:scheme:host:port (free public proxy, no login)
    var f = a.split(':');
    return { id: a, country: f[1], scheme: f[2], host: f[3], port: +f[4], user: '', pass: '' };
  }
  return (r.proxies || []).find(function (x) { return x.id === a; });
}

/** Free public proxies for a country, already tested against ChatGPT by the website (fastest first). */
async function freeList(code, fresh) {
  var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 40000);
  try {
    var r = await (await fetch(FR_CONFIG.API_BASE + '/api/proxies?country=' + code + '&max=12' + (fresh ? '&fresh=1' : ''), { cache: 'no-store', signal: ctl.signal })).json();
    return (r && r.proxies) || [];
  } catch (e) { return []; } finally { clearTimeout(t); }
}
/** Can the ChatGPT page itself load through the current proxy? (Some free proxies pass the small check but choke on pages.) */
async function pageLoads() {
  var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 25000);
  try { var res = await fetch('https://chatgpt.com/', { cache: 'no-store', credentials: 'omit', signal: ctl.signal }); await res.text(); return true; }
  catch (e) { return false; } finally { clearTimeout(t); }
}
/** Try free proxies one by one until one really shows the country. skip = ids that already failed. */
async function useFree(code, skip, previous) {
  skip = skip || [];
  // Free proxies come and go within minutes, so keep looking for ~3 minutes (fresh list each round).
  var until = Date.now() + 180000;
  for (var round = 0; round < 6 && Date.now() < until; round++) {
    if (round > 1) await new Promise(function (r) { setTimeout(r, 15000); });
    var list = await freeList(code, round > 0);
    var tries = 0;
    for (var i = 0; i < list.length && tries < 6; i++) {
      var p = list[i], id = 'free:' + code + ':' + p.scheme + ':' + p.host + ':' + p.port;
      if (skip.indexOf(id) >= 0) continue;
      tries++; skip.push(id);
      await chrome.storage.local.set({ activeProxy: id });
      await applyProxy();
      var w = await whereAmI();
      if (w.ok && w.country === code && await pageLoads()) return { ok: true, country: code, ip: w.ip, id: id, free: true, skip: skip, previous: previous };
    }
  }
  await chrome.storage.local.set({ activeProxy: previous || '' });
  await applyProxy();
  return { ok: false, skip: skip, previous: previous, error: 'No free proxy in ' + code + ' worked in 3 minutes. Try again later, or use “Tell ChatGPT the country”.' };
}

var lastProxyKey = null;
/** Chrome reuses an open proxy tunnel (and its login) for any later proxy config with the same host:port,
    so switching country by username alone could keep the old country. Each switch therefore uses a
    never-seen-before name for the same proxy: <random>.<proxy-ip>.sslip.io (public wildcard DNS that
    simply answers with the IP written in the name). Plain HTTP / SOCKS proxies only (no TLS to the proxy). */
async function proxyIp(host) {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host;
  var r = await (await fetch('https://dns.google/resolve?name=' + encodeURIComponent(host) + '&type=A', { cache: 'no-store' })).json();
  var a = (r.Answer || []).filter(function (x) { return x.type === 1; })[0];
  if (!a) throw new Error('Could not look up ' + host);
  return a.data;
}
var aliasFor = { key: '', host: '' };
async function freshHost(p, key) {
  if (p.scheme === 'https') return p.host;                 // TLS proxies need their real name
  if (!p.user) return p.host;                              // no login: each country is a different address anyway
  if (aliasFor.key === key && aliasFor.host) return aliasFor.host;
  try {
    var ip = await proxyIp(p.host);
    var label = String(p.country || 'x').toLowerCase() + '-' + Math.random().toString(36).slice(2, 10);
    aliasFor = { key: key, host: label + '.' + ip.replace(/\./g, '-') + '.sslip.io' };
    return aliasFor.host;
  } catch (e) { return p.host; }
}

async function applyProxy() {
  var r = await chrome.storage.local.get(['proxies', 'activeProxy', 'proxyAccount']);
  var p = resolveProxy(r);
  var key = p ? JSON.stringify([p.host, p.port, p.user, p.pass, p.scheme]) : '';
  lastProxyKey = key;
  if (p) { p = Object.assign({}, p); p.host = await freshHost(p, key); }
  if (!chrome.proxy) return { ok: false, error: 'proxy permission missing' };
  if (!p) {
    proxyAuth = null;
    await chrome.proxy.settings.clear({ scope: 'regular' });
    return { ok: true, active: null };
  }
  proxyAuth = p.user ? { username: p.user, password: p.pass || '' } : null;
  await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pacFor(p) } }, scope: 'regular' });
  return { ok: true, active: p.id };
}

if (chrome.webRequest && chrome.webRequest.onAuthRequired) {
  chrome.webRequest.onAuthRequired.addListener(function (details, callback) {
    if (!details.isProxy) { callback({}); return; }
    var go = function () {
      authTries[details.requestId] = (authTries[details.requestId] || 0) + 1;
      if (!proxyAuth || authTries[details.requestId] > 2) { callback({ cancel: true }); return; }
      callback({ authCredentials: proxyAuth });
    };
    if (proxyAuth) go(); else applyProxy().then(go);
  }, { urls: ['<all_urls>'] }, ['asyncBlocking']);
  chrome.webRequest.onCompleted.addListener(function (d) { delete authTries[d.requestId]; }, { urls: ['<all_urls>'] });
  chrome.webRequest.onErrorOccurred.addListener(function (d) { delete authTries[d.requestId]; }, { urls: ['<all_urls>'] });
}
chrome.runtime.onStartup.addListener(function () { applyProxy(); });

// Toolbar badge shows when recording is ON, so it is never left on by accident.
function recordingBadge() {
  chrome.storage.sync.get('settings', function (r) {
    var on = !!(r && r.settings && r.settings.recording);
    chrome.action.setBadgeText({ text: on ? 'ON' : '' }).catch(function () {});
    chrome.action.setBadgeBackgroundColor({ color: '#16a34a' }).catch(function () {});
    chrome.action.setTitle({ title: on ? 'Fanout Radar: recording ON' : 'Fanout Radar: off (click to turn on)' }).catch(function () {});
  });
}
chrome.storage.onChanged.addListener(function (ch, area) { if (area === 'sync' && ch.settings) recordingBadge(); });
recordingBadge();
applyProxy();

/** Which country ChatGPT sees right now (goes through the same proxy rules). */
async function whereAmI() {
  try {
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 20000);
    var t = await (await fetch('https://chatgpt.com/cdn-cgi/trace', { cache: 'no-store', credentials: 'omit', signal: ctl.signal })).text();
    clearTimeout(timer);
    var m = /^loc=([A-Z]{2})$/m.exec(t), ip = /^ip=(.+)$/m.exec(t);
    return { ok: true, country: m ? m[1] : '', ip: ip ? ip[1] : '' };
  } catch (e) {
    return { ok: false, error: 'Could not reach ChatGPT through this location. Check the proxy details.', detail: String(e && e.message || e) };
  }
}

chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
  if (msg.type === 'applyProxy') { applyProxy().then(reply, function (e) { reply({ ok: false, error: String(e && e.message || e) }); }); return true; }
  if (msg.type === 'whereAmI') { whereAmI().then(reply); return true; }
  // Batch: search from a country. Picks the proxy account (or a saved proxy for that country), then verifies.
  if (msg.type === 'useCountry') {
    (async function () {
      var r = await chrome.storage.local.get(['proxies', 'activeProxy', 'proxyAccount']);
      var id = '';
      var prev = msg.previous !== undefined ? msg.previous : (r.activeProxy || '');
      if (msg.code && msg.free) return useFree(msg.code, msg.skip, prev);
      if (msg.code) {
        var saved = (r.proxies || []).find(function (x) { return x.country === msg.code; });
        if (r.proxyAccount && r.proxyAccount.host) id = 'acct:' + msg.code;
        else if (saved) id = saved.id;
        else return { ok: false, error: 'No proxy for ' + msg.code + '. Add a proxy account in Settings → Search location.' };
      }
      if (msg.restore !== undefined) id = msg.restore;
      await chrome.storage.local.set({ activeProxy: id });
      await applyProxy();
      if (!msg.code) return { ok: true, previous: r.activeProxy || '' };
      var w = await whereAmI();
      if (!w.ok) return { ok: false, error: w.error, previous: r.activeProxy || '' };
      if (w.country !== msg.code) return { ok: false, error: 'The proxy gave an IP in ' + w.country + ', not ' + msg.code + '.', country: w.country, previous: r.activeProxy || '' };
      return { ok: true, country: w.country, ip: w.ip, previous: r.activeProxy || '' };
    })().then(reply);
    return true;
  }
});
