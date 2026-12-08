/*
 * Fanout Radar: Gemini extractor
 *
 * gemini.google.com streams answers over Google WebChannel: a long-lived XHR
 * ("back channel", .../processSession?...TYPE=xmlhttp) whose text is a series of
 * length-prefixed frames:   <len>\n[[<id>,["<base64 protobuf>"]]]
 * Each protobuf message is decoded without a schema; we look for message
 * *shapes* rather than fixed field numbers:
 *   - read source   {1: favicon url, 2: page url, 3: title}             ("Searched the web" list)
 *   - cited source  {3: {1: url, 2: title, 4: snippet, 7: site}, 4: "spp_…"}  (grounding chunk)
 *   - model name    short string like "3.5 Flash-Lite" next to the turn
 * Verified against live Gemini traffic, Dec 2026. Gemini does NOT send the text
 * of its search queries to the browser (only "Searching the web"), so queries
 * are only captured if a future version starts sending "Searching for …" text.
 */
(function (root) {
  'use strict';
  var FR = root.FanoutRadar || {};

  function b64ToBytes(s) {
    try {
      var bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (e) { return null; }
  }

  var dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: true }) : null;
  function utf8(bytes) { try { return dec.decode(bytes); } catch (e) { return null; } }

  /** Parse one protobuf message into [{f, w, v}] or null if it is not valid protobuf. */
  function parsePB(b) {
    var i = 0, out = [], n = b.length;
    function varint() {
      var r = 0, s = 0, c;
      do {
        if (i >= n) throw 0;
        c = b[i++];
        if (s < 28) r |= (c & 0x7f) << s; else r += (c & 0x7f) * Math.pow(2, s);
        s += 7;
      } while (c & 0x80);
      return r >>> 0 === r ? r : r;
    }
    try {
      while (i < n) {
        var key = varint(), f = Math.floor(key / 8), w = key & 7;
        if (f === 0) return null;
        if (w === 0) out.push({ f: f, w: 0, v: varint() });
        else if (w === 1) { if (i + 8 > n) return null; i += 8; out.push({ f: f, w: 1 }); }
        else if (w === 5) { if (i + 4 > n) return null; i += 4; out.push({ f: f, w: 5 }); }
        else if (w === 2) {
          var len = varint();
          if (i + len > n) return null;
          out.push({ f: f, w: 2, v: b.subarray(i, i + len) });
          i += len;
        } else return null;
      }
    } catch (e) { return null; }
    return out;
  }

  function isText(s) {
    if (!s || s.length < 2) return false;
    var bad = 0;
    for (var i = 0; i < s.length && i < 400; i++) {
      var c = s.charCodeAt(i);
      if (c < 9 || (c > 13 && c < 32) || c === 0xfffd) bad++;
    }
    return bad === 0;
  }

  /** Field map of a message: f -> [{str, msg}] (strings decoded lazily). */
  function fieldsOf(fields) {
    var m = {};
    fields.forEach(function (x) {
      if (x.w !== 2) return;
      (m[x.f] || (m[x.f] = [])).push(x.v);
    });
    return m;
  }
  function str(m, f) { var a = m[f]; if (!a) return ''; var s = utf8(a[0]); return s && isText(s) ? s : ''; }

  var URL_RE = /^https?:\/\/[^\s]+$/;

  function GeminiCapture() {
    var C = FR.Capture ? new FR.Capture() : null;
    this.cap = C;
    this.platform = 'gemini';
    this.location = '';
    this.chatTitle = '';
    this.citedIds = {};
    this._seenMsgs = 0;
  }

  GeminiCapture.prototype._visit = function (bytes, depth) {
    if (depth > 60 || bytes.length < 2) return;
    var fields = parsePB(bytes);
    if (!fields) return;
    var m = fieldsOf(fields);
    var cap = this.cap;

    // read-source shape {1: favicon, 2: url, 3: title}
    var u2 = str(m, 2), t3 = str(m, 3), f1 = str(m, 1);
    if (u2 && URL_RE.test(u2) && t3 && !URL_RE.test(t3) && (/favicon/i.test(f1) || !f1) && !/gstatic\.com|googleusercontent/.test(u2)) {
      cap.addSource({ url: u2, title: t3 });
    }
    // cited-source shape {3: {1:url, 2:title, 4:snippet, 7:site}, 4: "spp_…"}
    var id4 = str(m, 4);
    if (m[3] && id4 && /^spp_/.test(id4)) {
      var inner = parsePB(m[3][0]);
      if (inner) {
        var im = fieldsOf(inner);
        var url = str(im, 1);
        if (url && URL_RE.test(url)) {
          cap.addSource({ url: url, title: str(im, 2), snippet: str(im, 4), attribution: str(im, 7) });
          cap.addCitation(url);
        }
      }
    }
    // strings of interest
    for (var f in m) {
      var arr = m[f];
      for (var k = 0; k < arr.length; k++) {
        var v = arr[k];
        var s = v.length < 600 ? utf8(v) : null;
        if (s !== null && isText(s)) {
          var q = /^(?:Searching for|Searched for|Search(?:ing)? Google for)\s+[“"]?(.+?)[”"]?$/i.exec(s);
          if (q) cap.addQuery(q[1], 'web', 'status line');
          if (/^\d+(\.\d+)? [A-Z][\w-]+( [A-Z][\w-]+)?$/.test(s) && s.length < 30 && !cap.model) cap.model = 'Gemini ' + s;
          if (/^c_[0-9a-f]{8,}$/.test(s) && !cap.conversationId) cap.conversationId = s;
          if (/,\s*[A-Z][a-z]+/.test(s) && s.length < 60 && f === '1' && depth > 4 && !this.location && /Bangladesh|Malaysia|India|Singapore|United|Kingdom|Indonesia|Pakistan|Australia|Canada|Germany|France|Philippines|Thailand|Vietnam|Japan|Korea|China|Nigeria|Kenya|Egypt|Saudi|Emirates|Turkey|Brazil|Mexico/.test(s)) this.location = s;
          // a printable string can still be a nested message; only recurse into long ones
          if (v.length > 40) this._visit(v, depth + 1);
        } else {
          this._visit(v, depth + 1);
        }
      }
    }
  };

  GeminiCapture.prototype.feedFrame = function (b64) {
    var bytes = b64ToBytes(b64);
    if (!bytes) return;
    this._seenMsgs++;
    this.cap.events++;
    this._visit(bytes, 0);
  };

  /** Incremental WebChannel text parser. */
  function WebChannelParser(onPayload) { this.buf = ''; this.onPayload = onPayload; }
  WebChannelParser.prototype.push = function (text) {
    this.buf += text;
    for (;;) {
      var nl = this.buf.indexOf('\n');
      if (nl < 0) return;
      var len = parseInt(this.buf.slice(0, nl), 10);
      if (!(len >= 0)) { // resync: drop junk up to the next newline
        this.buf = this.buf.slice(nl + 1);
        continue;
      }
      if (this.buf.length < nl + 1 + len) return;
      var chunk = this.buf.slice(nl + 1, nl + 1 + len);
      this.buf = this.buf.slice(nl + 1 + len);
      var arr;
      try { arr = JSON.parse(chunk); } catch (e) { continue; }
      if (!Array.isArray(arr)) continue;
      for (var i = 0; i < arr.length; i++) {
        var item = arr[i];
        if (!Array.isArray(item) || !Array.isArray(item[1])) continue;
        for (var j = 0; j < item[1].length; j++) if (typeof item[1][j] === 'string' && item[1][j].length > 8) this.onPayload(item[1][j]);
      }
    }
  };

  /** The prompt sent on the forward channel: req0___data__=<base64 protobuf>. */
  function promptFromForwardBody(body) {
    if (typeof body !== 'string' || body.indexOf('req0___data__=') < 0) return '';
    var best = '';
    body.split('&').forEach(function (kv) {
      var p = kv.split('=');
      if (!/^req\d+___data__$/.test(p[0])) return;
      var bytes = b64ToBytes(decodeURIComponent(p.slice(1).join('=')));
      if (!bytes) return;
      (function walk(b, d) {
        if (d > 12) return;
        var fs = parsePB(b); if (!fs) return;
        fs.forEach(function (x) {
          if (x.w !== 2) return;
          var s = utf8(x.v);
          if (s && isText(s) && !/^[\x00-\x1f]/.test(s) && s.length > best.length && /\s/.test(s) && !/^[\w-]{20,}$/.test(s)) best = s;
          walk(x.v, d + 1);
        });
      })(bytes, 0);
    });
    return best;
  }

  FR.GeminiCapture = GeminiCapture;
  FR.WebChannelParser = WebChannelParser;
  FR.geminiPromptFromForwardBody = promptFromForwardBody;
  root.FanoutRadar = FR;
  if (typeof module !== 'undefined' && module.exports) module.exports = FR;
})(typeof globalThis !== 'undefined' ? globalThis : this);
