/*
 * Fanout Radar: Gemini page hook (MAIN world, document_start on gemini.google.com).
 * Reads (never modifies) Gemini's WebChannel traffic:
 *   forward channel  POST .../processSession?...  body req0___data__=<prompt protobuf>
 *   back channel     GET  .../processSession?...TYPE=xmlhttp  (streamed answer frames)
 * A new prompt on the forward channel starts a new turn; a turn is reported as
 * final after a few quiet seconds (Gemini sends no explicit end marker).
 */
(function () {
  'use strict';
  if (window.__fanoutRadarGemini) return;
  window.__fanoutRadarGemini = true;
  var FR = window.FanoutRadar;
  if (!FR || !FR.GeminiCapture) return;
  var TAG = '__fanoutRadar';
  var IDLE_MS = 6000;
  var seq = 0;
  var turn = null;

  function post(kind, payload) {
    try { window.postMessage({ source: TAG, kind: kind, payload: payload }, location.origin); } catch (e) {}
  }

  function snapshot(t, final) {
    var j = t.g.cap.toJSON();
    j.platform = 'gemini';
    j.queriesHidden = j.queries.length === 0;
    j.location = t.g.location;
    j.streamId = t.id;
    j.url = location.href;
    j.final = !!final;
    j.complete = !!final;
    if (!j.prompt) j.prompt = t.prompt || '';
    if (j.conversationId && /^c_/.test(j.conversationId)) j.chatUrl = 'https://gemini.google.com/app/' + j.conversationId.slice(2);
    return j;
  }

  function finish(t) {
    if (!t || !t.dirty) return;
    t.dirty = false;
    if (!t.g.cap.sources.length && !t.g.cap.queries.length && t.g._seenMsgs < 3) return; // nothing real
    post('final', snapshot(t, true));
  }

  function newTurn(prompt) {
    if (turn) { clearTimeout(turn.idle); finish(turn); }
    turn = { id: 'gm-' + Date.now() + '-' + (++seq), g: new FR.GeminiCapture(), prompt: prompt || '', dirty: false, lastQ: -1, lastS: -1 };
    turn.g.cap.prompt = turn.prompt;
    post('start', { streamId: turn.id, url: location.href, platform: 'gemini' });
    return turn;
  }

  function onPayload(b64) {
    if (!turn) newTurn('');
    var t = turn;
    t.g.feedFrame(b64);
    t.dirty = true;
    if (t.g.cap.queries.length !== t.lastQ || t.g.cap.sources.length !== t.lastS) {
      t.lastQ = t.g.cap.queries.length; t.lastS = t.g.cap.sources.length;
      post('progress', snapshot(t, false));
    }
    clearTimeout(t.idle);
    t.idle = setTimeout(function () { finish(t); }, IDLE_MS);
  }

  var XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    try { this.__frUrl = String(u); } catch (e) {}
    return XO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      var u = this.__frUrl || '';
      if (/processSession|StreamGenerate/.test(u)) {
        if (typeof body === 'string' && body.indexOf('___data__=') >= 0) {
          var p = FR.geminiPromptFromForwardBody(body);
          if (p && p.length > 1) newTurn(p);
        }
        if (/TYPE=xmlhttp/.test(u) || /StreamGenerate/.test(u)) {
          var x = this, parser = new FR.WebChannelParser(onPayload), seen = 0;
          var pump = function () {
            try {
              if (x.readyState < 3) return;
              var t = x.responseText;
              if (!t || t.length <= seen) return;
              var chunk = t.slice(seen); seen = t.length;
              parser.push(chunk);
            } catch (e) {}
          };
          x.addEventListener('readystatechange', pump);
          x.addEventListener('progress', pump);
        }
      }
    } catch (e) { /* never break the page */ }
    return XS.apply(this, arguments);
  };

  post('ready', { url: location.href, platform: 'gemini' });
})();
