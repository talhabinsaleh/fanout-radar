/* Fanout Radar: side panel */
(function () {
  'use strict';
  var R = window.FanoutRows;
  var state = { settings: {}, captures: [], live: null, liveTabId: null, openIds: {}, batch: null };

  // ---------- helpers ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('show'); }, ms || 2600);
  }
  function bg(msg) {
    return new Promise(function (res) {
      chrome.runtime.sendMessage(msg, function (r) { res(r || { ok: false, error: chrome.runtime.lastError && chrome.runtime.lastError.message }); });
    });
  }
  function targets() { return R.parseTargets(state.settings.targetDomains); }
  function ago(ts) {
    var s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return s + 's ago'; if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago'; return R.fmtTime(ts);
  }
  function download(name, text) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function downloadXlsx(name, sheets) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([FanoutXlsx.build(sheets)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function stamp() { return new Date().toISOString().slice(0, 16).replace(/[-:T]/g, ''); }
  function copy(text, label) { navigator.clipboard.writeText(text).then(function () { toast(label || 'Copied'); }); }

  // ---------- tabs ----------
  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (x) { x.classList.toggle('active', x === b); });
      document.querySelectorAll('.panel').forEach(function (p) { p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab); });
      if (b.dataset.tab === 'insights') renderInsights();
      if (b.dataset.tab === 'history') renderHistory();
    });
  });
  // the popup can ask to open a specific tab (e.g. Settings → Search location)
  chrome.storage.local.get('openTab', function (r) {
    if (!r.openTab) return;
    chrome.storage.local.remove('openTab');
    var b = document.querySelector('.tab[data-tab="' + r.openTab + '"]'); if (b) b.click();
  });

  // ---------- rendering: a capture card ----------
  function captureCard(c, opts) {
    opts = opts || {};
    var t = targets();
    var ts = R.targetStats(c, t);
    var qs = (c.queries || []).filter(function (q) { return q.type !== 'image'; });
    var imgs = (c.queries || []).filter(function (q) { return q.type === 'image'; });
    var cited = (c.sources || []).filter(function (s) { return s.cited; });
    var badges = [];
    var gem = c.platform === 'gemini';
    badges.push(gem ? '<span class="b g">Gemini</span>' : '<span class="b brand">ChatGPT</span>');
    if (!gem || qs.length) badges.push('<span class="b brand">' + qs.length + ' fan-out' + (qs.length === 1 ? '' : 's') + '</span>');
    badges.push('<span class="b">' + (c.sources || []).length + ' read</span>');
    badges.push('<span class="b">' + cited.length + ' cited</span>');
    if (t.length) badges.push(ts.cited ? '<span class="b ok">Target cited</span>' : (ts.retrieved ? '<span class="b warn">Target read, not cited</span>' : '<span class="b bad">Target absent</span>'));
    if (c.run) badges.push('<span class="b">Run ' + c.run + '</span>');
    var tg = R.tagsOf(c);
    if (tg.category) badges.push('<span class="b">' + esc(tg.category.slice(0, 40)) + '</span>');
    var from = R.searchedFrom(c);
    if (from && !c.location) badges.push('<span class="b" title="Country of the internet address the AI saw">' + esc(from) + '</span>');
    if (c.fromSaved) badges.push('<span class="b">from saved chat</span>');
    if (c.location) badges.push('<span class="b" title="Location the AI searched from">' + esc(c.location) + '</span>');
    if (c.synced) badges.push('<span class="b ok">In Sheet</span>');
    if (opts.live && !c.final) badges.push('<span class="b warn">capturing…</span>');

    var qhtml = qs.length ? '<ul class="qlist">' + qs.map(function (q, i) {
      return '<li><span class="qn">' + (i + 1) + '</span><span class="qt ' + esc(q.type) + '">' + esc(q.type) + '</span><span class="qtext">' + esc(q.q) + '</span></li>';
    }).join('') + '</ul>' : '<div class="fine">' + (opts.live && !c.final ? 'Waiting for ChatGPT to search…' : (c.fromSaved ? 'ChatGPT strips queries from saved chats; sources below are recovered.' : (gem ? 'Gemini does not reveal its search queries. Its sources and citations are below.' : 'No web search in this answer.'))) + '</div>';
    if (imgs.length) qhtml += '<details class="src"><summary>Image searches (' + imgs.length + ') <span class="muted">· ChatGPT illustrating its answer</span></summary><ul class="slist">' +
      imgs.map(function (q) { return '<li><span class="star"></span><div>' + esc(q.q) + '</div></li>'; }).join('') + '</ul></details>';

    var srcs = (c.sources || []).slice().sort(function (a, b) { return (b.cited - a.cited); });
    var shtml = srcs.length ? '<details class="src"' + ((opts.openSources || (gem && !qs.length)) ? ' open' : '') + '><summary>Sources ' + (gem ? 'Gemini' : 'ChatGPT') + ' read (' + srcs.length + ') · ★ = cited</summary><ul class="slist">' + srcs.map(function (s) {
      var isT = R.isTarget(s.domain, t);
      return '<li><span class="star">' + (s.cited ? '★' : '') + '</span><div><a href="' + esc(s.url) + '" target="_blank" rel="noopener"' + (isT ? ' class="tgt"' : '') + '>' + esc(s.title || s.url) + '</a><div class="dom">' + esc(s.domain) + (s.pubDate ? ' · ' + esc(s.pubDate) : '') + '</div></div></li>';
    }).join('') + '</ul></details>' : '';

    var actions = opts.actions === false ? '' : '<div class="card-actions">' +
      (qs.length ? '<button class="btn sm" data-act="copyq" data-id="' + esc(c.id || '') + '">Copy queries</button>' : '') +
      (c.id ? '<button class="btn sm" data-act="sync" data-id="' + esc(c.id) + '">↑ Sheet</button>' : '') +
      (R.chatUrl(c) && !c.temporary ? '<a class="btn sm" href="' + esc(R.chatUrl(c)) + '" target="_blank" rel="noopener">Open chat</a>' : '') +
      (c.id ? '<button class="btn sm danger" data-act="del" data-id="' + esc(c.id) + '">Delete</button>' : '') + '</div>';

    return '<div class="card' + (opts.clickable ? ' hrow' : '') + '" data-id="' + esc(c.id || '') + '">' +
      '<div class="card-head"><div><div class="prompt">' + esc(c.prompt || c.title || '(prompt not captured)') + '</div>' +
      '<div class="meta">' + (c.savedAt ? ago(c.savedAt) : 'now') + (c.model ? ' · ' + esc(c.model) : '') + (R.tagsOf(c).topic ? ' · ' + esc(R.tagsOf(c).topic) : '') + '</div></div></div>' +
      '<div class="badges">' + badges.join('') + '</div>' +
      (opts.collapsed ? '' : qhtml + shtml + actions) + '</div>';
  }

  function bindCardActions(root) {
    root.querySelectorAll('[data-act]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        var id = el.dataset.id, c = state.captures.find(function (x) { return x.id === id; }) || (state.live && state.live.id === id ? state.live : null);
        if (el.dataset.act === 'copyq' && c) copy(R.seoQueries(c, state.settings).map(function (q) { return q.q; }).join('\n'), 'Queries copied');
        if (el.dataset.act === 'sync') syncIds([id]);
        if (el.dataset.act === 'del') {
          chrome.storage.local.get('captures', function (r) {
            chrome.storage.local.set({ captures: (r.captures || []).filter(function (x) { return x.id !== id; }) });
          });
        }
      });
    });
  }

  // ---------- LIVE ----------
  function renderLive() {
    var c = state.live;
    if (!c) {
      var last = state.captures.find(function (x) { return !x.fromSaved; });
      $('liveCard').innerHTML = last ? '<div class="fine" style="margin-bottom:6px">Last capture</div>' + captureCard(last, { openSources: false }) : '<div class="empty">No captures yet.<br>Open <b>chatgpt.com</b>, reload the tab once after installing, and ask a question.</div>';
    } else {
      var saved = c.streamId && state.captures.find(function (x) { return x.streamId === c.streamId; });
      $('liveCard').innerHTML = captureCard(saved ? Object.assign({}, saved, { final: true }) : c, { live: true });
    }
    bindCardActions($('liveCard'));
  }

  $('scanSaved').addEventListener('click', async function () {
    var tab = await activeChatTab('chatgpt');
    if (!tab) return toast('Open a ChatGPT chat in this window first');
    chrome.tabs.sendMessage(tab.id, { cmd: 'scanSaved' }, async function (r) {
      if (chrome.runtime.lastError || !r) return toast('Reload the ChatGPT tab once, then try again');
      if (!r.ok) return toast(r.error);
      var res = await bg({ type: 'saveScanned', captures: r.captures });
      toast('Recovered ' + (res.count || 0) + ' turn(s) from this chat');
    });
  });

  // ---------- BATCH ----------
  // Target market: the AI is told where the asker is, exactly like a local user would be. Free, any country.
  (function () {
    var C = window.FanoutCountries;
    $('batchMarket').innerHTML = '<option value="">📍 Not set (AI uses your real location)</option><option value="WW">🌍 Worldwide (no specific country)</option>' +
      C.LIST.map(function (c) { return '<option value="' + c.code + '">' + C.flag(c.code) + ' ' + c.name + '</option>'; }).join('');
    function help() {
      var v = $('batchMarket').value, n = v && v !== 'WW' ? C.name(v) : '';
      refreshMethod();
      if (n && methodOf() === 'real') { $('marketHelp').innerHTML = 'Before every question Fanout Radar checks ChatGPT really sees ' + esc(n) + '. If not, the batch stops, so data is never mixed.'; updateDetect(); return; }
      $('marketHelp').innerHTML = !v ? 'ChatGPT guesses the country from your internet address, so results lean to where you are now.'
        : v === 'WW' ? 'Each prompt ends with: <i>“Give a worldwide answer, not specific to any one country.”</i>'
        : 'Each prompt ends with: <i>“I’m based in ' + esc(n) + '.”</i> so the AI searches like a person in ' + esc(n) + '. The report shows this in <b>Target Market</b>.';
      updateDetect();
    }
    $('batchMarket').addEventListener('change', function () { chrome.storage.local.set({ lastMarket: $('batchMarket').value }); help(); });
    document.querySelectorAll('input[name=method]').forEach(function (r) { r.addEventListener('change', function () { chrome.storage.local.set({ lastMethod: methodOf() }); help(); }); });
    window.__marketHelp = help;
    chrome.storage.local.get('lastMarket', function (r) { $('batchMarket').value = r.lastMarket || ''; help(); });
  })();
  function ownProxy(code) { return !!(px.account || px.list.some(function (p) { return p.country === code; })); }
  // Always available: with no proxy of your own, free public proxies for that country are used.
  function realAvailable(code) { return !!(code && code !== 'WW'); }
  function methodOf() { var r = document.querySelector('input[name=method]:checked'); return r ? r.value : 'hint'; }
  var methodPref = '';
  chrome.storage.local.get('lastMethod', function (r) { methodPref = r.lastMethod || ''; if (window.__marketHelp) window.__marketHelp(); });
  function refreshMethod() {
    var v = $('batchMarket').value, specific = v && v !== 'WW';
    $('methodBox').classList.toggle('hidden', !specific);
    if (!specific) return;
    var n = window.FanoutCountries.name(v), ok = realAvailable(v);
    document.querySelectorAll('#methodBox .mName').forEach(function (e) { e.textContent = n; });
    var real = document.querySelector('input[name=method][value=real]'), hint = document.querySelector('input[name=method][value=hint]');
    real.disabled = !ok; $('mReal').classList.toggle('off', !ok);
    $('mRealNote').textContent = ownProxy(v) ? '' : 'Free: uses free public proxies in that country (picked and checked automatically; slower, may swap mid-batch).';
    var want = methodPref || (ok ? 'real' : 'hint');
    if (!real.checked && !hint.checked) (want === 'real' && ok ? real : hint).checked = true;
    if (real.checked && !ok) hint.checked = true;
  }
  function marketOf() {
    var v = $('batchMarket').value;
    if (!v) return { code: '', name: '', suffix: '', real: false };
    if (v === 'WW') return { code: 'WW', name: 'Worldwide', suffix: 'Give a worldwide answer, not specific to any one country.', real: false };
    var n = window.FanoutCountries.name(v);
    if (methodOf() === 'real' && realAvailable(v)) return { code: v, name: n + ' (real IP)', suffix: '', real: true, free: !ownProxy(v) };
    return { code: v, name: n + ' (told)', suffix: 'I’m based in ' + n + '.', real: false };
  }
  function withSuffix(p, sfx) { return sfx ? p + (/[.?!]\s*$/.test(p) ? ' ' : '. ') + sfx : p; }
  var batchPlatform = 'chatgpt';
  document.querySelectorAll('#batchPlatform .segb').forEach(function (b) {
    b.addEventListener('click', function () {
      batchPlatform = b.dataset.p;
      document.querySelectorAll('#batchPlatform .segb').forEach(function (x) { x.classList.toggle('active', x === b); });
      $('batchTemp').disabled = batchPlatform !== 'chatgpt';
      $('tempLabel').style.opacity = batchPlatform === 'chatgpt' ? 1 : .45;
    });
  });
  var parsed = { mode: 'lines', headers: [], rows: [] };

  function colIndex(name) {
    name = name.trim().toLowerCase();
    return parsed.headers.findIndex(function (h) { return h.trim().toLowerCase() === name; });
  }
  function findCol(re) { return parsed.headers.findIndex(function (h) { return re.test(h.trim()); }); }

  function parseBatch() {
    var text = $('batchInput').value.replace(/\r/g, '');
    var lines = text.split('\n').filter(function (l) { return l.trim(); });
    if (lines.some(function (l) { return l.indexOf('\t') >= 0; }) && lines.length > 1) {
      parsed.mode = 'table';
      parsed.headers = lines[0].split('\t');
      parsed.rows = lines.slice(1).map(function (l) { return l.split('\t'); });
      $('templateWrap').classList.remove('hidden');
      $('templateCols').innerHTML = parsed.headers.map(function (h) { return '<span class="chip" data-col="' + esc(h) + '">{' + esc(h) + '}</span>'; }).join('');
      $('templateCols').querySelectorAll('.chip').forEach(function (ch) {
        ch.onclick = function () { var i = $('batchTemplate'); i.value = (i.value ? i.value + ' ' : '') + '{' + ch.dataset.col + '}'; updateDetect(); };
      });
      if (!$('batchTemplate').value || colIndexFromTemplate() < 0) {
        var best = findCol(/cluster topic|article idea|topic|question|prompt|title/i);
        if (best < 0) best = findCol(/keyword/i);
        if (best < 0) best = 0;
        $('batchTemplate').value = '{' + parsed.headers[best].trim() + '}';
      }
    } else {
      parsed.mode = 'lines'; parsed.headers = []; parsed.rows = lines.map(function (l) { return [l.trim()]; });
      $('templateWrap').classList.add('hidden');
    }
    fillFilter();
    updateDetect();
  }
  function colIndexFromTemplate() {
    var m = /\{([^}]+)\}/.exec($('batchTemplate').value || '');
    return m ? colIndex(m[1]) : -1;
  }

  /** Column roles, guessed from header names so any layout / niche works. */
  function roles() {
    var cat = findCol(/^(pillar|category|group|section|theme|niche|vertical|department|service|product line)\b(?!\s*(id|#|no\.?|number)\b)/i);
    if (cat < 0) cat = findCol(/^pillar\s*id|category\s*id|group\s*id/i);
    var topic = findCol(/cluster topic|article idea|^topic|sub-?topic|^cluster\b(?!\s*#)|^question|^title|^idea|^page/i);
    var kw = findCol(/keyword|search term|^query|^search/i);
    return { cat: cat, topic: topic, kw: kw };
  }
  function buildItems() {
    var tpl = $('batchTemplate').value || '';
    var ro = roles(), fv = $('srcFilter').value, from = Math.max(1, +$('srcFrom').value || 1), to = +$('srcTo').value || Infinity;
    var items = parsed.rows.map(function (r) {
      if (parsed.mode === 'lines') return { prompt: r[0], tags: {} };
      function g(i) { return i >= 0 ? (r[i] || '').trim() : ''; }
      if (fv && g(ro.cat) !== fv) return null;
      var prompt = tpl.replace(/\{([^}]+)\}/g, function (m, name) { var i = colIndex(name); return i >= 0 ? (r[i] || '').trim() : m; }).trim();
      return { prompt: prompt, tags: { category: g(ro.cat), topic: g(ro.topic), keyword: g(ro.kw) } };
    }).filter(function (x) { return x && x.prompt && !/\{[^}]+\}/.test(x.prompt); });
    return items.slice(from - 1, to === Infinity ? undefined : to);
  }
  function fillFilter() {
    var ro = roles(), sel = $('srcFilter'), keep = sel.value;
    if (parsed.mode !== 'table' || ro.cat < 0) { sel.innerHTML = '<option value="">All rows</option>'; $('srcFilterName').textContent = 'category'; return; }
    var seen = {}, vals = [];
    parsed.rows.forEach(function (r) { var v = (r[ro.cat] || '').trim(); if (v && !seen[v]) { seen[v] = 1; vals.push(v); } });
    $('srcFilterName').textContent = parsed.headers[ro.cat].trim().toLowerCase();
    sel.innerHTML = '<option value="">All rows (' + parsed.rows.length + ')</option>' + vals.map(function (v) {
      var n = parsed.rows.filter(function (r) { return (r[ro.cat] || '').trim() === v; }).length;
      return '<option value="' + esc(v) + '">' + esc(v.slice(0, 60)) + ' (' + n + ')</option>';
    }).join('');
    if (vals.indexOf(keep) >= 0) sel.value = keep;
  }

  function updateDetect() {
    var items = buildItems();
    var runs = +$('batchRuns').value;
    if (!items.length) { $('batchDetect').textContent = ''; return; }
    var mins = Math.ceil(items.length * runs * (35 + +$('batchDelay').value) / 60);
    $('batchDetect').innerHTML = '<b>' + items.length + ' prompt' + (items.length > 1 ? 's' : '') + '</b> × ' + runs + ' run' + (runs > 1 ? 's' : '') + ' = ' + items.length * runs + ' ' + (batchPlatform === 'gemini' ? 'Gemini' : 'ChatGPT') + ' answers (~' + mins + ' min). First: “' + esc(items[0].prompt.slice(0, 90)) + '”';
  }
  ['input', 'change'].forEach(function (ev) {
    $('batchInput').addEventListener(ev, parseBatch);
    $('batchTemplate').addEventListener(ev, updateDetect);
    $('batchRuns').addEventListener(ev, updateDetect);
    $('batchDelay').addEventListener(ev, updateDetect);
    $('srcFilter').addEventListener(ev, updateDetect);
    $('srcFrom').addEventListener(ev, updateDetect);
    $('srcTo').addEventListener(ev, updateDetect);
  });

  // ---------- prompts from a Google Sheet link (read with the user's own Google login) ----------
  var srcSheet = null;
  document.querySelectorAll('#srcMode .segb').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('#srcMode .segb').forEach(function (x) { x.classList.toggle('active', x === b); });
      var sheet = b.dataset.m === 'sheet';
      $('sheetSrc').classList.toggle('hidden', !sheet);
      $('batchInput').classList.toggle('hidden', sheet);
      if (!sheet) { $('srcFrom').value = 1; $('srcTo').value = ''; $('srcFilter').value = ''; }
      parseBatch();
    });
  });
  function parseCSV(text) {
    var rows = [], row = [], f = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
      if (ch === '"') q = true;
      else if (ch === ',') { row.push(f); f = ''; }
      else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
      else if (ch !== '\r') f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  async function sheetFetch(url, html) {
    for (var attempt = 0; attempt < 3; attempt++) {
      var r = await fetch(url, { credentials: 'include', cache: 'no-store' });
      var t = await r.text();
      var isHtml = /^\s*<!DOCTYPE html|^\s*<html/i.test(t.slice(0, 200));
      if (r.ok && (html ? /items\.push\(\{name:/.test(t) : !isHtml)) return t;
      if (r.status === 401 || r.status === 403 || r.status === 404) break;
      await sleep(1500 * (attempt + 1));
    }
    throw new Error('Could not open this Sheet. Open the link once in this Chrome to check your Google account can see it.');
  }
  function decodeName(n) {
    try { return JSON.parse('"' + n.replace(/\\x([0-9a-f]{2})/gi, '\\u00$1') + '"'); } catch (e) { return n; }
  }
  async function loadSheetTabs() {
    var url = $('srcUrl').value.trim();
    var m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(url);
    if (!m) { $('srcInfo').textContent = 'That is not a Google Sheet link.'; return; }
    var gm = /[#&?]gid=(\d+)/.exec(url);
    $('srcInfo').textContent = 'Opening Sheet…'; $('srcLoad').disabled = true;
    try {
      var base = 'https://docs.google.com/spreadsheets/d/' + m[1] + '/';
      var html = await sheetFetch(base + 'htmlview', true);
      var re = /items\.push\(\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*", gid: "(\d+)"/g, t, tabs = [];
      while ((t = re.exec(html))) tabs.push({ name: decodeName(t[1]), gid: t[2] });
      var title = (/<title>([^<]*)<\/title>/.exec(html) || [])[1] || 'Sheet';
      if (!tabs.length) tabs.push({ name: 'First tab', gid: gm ? gm[1] : '0' });
      srcSheet = { id: m[1], base: base, tabs: tabs, title: title.replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/ - Google (Sheets|Drive)$/, '') };
      $('srcTab').innerHTML = tabs.map(function (x) { return '<option value="' + x.gid + '">' + esc(x.name) + '</option>'; }).join('');
      var pick = gm && tabs.some(function (x) { return x.gid === gm[1]; }) ? gm[1] : guessTab(tabs);
      $('srcTab').value = pick;
      $('srcPick').classList.remove('hidden');
      chrome.storage.local.set({ lastSrcUrl: url });
      await loadSheetTab();
    } catch (e) { $('srcInfo').textContent = e.message; }
    $('srcLoad').disabled = false;
  }
  function guessTab(tabs) {
    var best = tabs.find(function (x) { return /cluster|keyword|prompt|question|topic|idea/i.test(x.name); });
    return (best || tabs[0]).gid;
  }
  async function loadSheetTab() {
    if (!srcSheet) return;
    var gid = $('srcTab').value, name = $('srcTab').selectedOptions[0].textContent;
    $('srcInfo').textContent = 'Reading “' + name + '”…';
    try {
      var rows = parseCSV(await sheetFetch(srcSheet.base + 'export?format=csv&gid=' + gid));
      // header = first row with 2+ filled cells (skips title rows above the table)
      var h = rows.findIndex(function (r) { return r.filter(function (c) { return c.trim(); }).length >= 2; });
      if (h < 0) h = 0;
      rows = rows.slice(h).filter(function (r) { return r.some(function (c) { return c.trim(); }); });
      if (rows.length < 2) throw new Error('This tab has no rows under the header.');
      var clean = function (c) { return String(c).replace(/[\t\r\n]+/g, ' ').trim(); };
      var single = rows[0].filter(function (c) { return c.trim(); }).length < 2;
      $('batchInput').value = single ? rows.map(function (r) { return clean(r[0]); }).join('\n') : rows.map(function (r) { return r.map(clean).join('\t'); }).join('\n');
      $('batchTemplate').value = '';
      $('srcFilter').value = ''; $('srcFrom').value = 1; $('srcTo').value = '';
      parseBatch();
      var ro = roles();
      $('srcInfo').innerHTML = '<b>' + esc(srcSheet.title) + ' → ' + esc(name) + '</b>: ' + (rows.length - 1) + ' rows. ' +
        (parsed.mode === 'table' ? 'Detected: ' + ['cat', 'topic', 'kw'].map(function (k, i) {
          var lab = ['Category', 'Topic', 'Keyword'][i]; return ro[k] >= 0 ? lab + ' = “' + esc(parsed.headers[ro[k]].trim()) + '”' : '';
        }).filter(Boolean).join(', ') + '. Edit the prompt template below to change what is asked.' : '');
    } catch (e) { $('srcInfo').textContent = e.message; }
  }
  $('srcLoad').addEventListener('click', loadSheetTabs);
  $('srcUrl').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadSheetTabs(); });
  $('srcTab').addEventListener('change', loadSheetTab);
  chrome.storage.local.get('lastSrcUrl', function (r) { if (r.lastSrcUrl) $('srcUrl').value = r.lastSrcUrl; });

  var URLS = { chatgpt: ['https://chatgpt.com/*', 'https://chat.openai.com/*'], gemini: ['https://gemini.google.com/*'] };
  async function activeChatTab(platform) {
    var tabs = await chrome.tabs.query({ currentWindow: true, url: platform ? URLS[platform] : URLS.chatgpt.concat(URLS.gemini) });
    return tabs.find(function (t) { return t.active; }) || tabs[0] || null;
  }

  var waiters = [];
  function waitFor(pred, ms) {
    return new Promise(function (res) {
      var w = { pred: pred, res: res };
      w.t = setTimeout(function () { waiters.splice(waiters.indexOf(w), 1); res(null); }, ms);
      waiters.push(w);
    });
  }
  function feedWaiters(msg, sender) {
    waiters.slice().forEach(function (w) {
      if (w.pred(msg, sender)) { clearTimeout(w.t); waiters.splice(waiters.indexOf(w), 1); w.res({ msg: msg, sender: sender }); }
    });
  }

  function logItem(text, cls) {
    var li = document.createElement('li');
    li.className = cls || 'run';
    li.innerHTML = '<span class="st">' + (cls === 'ok' ? '✓' : cls === 'err' ? '✕' : '…') + '</span><span>' + text + '</span>';
    $('batchLog').prepend(li);
    return li;
  }
  function setLog(li, text, cls) {
    li.className = cls; li.innerHTML = '<span class="st">' + (cls === 'ok' ? '✓' : cls === 'err' ? '✕' : '…') + '</span><span>' + text + '</span>';
  }

  $('batchStart').addEventListener('click', async function () {
    parseBatch();
    var items = buildItems();
    if (!items.length) return toast('Add at least one prompt');
    var runs = +$('batchRuns').value, delay = +$('batchDelay').value * 1000;
    var addSearch = $('batchSearch').checked, temp = $('batchTemp').checked;
    var bp = batchPlatform;
    var tab = await activeChatTab(bp);
    if (!tab) tab = await chrome.tabs.create({ url: bp === 'gemini' ? 'https://gemini.google.com/app' : 'https://chatgpt.com/', active: true });
    var batchId = 'b' + Date.now().toString(36);
    var mk = marketOf(), prevLoc = null;
    if (state.batch) return toast('A batch is already running');
    var job = state.batch = { stop: false };
    $('batchStart').disabled = true;
    if (mk.real) {
      toast(mk.free ? 'Finding a free proxy in ' + window.FanoutCountries.name(mk.code) + '… (can take 1–3 minutes)' : 'Switching to ' + mk.name + '…', 60000);
      var uc = await bg({ type: 'useCountry', code: mk.code, free: mk.free });
      var freeSkip = uc.skip || [];
      prevLoc = uc.previous !== undefined ? uc.previous : '';
      if (!uc.ok) { await bg({ type: 'useCountry', restore: prevLoc }); toast('✕ ' + uc.error, 8000); state.batch = null; $('batchStart').disabled = false; return; }
      await chrome.storage.local.set({ batchTz: window.FanoutCountries.tz(mk.code) });
      toast('✓ Searching from ' + window.FanoutCountries.name(mk.code) + (uc.ip ? ' (' + uc.ip + ')' : ''), 4000);
      checkLoc();
    }
    // Free proxies can die mid-batch: switch to another one in the same country.
    async function swapFree() {
      var s = await bg({ type: 'useCountry', code: mk.code, free: true, skip: freeSkip, previous: prevLoc });
      freeSkip = s.skip || freeSkip;
      return s.ok;
    }
    chrome.storage.local.set({ lastBatchId: batchId });
    var total = items.length * runs, done = 0, ok = 0;
    $('batchStart').disabled = true; $('batchStop').disabled = false;
    $('batchProgress').classList.remove('hidden'); $('batchLog').innerHTML = '';

    function progress(txt) { $('batchBar').style.width = Math.round(100 * done / total) + '%'; $('batchText').textContent = txt; }

    outer:
    for (var i = 0; i < items.length; i++) {
      for (var r = 1; r <= runs; r++) {
        if (job.stop) break outer;
        var it = items[i];
        var text = withSuffix(withSuffix(it.prompt, mk.suffix), addSearch && !/search the web/i.test(it.prompt) ? 'Search the web.' : '');
        progress('Running ' + (done + 1) + ' of ' + total + '…');
        var li = logItem(esc(it.prompt.slice(0, 80)) + ' <span class="muted">· run ' + r + '</span>');
        for (var attempt = 1; attempt <= (mk.free ? 3 : 1); attempt++) {
        try {
          if (mk.real) {
            var w = await bg({ type: 'whereAmI' });
            if ((!w.ok || w.country !== mk.code) && mk.free) { setLog(li, esc(it.prompt.slice(0, 80)) + ' <span class="muted">· run ' + r + ' · proxy dropped, switching…</span>', ''); if (await swapFree()) w = await bg({ type: 'whereAmI' }); }
            if (!w.ok || w.country !== mk.code) { job.stop = true; throw new Error('Stopped: ChatGPT no longer sees ' + mk.code + ' (' + (w.country || w.error) + '). Nothing from another country was saved.'); }
          }
          var tags = {}; tags[tab.id] = { tags: Object.assign({}, it.tags, { market: mk.name }), run: r, basePrompt: it.prompt, batchId: batchId };
          await chrome.storage.session.set({ batchTags: tags });
          await chrome.storage.local.set({ batchActiveUntil: Date.now() + 6 * 60 * 1000, batchUnpersonalized: bp === 'chatgpt' && temp });
          var ready = waitFor(function (m, s) { return m.type === 'pageReady' && s && s.tab && s.tab.id === tab.id; }, mk.real ? 120000 : 35000);
          await chrome.tabs.update(tab.id, { url: bp === 'gemini' ? 'https://gemini.google.com/app' : 'https://chatgpt.com/' + (temp ? '?temporary-chat=true' : '') });
          var rd = await ready;
          var pn = bp === 'gemini' ? 'Gemini' : 'ChatGPT';
          if (!rd) throw new Error(pn + ' page did not load (logged out, slow connection or proxy down?)');
          if (!rd.msg.composer) throw new Error(pn + ' message box not found (logged out?)');
          await sleep(1500);
          var got = waitFor(function (m) { return m.type === 'captureSaved' && m.tabId === tab.id && m.capture && m.capture.complete !== false && (m.capture.prompt || '').indexOf(it.prompt.slice(0, 40)) >= 0; }, 240000);
          var sent = await chrome.tabs.sendMessage(tab.id, { cmd: 'runPrompt', text: text });
          if (!sent || !sent.ok) throw new Error((sent && sent.error) || 'Could not send the prompt');
          var res = await got;
          if (!res) throw new Error('No answer within 4 minutes (rate limit?)');
          var c = res.msg.capture;
          ok++;
          setLog(li, esc(it.prompt.slice(0, 80)) + ' <span class="muted">· run ' + r + ' · ' + R.seoQueries(c, state.settings).length + ' fan-outs · ' + c.sources.length + ' sources</span>', (R.seoQueries(c, state.settings).length || c.sources.length) ? 'ok' : 'err');
          break;
        } catch (e) {
          var retry = mk.free && !job.stop && attempt < 3 && !/^Stopped/.test(e.message);
          if (retry) {
            setLog(li, esc(it.prompt.slice(0, 80)) + ' <span class="muted">· run ' + r + ' · ' + esc(e.message) + ' → trying another free proxy…</span>', '');
            if (!(await swapFree())) { job.stop = true; retry = false; e = new Error('Stopped: no other free proxy in ' + mk.code + ' works right now. Nothing from another country was saved.'); }
          }
          if (!retry) { setLog(li, esc(it.prompt.slice(0, 80)) + ' <span class="muted">· run ' + r + ' · ' + esc(e.message) + '</span>', 'err'); break; }
        }
        }
        done++;
        progress(done + ' of ' + total + ' done');
        if (done < total && !job.stop) await sleep(delay);
      }
    }
    await chrome.storage.session.set({ batchTags: {} });
    await chrome.storage.local.set({ batchActiveUntil: 0, batchUnpersonalized: false });
    if (mk.real) { await chrome.storage.local.set({ batchTz: null }); await bg({ type: 'useCountry', restore: prevLoc }); checkLoc(); }
    progress(job.stop ? 'Stopped. ' + ok + ' answers captured.' : 'Finished. ' + ok + ' of ' + total + ' answers captured. See Insights for frequency.');
    state.batch = null;
    $('batchStart').disabled = false; $('batchStop').disabled = true;
  });
  $('batchStop').addEventListener('click', function () { if (state.batch) { state.batch.stop = true; toast('Stopping after the current answer…'); } });

  // ---------- HISTORY ----------
  function filtered() {
    var q = ($('histSearch').value || '').toLowerCase().trim();
    var pf = $('histPlatform').value;
    var base = pf ? state.captures.filter(function (c) { return (c.platform || 'chatgpt') === pf; }) : state.captures;
    if (!q) return base;
    return base.filter(function (c) {
      return (c.prompt || '').toLowerCase().indexOf(q) >= 0 ||
        (c.queries || []).some(function (x) { return x.q.toLowerCase().indexOf(q) >= 0; }) ||
        (c.sources || []).some(function (s) { return s.domain.indexOf(q) >= 0; }) ||
        (function () { var t = R.tagsOf(c); return (t.category + ' ' + t.topic + ' ' + t.keyword).toLowerCase().indexOf(q) >= 0; })();
    });
  }
  function renderHistory() {
    var list = filtered();
    var totalQ = list.reduce(function (n, c) { return n + R.seoQueries(c, state.settings).length; }, 0);
    var unsynced = state.captures.filter(function (c) { return !c.synced; }).length;
    $('histStats').textContent = list.length + ' captures · ' + totalQ + ' fan-out queries' + (hasSheet() ? ' · ' + unsynced + ' not in Sheet yet' : '');
    if (!list.length) { $('histList').innerHTML = '<div class="empty">Nothing here yet.</div>'; return; }
    $('histList').innerHTML = list.slice(0, 150).map(function (c) { return captureCard(c, { clickable: true, collapsed: !state.openIds[c.id] }); }).join('') +
      (list.length > 150 ? '<div class="fine">Showing 150 of ' + list.length + '. Use the filter or export CSV for everything.</div>' : '');
    $('histList').querySelectorAll('.hrow').forEach(function (el) {
      el.addEventListener('click', function (e) {
        if (e.target.closest('a,button,details')) return;
        state.openIds[el.dataset.id] = !state.openIds[el.dataset.id]; renderHistory();
      });
    });
    bindCardActions($('histList'));
  }
  $('histSearch').addEventListener('input', renderHistory);
  $('histPlatform').addEventListener('change', renderHistory);
  $('xlsxHist').addEventListener('click', function () {
    var caps = filtered();
    if (!caps.length) return toast('Nothing to export');
    downloadXlsx('fanout-radar-' + stamp() + '.xlsx', R.workbook(caps, targets(), state.settings));
    toast('Excel downloaded (' + caps.length + ' answers)');
  });
  $('csvFanouts').addEventListener('click', function () {
    var rows = []; filtered().forEach(function (c) { rows = rows.concat(R.fanoutRows(c, targets(), state.settings)); });
    download('fanout-radar-fanouts-' + stamp() + '.csv', R.toCSV(R.FANOUT_HEADERS, rows));
  });
  $('csvSources').addEventListener('click', function () {
    var rows = []; filtered().forEach(function (c) { rows = rows.concat(R.sourceRows(c, targets())); });
    download('fanout-radar-sources-' + stamp() + '.csv', R.toCSV(R.SOURCE_HEADERS, rows));
  });
  $('copyTsv').addEventListener('click', function () {
    var rows = []; filtered().forEach(function (c) { rows = rows.concat(R.fanoutRows(c, targets(), state.settings)); });
    copy(R.toTSV([R.FANOUT_HEADERS].concat(rows)), rows.length + ' rows copied. Paste into any Sheet');
  });
  $('clearAll').addEventListener('click', function () {
    if (!confirm('Delete all ' + state.captures.length + ' captures from this browser? Rows already in your Google Sheet are not touched.')) return;
    chrome.storage.local.set({ captures: [] });
  });
  async function syncIds(ids) {
    if (!hasSheet()) { toast('Connect a Google Sheet in Settings first'); return; }
    toast('Sending to Google Sheet…', 8000);
    var r = await bg({ type: 'sync', ids: ids });
    toast(r.ok ? 'Sent ' + r.fanouts + ' fan-out rows + ' + r.sources + ' source rows' : 'Sheet error: ' + r.error, 4000);
  }
  $('syncUnsynced').addEventListener('click', function () { syncIds(null); });

  // ---------- INSIGHTS ----------
  function renderInsights() {
    var t = targets();
    var caps = state.captures.filter(function (c) { return !c.fromSaved; });
    var groups = R.aggregate(caps, t, state.settings);
    if (!groups.length) { $('insightsTop').innerHTML = ''; $('insightsList').innerHTML = '<div class="empty">Run a few prompts (Batch with 3+ runs works best).</div>'; return; }

    // global domain table
    var dom = {};
    caps.forEach(function (c) { (c.sources || []).forEach(function (s) {
      if (!s.domain) return; var d = dom[s.domain] || (dom[s.domain] = { domain: s.domain, read: 0, cited: 0 }); d.read++; if (s.cited) d.cited++;
    }); });
    var top = Object.keys(dom).map(function (k) { return dom[k]; }).sort(function (a, b) { return (b.cited - a.cited) || (b.read - a.read); }).slice(0, 12);
    var tc = caps.filter(function (c) { return R.targetStats(c, t).cited; }).length;
    var tr = caps.filter(function (c) { return R.targetStats(c, t).retrieved; }).length;
    $('insightsTop').innerHTML = '<div class="card"><div class="prompt">Across ' + caps.length + ' answers</div>' +
      (t.length ? '<div class="badges"><span class="b ' + (tc ? 'ok' : 'bad') + '">Target cited in ' + tc + '</span><span class="b ' + (tr ? 'warn' : 'bad') + '">Target read in ' + tr + '</span></div>' : '') +
      '<table class="dt"><tr><th>Top domains</th><th class="n">Read</th><th class="n">Cited</th></tr>' +
      top.map(function (d) { return '<tr><td' + (R.isTarget(d.domain, t) ? ' class="tgt"' : '') + '>' + esc(d.domain) + '</td><td class="n">' + d.read + '</td><td class="n">' + d.cited + '</td></tr>'; }).join('') + '</table></div>';

    $('insightsList').innerHTML = groups.map(function (g) {
      var qs = g.queryList.map(function (q) {
        var pct = Math.round(100 * q.count / g.runs);
        return '<li><span class="qt ' + esc(q.type) + '">' + esc(q.type) + '</span><div class="qtext">' + esc(q.q) + '<div class="meter"><span style="width:' + pct + '%"></span></div></div><span class="qfreq">' + q.count + '/' + g.runs + '</span></li>';
      }).join('');
      var ds = g.domainList.slice(0, 6).map(function (d) {
        return '<tr><td' + (R.isTarget(d.domain, t) ? ' class="tgt"' : '') + '>' + esc(d.domain) + '</td><td class="n">' + d.runs + '/' + g.runs + '</td><td class="n">' + d.cited + '</td></tr>';
      }).join('');
      return '<div class="card"><div class="prompt">' + esc(g.prompt) + '</div><div class="meta">' + g.runs + ' run' + (g.runs > 1 ? 's' : '') + ' · searched in ' + g.searched + (g.tags.topic ? ' · ' + esc(g.tags.topic) : '') + '</div>' +
        (t.length ? '<div class="badges"><span class="b ' + (g.targetCited ? 'ok' : 'bad') + '">Target cited ' + g.targetCited + '/' + g.runs + '</span></div>' : '') +
        (qs ? '<ul class="qlist">' + qs + '</ul>' : '<div class="fine">No fan-outs captured.</div>') +
        (ds ? '<table class="dt"><tr><th>Domain</th><th class="n">In runs</th><th class="n">Cited</th></tr>' + ds + '</table>' : '') + '</div>';
    }).join('');
  }
  $('xlsxAll').addEventListener('click', function () {
    chrome.storage.local.get('lastBatchId', function (r) {
      var scope = $('xlsxScope').value, caps = state.captures;
      if (scope === 'batch') caps = caps.filter(function (c) { return c.batchId && c.batchId === r.lastBatchId; });
      if (scope === 'today') { var d0 = new Date(); d0.setHours(0, 0, 0, 0); caps = caps.filter(function (c) { return c.savedAt >= d0.getTime(); }); }
      if (!caps.length) return toast(scope === 'batch' ? 'No batch has been run yet' : 'Nothing to export yet');
      downloadXlsx('fanout-radar-report-' + stamp() + '.xlsx', R.workbook(caps, targets(), state.settings));
      toast('Excel report downloaded (' + caps.length + ' answers)');
    });
  });
  $('csvFreq').addEventListener('click', function () {
    var groups = R.aggregate(state.captures.filter(function (c) { return !c.fromSaved; }), targets(), state.settings);
    download('fanout-radar-frequency-' + stamp() + '.csv', R.toCSV(R.FREQ_HEADERS, R.freqRows(groups)));
  });
  $('syncFreq').addEventListener('click', async function () {
    if (!hasSheet()) return toast('Connect a Google Sheet in Settings first');
    toast('Sending…', 8000);
    var r = await bg({ type: 'syncFrequency' });
    toast(r.ok ? 'Frequency tab updated (' + r.rows + ' rows)' : 'Sheet error: ' + r.error, 4000);
  });

  // ---------- SETTINGS ----------
  function hasSheet() { return !!(state.settings.sheetUrl || state.settings.webhookUrl); }
  function fillSettings() {
    var s = state.settings, pf = s.platforms || {};
    $('setSheet').value = s.sheetUrl || '';
    $('setWebhook').value = s.webhookUrl || ''; $('setSecret').value = s.secret || '';
    $('setAutoSync').checked = s.autoSync !== false; $('setTargets').value = s.targetDomains || '';
    $('setWidget').checked = s.showWidget !== false;
    $('setImages').checked = !!s.includeImages;
    $('setAuto').checked = s.autoCapture !== false;
    $('setPfChatgpt').checked = pf.chatgpt !== false; $('setPfGemini').checked = pf.gemini !== false;
    $('setFanTab').value = s.fanoutTab || 'AI Fan-Outs'; $('setSrcTab').value = s.sourcesTab || 'AI Sources'; $('setFreqTab').value = s.freqTab || 'Fan-Out Frequency';
    var st = $('sheetStatus');
    st.textContent = s.sheetUrl ? '● ' + (s.sheetTitle || 'Sheet connected') : (s.webhookUrl ? '● Apps Script' : '○ No sheet');
    st.classList.toggle('on', hasSheet());
  }
  function readSettings() {
    return Object.assign({}, state.settings, {
      sheetUrl: $('setSheet').value.trim(),
      webhookUrl: $('setWebhook').value.trim(), secret: $('setSecret').value.trim(), autoSync: $('setAutoSync').checked,
      targetDomains: $('setTargets').value.trim(), showWidget: $('setWidget').checked, includeImages: $('setImages').checked,
      autoCapture: $('setAuto').checked, platforms: { chatgpt: $('setPfChatgpt').checked, gemini: $('setPfGemini').checked },
      fanoutTab: $('setFanTab').value.trim() || 'AI Fan-Outs', sourcesTab: $('setSrcTab').value.trim() || 'AI Sources', freqTab: $('setFreqTab').value.trim() || 'Fan-Out Frequency',
      setupDone: true
    });
  }
  function writeSettings(s, cb) { chrome.storage.sync.set({ settings: s }, cb); }
  $('saveSettings').addEventListener('click', function () {
    var s = readSettings();
    if (s.sheetUrl && !/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(s.sheetUrl)) { $('saveResult').textContent = 'That is not a Google Sheet link.'; return; }
    if (s.webhookUrl && !/^https:\/\/script\.google(usercontent)?\.com\//.test(s.webhookUrl)) { $('saveResult').textContent = 'The Apps Script URL should start with https://script.google.com/'; return; }
    writeSettings(s, function () { $('saveResult').textContent = 'Saved ✓'; setTimeout(function () { $('saveResult').textContent = ''; }, 2000); });
  });
  $('testHook').addEventListener('click', async function () {
    var s = readSettings();
    if (!s.sheetUrl && !s.webhookUrl) { $('hookResult').textContent = 'Paste a Sheet link first.'; return; }
    $('hookResult').textContent = 'Checking access…';
    var r = await bg({ type: 'connectSheet', settings: s });
    if (!r.ok) { $('hookResult').textContent = '✕ ' + r.error; return; }
    s.sheetTitle = r.title || r.sheet || '';
    writeSettings(s, function () { $('hookResult').textContent = '✓ Connected to “' + (s.sheetTitle || 'your sheet') + '”'; });
  });
  $('copyScript').addEventListener('click', function () {
    fetch(chrome.runtime.getURL('apps-script/Code.gs')).then(function (r) { return r.text(); }).then(function (t) { copy(t, 'Apps Script copied. Paste it into Code.gs'); });
  });
  $('copySa').addEventListener('click', function () { copy($('saEmail').textContent, 'Email copied'); });
  fetch(FR_CONFIG.API_BASE + '/api/info').then(function (r) { return r.json(); }).then(function (j) { $('saEmail').textContent = j.serviceAccountEmail || '(server not configured)'; }).catch(function () { $('saEmail').textContent = '(server unreachable)'; });

  // ---------- SEARCH LOCATION (country proxies, stored only on this computer) ----------
  var C = window.FanoutCountries;
  var px = { list: [], active: '' };
  $('pxCountry').innerHTML = C.LIST.map(function (c) { return '<option value="' + c.code + '">' + c.name + '</option>'; }).join('');
  $('pxCountry').value = 'MY';
  function pxLabel(p) { return C.flag(p.country) + ' ' + C.name(p.country) + (p.note ? ' · ' + p.note : ''); }
  function renderProxies() {
    var opts = '<option value="">📍 My real location (no proxy)</option>' + px.list.map(function (p) { return '<option value="' + p.id + '">' + esc(pxLabel(p)) + '</option>'; }).join('') +
      (px.account ? '<optgroup label="Proxy account">' + C.LIST.map(function (c) { return '<option value="acct:' + c.code + '">' + C.flag(c.code) + ' ' + c.name + '</option>'; }).join('') + '</optgroup>' : '') +
      (px.active.indexOf('free:') === 0 ? '<option value="' + esc(px.active) + '">' + C.flag(px.active.split(':')[1]) + ' ' + C.name(px.active.split(':')[1]) + ' (free proxy, active)</option>' : '') +
      '<optgroup label="Free proxy (auto, any country)">' + C.LIST.map(function (c) { return '<option value="freepick:' + c.code + '">' + C.flag(c.code) + ' ' + c.name + ' · free</option>'; }).join('') + '</optgroup>';
    $('acctState').textContent = px.account ? 'saved' : 'not set';
    $('acctState').className = 'b ' + (px.account ? 'ok' : '');
    if (typeof refreshMethod === 'function') refreshMethod();
    document.querySelectorAll('.locSel').forEach(function (sel) { sel.innerHTML = opts; sel.value = px.active || ''; });
    $('proxyList').innerHTML = px.list.map(function (p) {
      return '<div class="pitem"><span class="grow">' + esc(pxLabel(p)) + ' <span class="muted">' + esc(p.scheme.toUpperCase() + ' ' + p.host + ':' + p.port) + '</span></span><button class="link" data-del="' + p.id + '">Remove</button></div>';
    }).join('');
    $('proxyList').querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        px.list = px.list.filter(function (x) { return x.id !== b.dataset.del; });
        if (px.active === b.dataset.del) px.active = '';
        saveProxies().then(checkLoc);
      };
    });
  }
  function saveProxies() {
    return new Promise(function (res) {
      chrome.storage.local.set({ proxies: px.list, activeProxy: px.active }, function () {
        bg({ type: 'applyProxy' }).then(function (r) { renderProxies(); res(r); });
      });
    });
  }
  var locSeq = 0;
  async function checkLoc() {
    var my = ++locSeq;
    var boxes = [$('locNow'), $('batchLocNow')];
    boxes.forEach(function (b) { b.textContent = 'Checking where ChatGPT sees you…'; b.className = b.id === 'locNow' ? 'locnow' : 'fine'; });
    var r = await bg({ type: 'whereAmI' });
    if (my !== locSeq) return r;   // a newer check started: don't show an old answer
    var want = px.list.find(function (p) { return p.id === px.active; }) || (px.active.indexOf('acct:') === 0 ? { country: px.active.slice(5) } : px.active.indexOf('free:') === 0 ? { country: px.active.split(':')[1] } : null);
    var html, cls;
    if (!r.ok) { html = '✕ ' + esc(r.error); cls = 'warn'; }
    else {
      html = 'ChatGPT &amp; Gemini see you in <b>' + C.flag(r.country) + ' ' + esc(C.name(r.country)) + '</b>';
      if (want && want.country !== r.country) { html += '. ⚠ Expected ' + esc(C.name(want.country)) + ': this proxy is not in that country.'; cls = 'warn'; }
      else if (want) { html += ' (through your proxy) ✓'; cls = 'ok'; }
      else { html += ' (your real location). Results are for this country.'; cls = 'warn'; }
    }
    boxes.forEach(function (b) { b.innerHTML = html; if (b.id === 'locNow') b.className = 'locnow ' + cls; });
    return r;
  }
  document.querySelectorAll('.locSel').forEach(function (sel) {
    sel.addEventListener('change', async function () {
      if (sel.value.indexOf('freepick:') === 0) {
        var code = sel.value.slice(9), prev = px.active;
        document.querySelectorAll('.locSel').forEach(function (s) { s.disabled = true; });
        $('locNow').textContent = 'Finding a free proxy in ' + C.name(code) + '… (can take 1–3 minutes)';
        var r = await bg({ type: 'useCountry', code: code, free: true, previous: prev });
        document.querySelectorAll('.locSel').forEach(function (s) { s.disabled = false; });
        px.active = r.ok ? r.id : prev;
        renderProxies();
        if (!r.ok) toast('✕ ' + r.error, 8000);
        checkLoc();
        return;
      }
      px.active = sel.value; saveProxies().then(checkLoc);
    });
  });
  $('locCheck').addEventListener('click', checkLoc);
  $('pxSave').addEventListener('click', async function () {
    var p = { id: 'p' + Date.now().toString(36), country: $('pxCountry').value, scheme: $('pxScheme').value,
      host: $('pxHost').value.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''), port: +$('pxPort').value,
      user: $('pxUser').value.trim(), pass: $('pxPass').value };
    if (!p.host || !p.port) { $('pxMsg').textContent = 'Host and port are needed.'; return; }
    if (p.scheme === 'socks5' && p.user) { $('pxMsg').textContent = 'Chrome can’t use SOCKS5 with a password. Choose HTTP instead.'; return; }
    var prev = px.active;
    px.list.push(p); px.active = p.id;
    $('pxMsg').textContent = 'Checking…';
    await saveProxies();
    var r = await checkLoc();
    if (!r.ok) {
      px.list.pop(); px.active = prev; await saveProxies(); checkLoc();
      $('pxMsg').textContent = '✕ Could not connect through this proxy. Check host, port, username and password.' + (r.detail ? ' (' + r.detail + ')' : '');
      return;
    }
    $('pxMsg').textContent = r.country === p.country ? '✓ Added. Searches now come from ' + C.name(p.country) + '.' : '⚠ Added, but it shows ' + C.name(r.country) + ', not ' + C.name(p.country) + '.';
    ['pxHost', 'pxPort', 'pxUser', 'pxPass'].forEach(function (id) { $(id).value = ''; });
  });
  $('acTest').innerHTML = C.LIST.map(function (c) { return '<option value="' + c.code + '">' + c.name + '</option>'; }).join('');
  $('acTest').value = 'US';
  function fillAccount() {
    var a = px.account || {};
    $('acHost').value = a.host || ''; $('acPort').value = a.port || ''; $('acUser').value = a.user || ''; $('acPass').value = a.pass || '';
    $('acScheme').value = a.scheme || 'http';
  }
  $('acSave').addEventListener('click', async function () {
    var a = { host: $('acHost').value.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''), port: $('acPort').value.trim(), user: $('acUser').value.trim(), pass: $('acPass').value, scheme: $('acScheme').value };
    if (!a.host || !a.port) { $('acMsg').textContent = 'Host and port are needed.'; return; }
    var code = $('acTest').value;
    $('acMsg').textContent = 'Testing ' + C.name(code) + '…';
    var prevAcc = px.account, prevActive = px.active;
    px.account = a;
    await new Promise(function (res) { chrome.storage.local.set({ proxyAccount: a }, res); });
    var r = await bg({ type: 'useCountry', code: code });
    if (r.ok) {
      px.active = 'acct:' + code;
      $('acMsg').textContent = '✓ Works: ChatGPT sees you in ' + C.name(r.country) + '. Saved.';
    } else {
      $('acMsg').textContent = '✕ ' + r.error + (r.country ? '' : ' Check the details and that {country} is in the right place.');
      if (!r.country) { px.account = prevAcc; await new Promise(function (res) { chrome.storage.local.set({ proxyAccount: prevAcc || null }, res); }); }
      await bg({ type: 'useCountry', restore: prevActive }); px.active = prevActive;
    }
    renderProxies(); checkLoc();
  });
  $('acDel').addEventListener('click', async function () {
    px.account = null;
    if (px.active.indexOf('acct:') === 0) px.active = '';
    await new Promise(function (res) { chrome.storage.local.set({ proxyAccount: null, activeProxy: px.active }, res); });
    await bg({ type: 'applyProxy' });
    fillAccount(); renderProxies(); checkLoc(); $('acMsg').textContent = 'Removed.';
  });
  chrome.storage.local.get(['proxies', 'activeProxy', 'proxyAccount'], function (r) {
    px.list = r.proxies || []; px.active = r.activeProxy || ''; px.account = r.proxyAccount || null;
    fillAccount(); renderProxies(); checkLoc();
  });

  // ---------- live updates ----------
  chrome.runtime.onMessage.addListener(function (msg, sender) {
    feedWaiters(msg, sender);
    if (msg.type === 'liveProgress') {
      activeChatTab().then(function (t) {
        if (t && msg.tabId === t.id) { state.live = msg.capture; renderLive(); }
      });
    }
    if (msg.type === 'pageReady' && sender.tab) {
      activeChatTab().then(function (t) { if (t && t.id === sender.tab.id && !state.batch) { state.live = null; renderLive(); } });
    }
  });

  var rerender;
  chrome.storage.onChanged.addListener(function (ch, area) {
    if (area === 'sync' && ch.settings) { state.settings = ch.settings.newValue || {}; fillSettings(); }
    if (area === 'local' && ch.captures) {
      state.captures = ch.captures.newValue || [];
      clearTimeout(rerender);
      rerender = setTimeout(function () {
        renderLive();
        if ($('tab-history').classList.contains('active')) renderHistory();
        if ($('tab-insights').classList.contains('active')) renderInsights();
      }, 150);
    }
  });

  chrome.storage.sync.get('settings', function (sr) {
    chrome.storage.local.get('captures', function (r) {
      state.settings = (sr && sr.settings) || {}; state.captures = r.captures || [];
      fillSettings(); renderLive(); renderHistory();
    });
  });
})();
