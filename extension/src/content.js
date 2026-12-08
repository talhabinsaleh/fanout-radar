/*
 * Fanout Radar: content script (isolated world) for ChatGPT and Gemini.
 * - relays captures from the page hook to the background worker
 * - shows a small on-page widget (with a Save button when Auto-capture is off)
 * - types and sends prompts for batch runs
 * - ChatGPT only: scans a saved conversation for sources/citations
 */
(function () {
  'use strict';
  var TAG = '__fanoutRadar';
  var PLATFORM = /gemini\.google\.com$/.test(location.hostname) ? 'gemini' : 'chatgpt';
  var NAMES = { chatgpt: 'ChatGPT', gemini: 'Gemini' };
  var latest = null, latestState = '';   // '', 'saved', 'pending', 'disabled'
  var settings = { showWidget: true, autoCapture: true, platforms: { chatgpt: true, gemini: true } };

  // Records ONLY when switched on in the popup, or while a Batch is running. Normal daily chats are never touched.
  var batchUntil = 0;
  function recording() { return settings.recording === true || Date.now() < batchUntil; }
  function enabled() { return recording() && (!settings.platforms || settings.platforms[PLATFORM] !== false); }
  var unpersonalized = false;
  chrome.storage.local.get(['batchActiveUntil', 'batchTz', 'batchUnpersonalized'], function (r) {
    batchUntil = (r && r.batchActiveUntil) || 0; sendTz(r && r.batchTz);
    unpersonalized = !!(r && r.batchUnpersonalized) && Date.now() < batchUntil; sendCfg({ unpersonalized: unpersonalized });
  });
  function sendCfg(o) { o.source = '__fanoutRadarCfg'; window.postMessage(o, location.origin); }
  function sendTz(tz) { sendCfg({ tz: tz || null }); }
  function send(msg, cb) {
    try { chrome.runtime.sendMessage(msg, function (r) { void chrome.runtime.lastError; if (cb) cb(r); }); } catch (e) { /* extension reloaded */ }
  }

  chrome.storage.sync.get('settings', function (r) {
    if (r && r.settings) settings = Object.assign(settings, r.settings);
    if (latest) render();
  });
  chrome.storage.onChanged.addListener(function (ch, area) {
    if (area === 'local' && ch.batchActiveUntil) batchUntil = ch.batchActiveUntil.newValue || 0;
    if (area === 'local' && ch.batchTz) sendTz(ch.batchTz.newValue);
    if (area === 'local' && ch.batchUnpersonalized) { unpersonalized = !!ch.batchUnpersonalized.newValue; sendCfg({ unpersonalized: unpersonalized }); }
    if (area === 'sync' && ch.settings && ch.settings.newValue) {
      settings = Object.assign(settings, ch.settings.newValue);
      if ((!settings.showWidget || !enabled()) && host) { host.remove(); host = null; shadow = null; }
      else if (latest) render();
    }
  });

  // ---- page hook -> background --------------------------------------------
  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data || e.data.source !== TAG) return;
    if (!enabled()) return;
    var kind = e.data.kind, p = e.data.payload;
    if (kind === 'start') {
      checkIp();
      latest = { streamId: p.streamId, queries: [], sources: [], citations: [], prompt: '', platform: PLATFORM };
      latestState = ''; render();
      return;
    }
    if (kind !== 'progress' && kind !== 'final') return;
    p.platform = PLATFORM;
    if (ipCountry && !p.ipCountry) p.ipCountry = ipCountry;
    if (!p.prompt) p.prompt = lastTyped || lastUserMessage();
    latest = p;
    if (kind === 'progress') { render(); send({ type: 'progress', capture: p }); return; }
    send({ type: 'capture', capture: p, temporary: isTemporary() }, function (r) {
      latestState = r && r.saved ? 'saved' : (r && r.pending ? 'pending' : latestState);
      render();
    });
    render();
  });

  // Country of the internet address ChatGPT sees (Cloudflare trace on chatgpt.com). Checked per answer, so a VPN/proxy change is picked up.
  var ipCountry = '';
  function checkIp() {
    if (PLATFORM !== 'chatgpt') return;
    fetch('/cdn-cgi/trace', { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (t) {
      var m = /^loc=([A-Z]{2})$/m.exec(t); if (m) ipCountry = m[1];
    }).catch(function () {});
  }
  checkIp();

  function isTemporary() { return PLATFORM === 'chatgpt' && /[?&]temporary-chat=true/.test(location.search); }

  var lastTyped = '';
  function lastUserMessage() {
    var els = document.querySelectorAll(PLATFORM === 'gemini' ? 'user-query .query-text, user-query' : '[data-message-author-role="user"]');
    var el = els[els.length - 1];
    return el ? (el.innerText || '').replace(/^You said\s*/i, '').trim() : '';
  }

  // ---- composer automation for batch runs ---------------------------------
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  var SEL = {
    chatgpt: {
      composer: 'form .ProseMirror[contenteditable="true"], #prompt-textarea[contenteditable="true"], form textarea[name="prompt-textarea"]',
      send: '#composer-submit-button:not([disabled]), button[data-testid="send-button"]:not([disabled]), form button[aria-label="Send prompt"]:not([disabled]), form button[aria-label="Send"]:not([disabled])',
      busy: 'button[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label="Stop generating"]'
    },
    gemini: {
      composer: 'rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"]',
      send: 'button[aria-label="Send message"]:not([disabled]):not([aria-disabled="true"]), button.send-button:not([disabled])',
      busy: 'button[aria-label="Stop response"], button[aria-label*="Stop"]'
    }
  }[PLATFORM];

  function findComposer() {
    var c = document.querySelectorAll(SEL.composer);
    for (var i = 0; i < c.length; i++) if (c[i].getClientRects().length) return c[i];
    return c[0] || null;
  }
  async function waitFor(fn, ms, step) {
    var t0 = Date.now();
    while (Date.now() - t0 < ms) { var v = fn(); if (v) return v; await sleep(step || 250); }
    return null;
  }

  // Temporary Chat has a Personalized / Unpersonalized switch at the top. Pick Unpersonalized so the
  // page matches what is sent (the page hook also forces it in the request).
  function press(el) {
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) {
      el.dispatchEvent(new (t.indexOf('pointer') === 0 ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true, button: 0 }));
    });
  }
  async function chooseUnpersonalized() {
    if (PLATFORM !== 'chatgpt' || !unpersonalized || !/[?&]temporary-chat=true/.test(location.search)) return;
    try {
      var btn = await waitFor(function () {
        return Array.prototype.find.call(document.querySelectorAll('header button[aria-haspopup="menu"], main button[aria-haspopup="menu"]'), function (b) {
          return /^Personali[sz]ation$/i.test((b.getAttribute('aria-label') || b.innerText || '').trim());
        });
      }, 5000);
      if (!btn) return;
      press(btn);
      var item = await waitFor(function () {
        return Array.prototype.find.call(document.querySelectorAll('[role="menu"] [role="menuitemradio"]'), function (i) { return /^Unpersonali[sz]ed/i.test((i.innerText || '').trim()); });
      }, 3000);
      if (!item) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return; }
      if (item.getAttribute('aria-checked') !== 'true') press(item);
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(400);
    } catch (e) { /* the request is still forced unpersonalized */ }
  }

  async function runPrompt(text) {
    var el = await waitFor(findComposer, 20000);
    if (!el) return { ok: false, error: NAMES[PLATFORM] + ' message box not found (are you logged in?)' };
    await chooseUnpersonalized();
    el = findComposer() || el;
    lastTyped = text;
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, text);
      if ((el.innerText || '').trim().length < Math.min(10, text.length)) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
    }
    var btn = await waitFor(function () { return document.querySelector(SEL.send); }, 10000);
    if (btn) { btn.click(); return { ok: true }; }
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    return { ok: true, via: 'enter' };
  }

  async function scanSaved() {
    if (PLATFORM !== 'chatgpt') return { ok: false, error: 'Scanning saved chats works on ChatGPT only.' };
    var m = /\/c\/([0-9a-f-]{20,})/i.exec(location.pathname);
    if (!m) return { ok: false, error: 'Open a saved chat (URL with /c/...) first.' };
    try {
      var s = await fetch('/api/auth/session', { credentials: 'include' }).then(function (r) { return r.json(); });
      if (!s || !s.accessToken) return { ok: false, error: 'Not logged in to ChatGPT.' };
      var conv = await fetch('/backend-api/conversation/' + m[1], { headers: { Authorization: 'Bearer ' + s.accessToken }, credentials: 'include' }).then(function (r) { return r.json(); });
      var caps = window.FanoutRadar.fromSavedConversation(conv).map(function (c) {
        var j = c.toJSON(); j.url = location.href; j.fromSaved = true; j.title = conv.title || ''; j.platform = 'chatgpt'; return j;
      });
      return { ok: true, captures: caps };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
    if (!msg || !msg.cmd) return;
    if (msg.cmd === 'runPrompt') { runPrompt(msg.text).then(reply); return true; }
    if (msg.cmd === 'scanSaved') { scanSaved().then(reply); return true; }
    if (msg.cmd === 'status') {
      reply({ ok: true, platform: PLATFORM, url: location.href, composer: !!findComposer(), busy: !!document.querySelector(SEL.busy), latest: latest, state: latestState });
      return;
    }
    if (msg.cmd === 'markSaved') { latestState = 'saved'; render(); reply({ ok: true }); return; }
  });

  function announceReady() {
    waitFor(findComposer, 90000, 400).then(function (el) { send({ type: 'pageReady', url: location.href, composer: !!el, platform: PLATFORM }); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announceReady); else announceReady();

  // ---- on-page widget (shadow DOM, does not touch the site's styles) ----------
  var host = null, shadow = null, open = false;
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function mount() {
    if (host || !document.body || !settings.showWidget || !enabled()) return;
    host = document.createElement('div');
    host.id = 'fanout-radar-widget';
    host.style.cssText = 'position:fixed;right:18px;bottom:' + (PLATFORM === 'gemini' ? 120 : 96) + 'px;z-index:2147483646;';
    shadow = host.attachShadow({ mode: 'open' });
    document.body.appendChild(host);
  }

  function render() {
    var c = latest;
    if (!c || !settings.showWidget || !enabled()) return;
    mount();
    if (!shadow) return;
    var all = c.queries || [];
    var web = all.filter(function (q) { return q.type !== 'image'; });
    var n = web.length;
    var live = !c.final;
    var sorted = web.concat(all.filter(function (q) { return q.type === 'image'; }));
    var items = sorted.map(function (q) {
      return '<li' + (q.type === 'image' ? ' style="opacity:.55"' : '') + '><span class="t t-' + esc(q.type) + '">' + esc(q.type) + '</span><span class="q">' + esc(q.q) + '</span></li>';
    }).join('');
    var srcs = c.sources || [];
    var cited = srcs.filter(function (s) { return s.cited; }).length;
    var hidden = PLATFORM === 'gemini' && !n;
    var pillText = hidden ? srcs.length + ' sources' : n + ' quer' + (n === 1 ? 'y' : 'ies');
    var state = latestState === 'saved' ? 'Saved ✓' : (latestState === 'pending' ? 'Not saved' : (live ? 'capturing…' : ''));
    var srcList = hidden && srcs.length ? '<ul>' + srcs.slice(0, 12).map(function (s) {
      return '<li><span class="t ' + (s.cited ? 't-cited' : '') + '">' + (s.cited ? 'cited' : 'read') + '</span><span class="q">' + esc(s.title || s.url) + '<br><small>' + esc(s.domain) + '</small></span></li>';
    }).join('') + '</ul>' : '';
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial}*{box-sizing:border-box;font-family:ui-sans-serif,-apple-system,"Segoe UI",Roboto,sans-serif}' +
      '.pill{display:flex;align-items:center;gap:8px;background:#111827;color:#fff;border-radius:999px;padding:8px 14px 8px 10px;font-size:12.5px;font-weight:600;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.25);border:0}' +
      '.pill small{font-weight:500;color:#c7d2fe}' +
      '.dot{width:9px;height:9px;border-radius:50%;background:' + (live ? '#f59e0b' : (latestState === 'pending' ? '#f97316' : '#10b981')) + ';' + (live ? 'animation:p 1s infinite' : '') + '}' +
      '@keyframes p{50%{opacity:.3}}' +
      '.card{position:absolute;right:0;bottom:46px;width:390px;max-height:62vh;overflow:auto;background:#fff;color:#111827;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);padding:14px;border:1px solid #e5e7eb;display:' + (open ? 'block' : 'none') + '}' +
      'h4{margin:0 0 2px;font-size:13px}.sub{font-size:11.5px;color:#6b7280;margin-bottom:10px}' +
      'ul{list-style:none;margin:0;padding:0}li{display:flex;gap:8px;align-items:flex-start;padding:7px 0;border-top:1px solid #f3f4f6;font-size:12.5px;line-height:1.4}' +
      'small{color:#6b7280}' +
      '.t{flex:none;font-size:10px;font-weight:700;text-transform:uppercase;border-radius:5px;padding:2px 6px;background:#eef2ff;color:#4338ca;margin-top:1px}' +
      '.t-map{background:#ecfdf5;color:#047857}.t-image{background:#fdf2f8;color:#be185d}.t-cited{background:#fef3c7;color:#92400e}' +
      '.row{display:flex;gap:8px;margin-top:10px}button.b{flex:1;border:1px solid #e5e7eb;background:#f9fafb;border-radius:8px;padding:7px;font-size:12px;cursor:pointer;font-weight:600;color:#111827}button.b:hover{background:#f3f4f6}' +
      'button.b.pri{background:#4f46e5;border-color:#4f46e5;color:#fff}' +
      '.note{font-size:12px;color:#92400e;background:#fffbeb;border-radius:8px;padding:8px 10px;margin:6px 0}' +
      '.empty{font-size:12.5px;color:#6b7280;padding:8px 0}' +
      '</style>' +
      '<div class="card"><h4>' + NAMES[PLATFORM] + (hidden ? ' sources' : ' fan-out queries') + (live ? ' (capturing…)' : '') + '</h4>' +
      '<div class="sub">' + (hidden ? '' : n + ' search queries · ') + srcs.length + ' sources read · ' + cited + ' cited' + (c.model ? ' · ' + esc(c.model) : '') + (c.location ? ' · searched from ' + esc(c.location) : '') + '</div>' +
      (hidden ? '<div class="note">Gemini does not send its search queries to the browser, so only the sources it used can be captured.</div>' + srcList :
        (all.length ? '<ul>' + items + '</ul>' : '<div class="empty">' + (live ? 'Waiting for ' + NAMES[PLATFORM] + ' to search…' : 'No web search in this answer.') + '</div>')) +
      '<div class="row">' + (latestState === 'pending' ? '<button class="b pri" id="save">Save to Fanout Radar</button>' : '') +
      (n ? '<button class="b" id="copy">Copy queries</button>' : '') + '</div>' +
      '<div class="sub" style="margin:10px 0 0">' + (latestState === 'pending' ? 'Auto-capture is off: click Save to keep this answer.' : 'Saved answers go to your Google Sheet. Open the extension for more.') + '</div></div>' +
      '<button class="pill" id="pill"><span class="dot"></span>Fanout Radar · ' + pillText + (state ? ' <small>' + state + '</small>' : '') + '</button>';
    shadow.getElementById('pill').onclick = function () { open = !open; render(); };
    var cp = shadow.getElementById('copy');
    if (cp) cp.onclick = function () {
      navigator.clipboard.writeText(web.map(function (q) { return q.q; }).join('\n')).then(function () { cp.textContent = 'Copied ✓'; });
    };
    var sv = shadow.getElementById('save');
    if (sv) sv.onclick = function () {
      sv.textContent = 'Saving…';
      send({ type: 'captureNow' }, function (r) { latestState = r && r.ok && r.count ? 'saved' : latestState; render(); });
    };
  }
})();
