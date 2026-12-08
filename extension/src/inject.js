/*
 * Fanout Radar: page hook (runs in the page's MAIN world at document_start).
 * Tees ChatGPT's conversation event-stream, runs the extractor on it, and
 * posts compact results to the isolated content script. It reads a clone of
 * the response. It changes requests only during a Batch: Temporary Chats are
 * sent Unpersonalized (no memory, plugins or custom instructions), and in a
 * Real-location batch the target country's timezone is sent instead of yours.
 */
(function () {
  'use strict';
  if (window.__fanoutRadarHooked) return;
  window.__fanoutRadarHooked = true;

  var FR = window.FanoutRadar;
  if (!FR) return;
  var TAG = '__fanoutRadar';
  var streamSeq = 0;

  function post(kind, payload) {
    try { window.postMessage({ source: TAG, kind: kind, payload: payload }, location.origin); } catch (e) { /* ignore */ }
  }

  function isConversationStream(url) {
    return /\/backend-api\/(f\/)?conversation(\/[^/?#]+\/stream|\/resume)?(\?|$)/.test(url) && !/\/(prepare|init)(\?|$)/.test(url);
  }

  /** The prompt as sent: temporary chats don't echo it back in the stream. */
  function promptFromRequest(init) {
    try {
      if (!init || typeof init.body !== 'string') return '';
      var b = JSON.parse(init.body);
      var msgs = b.messages || (b.input && b.input.messages) || [];
      for (var i = msgs.length - 1; i >= 0; i--) {
        var m = msgs[i];
        if (m && m.author && m.author.role === 'user' && m.content && Array.isArray(m.content.parts)) {
          return m.content.parts.filter(function (p) { return typeof p === 'string'; }).join('\n');
        }
      }
    } catch (e) { /* ignore */ }
    return '';
  }

  function track(body, url, sentPrompt) {
    var sid = Date.now() + '-' + (++streamSeq);
    var cap = new FR.Capture();
    if (sentPrompt) cap.prompt = sentPrompt;
    var lastSentQ = -1, lastSentS = -1, timer = null, done = false;

    function snapshot(final) {
      var j = cap.toJSON();
      j.streamId = sid;
      j.url = location.href;
      j.final = !!final;
      return j;
    }
    function maybeSend(force) {
      if (done) return;
      if (force || cap.queries.length !== lastSentQ || cap.sources.length !== lastSentS) {
        lastSentQ = cap.queries.length; lastSentS = cap.sources.length;
        post('progress', snapshot(false));
      }
    }
    function finish() {
      if (done) return;
      cap.finish();
      post('final', snapshot(true));
      done = true;
      clearInterval(timer);
    }

    var parser = new FR.SSEParser(function (ev) {
      cap.feed(ev);
      if (cap.complete) finish();
    });
    post('start', { streamId: sid, url: location.href });
    timer = setInterval(function () { maybeSend(false); }, 700);

    var reader = body.getReader();
    var dec = new TextDecoder();
    (function pump() {
      reader.read().then(function (r) {
        if (r.done) { parser.end(); finish(); return; }
        parser.push(dec.decode(r.value, { stream: true }));
        if (!done) pump();
      }).catch(function () { finish(); });
    })();
  }

  // During a Real-location batch the request carries the target country's timezone, like a local user's browser.
  var tzOverride = null, unpersonalized = false;
  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data || e.data.source !== '__fanoutRadarCfg') return;
    if ('tz' in e.data) tzOverride = e.data.tz || null;
    if ('unpersonalized' in e.data) unpersonalized = !!e.data.unpersonalized;
  });
  function isTempChat() { return /[?&]temporary-chat=true/.test(location.search); }
  function tzOffsetMin(tz) {
    try {
      var s = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date())
        .find(function (p) { return p.type === 'timeZoneName'; }).value;
      var m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(s);
      if (!m) return 0;
      var mins = (+m[2]) * 60 + (+(m[3] || 0));
      return m[1] === '+' ? -mins : mins;   // same sign convention as Date.getTimezoneOffset()
    } catch (e) { return null; }
  }
  // ChatGPT's Temporary Chat defaults to "Personalized" (temporary_chat_requests_personalization: true),
  // which mixes the user's memory and custom instructions into the answer. Batches must be unpersonalized.
  function rewrite(init, url) {
    if (!init || typeof init.body !== 'string') return init;
    var wantTz = tzOverride && init.body.indexOf('"timezone"') >= 0;
    var wantUnp = unpersonalized && isTempChat() && isConversationStream(url) && init.body.indexOf('"action"') >= 0;
    if (!wantTz && !wantUnp) return init;
    try {
      var b = JSON.parse(init.body);
      if (wantTz) {
        var off = tzOffsetMin(tzOverride);
        if (off !== null) { b.timezone = tzOverride; b.timezone_offset_min = off; }
      }
      if (wantUnp) { b.temporary_chat_requests_personalization = false; }
      return Object.assign({}, init, { body: JSON.stringify(b) });
    } catch (e) { return init; }
  }

  var origFetch = window.fetch;
  window.fetch = function () {
    var args = arguments;
    try {
      var u0 = args[0], url0 = (u0 && typeof u0 === 'object' && u0.url) ? u0.url : String(u0);
      if ((tzOverride || unpersonalized) && url0.indexOf('/backend-api/') >= 0 && args[1]) { args = Array.prototype.slice.call(args); args[1] = rewrite(args[1], url0); }
    } catch (e) { /* ignore */ }
    var p = origFetch.apply(this, args);
    try {
      var a = args[0];
      var url = (a && typeof a === 'object' && a.url) ? a.url : String(a);
      if (url.indexOf('/backend-api/') >= 0 && isConversationStream(url)) {
        var sentPrompt = promptFromRequest(args[1]);
        p.then(function (res) {
          try {
            var ct = res.headers.get('content-type') || '';
            if (res.body && ct.indexOf('event-stream') >= 0) track(res.clone().body, url, sentPrompt);
          } catch (e) { /* ignore */ }
        }, function () {});
      }
    } catch (e) { /* never break the page */ }
    return p;
  };
  try { Object.defineProperty(window.fetch, 'name', { value: 'fetch' }); } catch (e) {}

  /*
   * ChatGPT can resume a turn over WebSocket. Frames there wrap the same
   * events; feed any JSON or SSE text we find into a per-socket capture.
   */
  var OrigWS = window.WebSocket;
  if (OrigWS) {
    var Wrapped = function (u, protocols) {
      var ws = protocols !== undefined ? new OrigWS(u, protocols) : new OrigWS(u);
      try {
        if (/chatgpt\.com|openai\.com|oaiusercontent/.test(String(u))) {
          var cap = null, sid = null, lastQ = 0, lastS = 0;
          ws.addEventListener('message', function (e) {
            if (typeof e.data !== 'string') return;
            var d = e.data;
            if (d.indexOf('search') < 0 && d.indexOf('message_stream_complete') < 0 && d.indexOf('input_message') < 0) return;
            if (!cap) { cap = new FR.Capture(); sid = 'ws-' + Date.now() + '-' + (++streamSeq); }
            var parser = new FR.SSEParser(function (ev) { cap.feed(ev); });
            try {
              var j = JSON.parse(d);
              cap.feed(j);
              // frames may carry SSE text inside a string field
              (function dig(o, depth) {
                if (!o || depth > 6) return;
                if (typeof o === 'string') { if (o.indexOf('data:') >= 0) { parser.push(o); parser.end(); } return; }
                if (typeof o === 'object') for (var k in o) dig(o[k], depth + 1);
              })(j, 0);
            } catch (err) { if (d.indexOf('data:') >= 0) { parser.push(d); parser.end(); } }
            if (cap.queries.length !== lastQ || cap.sources.length !== lastS || cap.complete) {
              lastQ = cap.queries.length; lastS = cap.sources.length;
              var snap = cap.toJSON(); snap.streamId = sid; snap.url = location.href; snap.final = cap.complete; snap.viaWebSocket = true;
              post(cap.complete ? 'final' : 'progress', snap);
              if (cap.complete) cap = null;
            }
          });
        }
      } catch (e) { /* ignore */ }
      return ws;
    };
    Wrapped.prototype = OrigWS.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { Wrapped[k] = OrigWS[k]; });
    window.WebSocket = Wrapped;
  }

  post('ready', { url: location.href });
})();
