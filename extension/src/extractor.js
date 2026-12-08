/*
 * Fanout Radar: extractor
 * Turns ChatGPT's live conversation stream (SSE, delta-encoded) or a saved
 * conversation JSON into: fan-out queries, retrieved sources, cited URLs.
 *
 * Format notes (verified against live chatgpt.com traffic, Dec 2026):
 *  - web search:   tool "web.run" message  metadata.search_model_queries = {type, queries:[...]}
 *  - maps search:  assistant metadata      map_search_model_queries = [...]
 *  - any *_search_model_queries (shopping, image, news...) handled generically
 *  - echo:         metadata.reasoning_title = "Searching <query>"
 *  - legacy:       metadata.search_queries = [{type:"search", q:"..."}]
 *  - legacy:       assistant -> web.run code/text like {"search_query":[{"q":"..."}]}
 *  - sources:      metadata.search_result_groups[].entries[] {url,title,attribution,pub_date}
 *  - citations:    content_references[] type cite/link/grouped_webpages… with safe_urls / items
 *  - opened pages: {type:"url_moderation", url_moderation_result:{full_url}}
 * Everything is matched by key name anywhere in the event tree, so new
 * nesting does not break it; unknown shapes are simply ignored.
 */
(function (root) {
  'use strict';

  var GENERIC_TITLE = /^(searching|searched)\s+(the\s+web|\d+\s+(web)?sites?|for\s+sources|sources)\b/i;
  var Q_RE = /"q"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  var TRACKING = /^(utm_[a-z]+|ref|ref_src|gclid|fbclid|srsltid)$/i;

  function normQ(q) { return String(q || '').replace(/\s+/g, ' ').trim(); }

  function cleanUrl(u) {
    try {
      var x = new URL(u);
      var keep = [];
      x.searchParams.forEach(function (v, k) { if (!TRACKING.test(k)) keep.push([k, v]); });
      x.search = '';
      keep.forEach(function (kv) { x.searchParams.append(kv[0], kv[1]); });
      x.hash = '';
      return x.toString();
    } catch (e) { return String(u || ''); }
  }

  function urlKey(u) {
    try {
      var x = new URL(cleanUrl(u));
      return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/+$/, '') + x.search).toLowerCase();
    } catch (e) { return String(u || '').toLowerCase(); }
  }

  function domainOf(u) {
    try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; }
  }

  function unescapeJsonStr(s) {
    try { return JSON.parse('"' + s + '"'); } catch (e) { return s; }
  }

  function Capture() {
    this.queries = [];       // {q, type, via, order}
    this._qseen = {};
    this.sources = [];       // {url, title, domain, pubDate, snippet}
    this._sseen = {};
    this.citations = [];     // cleaned urls
    this._cseen = {};
    this.opened = [];        // urls ChatGPT opened / moderated
    this._oseen = {};
    this.prompt = '';
    this.model = '';
    this.conversationId = '';
    this.messageId = '';
    this.complete = false;
    this.events = 0;
    // light delta decoding state
    this._msg = null;        // {recipient, contentType, text}
    this._lastPath = null;
  }

  Capture.prototype.addQuery = function (q, type, via) {
    q = normQ(q);
    if (!q || q.length > 500) return;
    var k = q.toLowerCase();
    if (this._qseen[k]) {
      // upgrade provenance if we now have it from a primary field
      var ex = this._qseen[k];
      if (ex.via === 'title' && via !== 'title') { ex.via = via; ex.type = type; }
      return;
    }
    var rec = { q: q, type: type || 'web', via: via || 'stream', order: this.queries.length + 1 };
    this._qseen[k] = rec;
    this.queries.push(rec);
  };

  Capture.prototype.addSource = function (e) {
    if (!e || !e.url) return;
    var k = urlKey(e.url);
    if (this._sseen[k]) {
      var ex = this._sseen[k];
      if (!ex.title && e.title) ex.title = e.title;
      return;
    }
    var rec = {
      url: cleanUrl(e.url),
      title: e.title || '',
      domain: domainOf(e.url) || (e.attribution || '').replace(/^www\./, ''),
      pubDate: e.pub_date ? new Date(e.pub_date * 1000).toISOString().slice(0, 10) : '',
      snippet: (e.snippet || '').replace(/[​\s]+/g, ' ').trim().slice(0, 300)
    };
    this._sseen[k] = rec;
    this.sources.push(rec);
  };

  Capture.prototype.addCitation = function (u) {
    if (!u || typeof u !== 'string' || !/^https?:/i.test(u)) return;
    if (/images\.openai\.com|oaiusercontent|chatgpt\.com\/backend/i.test(u)) return;
    var k = urlKey(u);
    if (this._cseen[k]) return;
    this._cseen[k] = 1;
    this.citations.push(cleanUrl(u));
  };

  Capture.prototype.addOpened = function (u) {
    if (!u || !/^https?:/i.test(u)) return;
    var k = urlKey(u);
    if (this._oseen[k]) return;
    this._oseen[k] = 1;
    this.opened.push(cleanUrl(u));
  };

  // ---- key handlers -------------------------------------------------------
  Capture.prototype._handleKey = function (key, val) {
    if (!key) return;
    var m;
    if (key === 'search_model_queries' || (m = /^([a-z]+)_search_model_queries$/.exec(key))) {
      var type = m ? m[1] : 'web';
      var list = Array.isArray(val) ? val : (val && Array.isArray(val.queries) ? val.queries : null);
      if (list) for (var i = 0; i < list.length; i++) {
        var item = list[i];
        this.addQuery(typeof item === 'string' ? item : (item && (item.q || item.query)), type, 'stream');
      }
      return;
    }
    if (key === 'search_queries' && Array.isArray(val)) {
      for (var j = 0; j < val.length; j++) {
        var it = val[j];
        this.addQuery(typeof it === 'string' ? it : (it && (it.q || it.query)), 'web', 'stream');
      }
      return;
    }
    if (key === 'image_search_query' && typeof val === 'string') {
      this.addQuery(val, 'image', 'stream');
      return;
    }
    if ((key === 'reasoning_title' || key === 'search_display_string') && typeof val === 'string') {
      var t = val.trim();
      var mm = /^Search(?:ing|ed)\s+(?:for\s+)?(.+)$/i.exec(t);
      if (mm && !GENERIC_TITLE.test(t)) this.addQuery(mm[1].replace(/^["“]|["”]$/g, ''), 'web', 'title');
      return;
    }
    if (key === 'search_result_groups' && Array.isArray(val)) {
      for (var g = 0; g < val.length; g++) {
        var grp = val[g];
        if (grp && Array.isArray(grp.entries)) for (var e = 0; e < grp.entries.length; e++) this.addSource(grp.entries[e]);
      }
      return;
    }
    if (key === 'url_moderation_result' && val && val.full_url) { this.addOpened(val.full_url); return; }
    if (key === 'resolved_model_slug' && typeof val === 'string' && val) { this.model = val; return; }
    if (key === 'conversation_id' && typeof val === 'string' && val) { this.conversationId = val; return; }
  };

  Capture.prototype._handleObject = function (o) {
    // citation-ish reference objects
    var t = o.type;
    if (typeof t === 'string' && /^(cite|link|grouped_webpages|webpage|webpage_extended|sources_footnote|nav_list|product_entity|citation)$/.test(t)) {
      if (Array.isArray(o.safe_urls)) o.safe_urls.forEach(function (s) { this.addCitation(typeof s === 'string' ? s : s && s.url); }, this);
      if (Array.isArray(o.items)) o.items.forEach(function (s) { if (s) this.addCitation(s.url); }, this);
      if (Array.isArray(o.sources)) o.sources.forEach(function (s) { if (s) this.addCitation(s.url); }, this);
      if (typeof o.url === 'string') this.addCitation(o.url);
    }
    // a non-empty "citations" metadata list (older format)
    if (Array.isArray(o.citations)) o.citations.forEach(function (c) {
      var md = c && c.metadata; if (md && md.url) this.addCitation(md.url);
    }, this);
  };

  Capture.prototype._walk = function (node, depth) {
    if (depth > 40 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (var i = 0; i < node.length; i++) this._walk(node[i], depth + 1); return; }
    // delta op: {p:"/message/metadata/reasoning_title", o:"replace", v:"..."}
    if (typeof node.p === 'string' && 'v' in node) {
      var seg = node.p.split('/').filter(Boolean);
      var last = seg[seg.length - 1];
      if (last && !/^\d+$/.test(last)) this._handleKey(last, node.v);
      else if (seg.length >= 2 && /^\d+$/.test(last)) {
        // e.g. /message/metadata/search_model_queries/queries/2 -> single appended string
        var parent = seg[seg.length - 2];
        if (parent === 'queries' && seg.indexOf('search_model_queries') >= 0 && typeof node.v === 'string') this.addQuery(node.v, 'web', 'stream');
      }
    }
    this._handleObject(node);
    for (var k in node) {
      if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
      var v = node[k];
      this._handleKey(k, v);
      if (v && typeof v === 'object') this._walk(v, depth + 1);
    }
  };

  // ---- delta decoding just for tool-call text (legacy search_query JSON) ----
  Capture.prototype._flushMsg = function () {
    var m = this._msg; this._msg = null;
    if (!m || !m.text) return;
    var isSearchCall = /^(web|browser|search)/i.test(m.recipient || '') || /search_query|"q"\s*:/.test(m.text);
    if (!isSearchCall) return;
    var r; Q_RE.lastIndex = 0;
    while ((r = Q_RE.exec(m.text))) this.addQuery(unescapeJsonStr(r[1]), 'web', 'tool_call');
    // plain-text search calls: search("...")
    var s = /search\(\s*"((?:[^"\\]|\\.)*)"/g;
    while ((r = s.exec(m.text))) this.addQuery(unescapeJsonStr(r[1]), 'web', 'tool_call');
  };

  Capture.prototype._applyTextOp = function (op) {
    if (!this._msg || typeof op.p !== 'string') return;
    if (op.p === '/message/recipient' && typeof op.v === 'string') { this._msg.recipient = op.v; return; }
    if (/^\/message\/content\/(text|parts\/0)$/.test(op.p) && typeof op.v === 'string') {
      if (op.o === 'replace' || op.o === 'add') this._msg.text = op.v; else this._msg.text += op.v;
    }
  };

  Capture.prototype.feed = function (ev) {
    if (!ev || typeof ev !== 'object') return;
    this.events++;
    if (ev.type === 'message_stream_complete') this.complete = true;
    if (ev.type === 'input_message' && ev.input_message) {
      var parts = ev.input_message.content && ev.input_message.content.parts;
      if (parts && typeof parts[0] === 'string') this.prompt = parts[0];
    }
    // new message object
    var msg = ev.v && ev.v.message ? ev.v.message : (ev.message && ev.message.author ? ev.message : null);
    if (msg) {
      this._flushMsg();
      var c = msg.content || {};
      this._msg = {
        recipient: msg.recipient || '',
        text: typeof c.text === 'string' ? c.text : (Array.isArray(c.parts) && typeof c.parts[0] === 'string' ? c.parts[0] : '')
      };
      if (msg.id && msg.author && msg.author.role === 'assistant') this.messageId = msg.id;
      this._lastPath = null;
    } else if (Array.isArray(ev.v) && ev.v.length && ev.v[0] && typeof ev.v[0].p === 'string') {
      for (var i = 0; i < ev.v.length; i++) { this._applyTextOp(ev.v[i]); this._lastPath = ev.v[i].p; this._lastOp = ev.v[i].o; }
    } else if (typeof ev.p === 'string') {
      if (ev.o === 'patch' && Array.isArray(ev.v)) {
        for (var j = 0; j < ev.v.length; j++) { this._applyTextOp(ev.v[j]); this._lastPath = ev.v[j].p; this._lastOp = ev.v[j].o; }
      } else { this._applyTextOp(ev); this._lastPath = ev.p; this._lastOp = ev.o; }
    } else if ('v' in ev && typeof ev.v === 'string' && this._lastPath) {
      this._applyTextOp({ p: this._lastPath, o: this._lastOp || 'append', v: ev.v });
    }
    this._walk(ev, 0);
  };

  Capture.prototype.finish = function () { this._flushMsg(); return this; };

  Capture.prototype.toJSON = function () {
    var cited = {};
    this.citations.forEach(function (u) { cited[urlKey(u)] = 1; });
    return {
      prompt: this.prompt,
      model: this.model,
      conversationId: this.conversationId,
      messageId: this.messageId,
      complete: this.complete,
      queries: this.queries.map(function (q) { return { q: q.q, type: q.type, via: q.via, order: q.order }; }),
      sources: this.sources.map(function (s) {
        return { url: s.url, title: s.title, domain: s.domain, pubDate: s.pubDate, snippet: s.snippet, cited: !!cited[urlKey(s.url)] };
      }),
      citations: this.citations.slice(),
      opened: this.opened.slice()
    };
  };

  /** Incremental SSE text parser: push(chunk) -> calls onEvent(json) per data: line. */
  function SSEParser(onEvent) { this.buf = ''; this.onEvent = onEvent; }
  SSEParser.prototype.push = function (chunk) {
    this.buf += chunk;
    var idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      var line = this.buf.slice(0, idx).replace(/\r$/, '');
      this.buf = this.buf.slice(idx + 1);
      if (line.indexOf('data:') !== 0) continue;
      var data = line.slice(5).trim();
      if (!data || data === '[DONE]') { if (data === '[DONE]') this.onEvent({ type: 'message_stream_complete' }); continue; }
      if (data.charAt(0) !== '{' && data.charAt(0) !== '[') continue;
      try { this.onEvent(JSON.parse(data)); } catch (e) { /* partial or non-JSON */ }
    }
  };
  SSEParser.prototype.end = function () { if (this.buf) { this.push('\n'); } };

  /**
   * Saved conversation (GET /backend-api/conversation/{id}) -> one capture per
   * user turn on the current branch. Queries are usually stripped from saved
   * data by ChatGPT, so this mainly recovers sources + citations (+ any
   * legacy query fields still present).
   */
  function fromSavedConversation(conv) {
    var out = [];
    if (!conv || !conv.mapping) return out;
    var chain = [], node = conv.current_node, guard = 0;
    while (node && conv.mapping[node] && guard++ < 5000) { chain.push(conv.mapping[node]); node = conv.mapping[node].parent; }
    chain.reverse();
    var cap = null;
    chain.forEach(function (n) {
      var m = n.message; if (!m) return;
      if (m.author && m.author.role === 'user' && m.content && m.content.content_type === 'text') {
        if (cap) out.push(cap.finish());
        cap = new Capture();
        cap.conversationId = conv.conversation_id || conv.id || '';
        cap.prompt = (m.content.parts || []).filter(function (p) { return typeof p === 'string'; }).join('\n');
        return;
      }
      if (!cap) return;
      cap.feed({ v: { message: m } });
    });
    if (cap) out.push(cap.finish());
    out.forEach(function (c) { c.complete = true; });
    return out;
  }

  root.FanoutRadar = { Capture: Capture, SSEParser: SSEParser, fromSavedConversation: fromSavedConversation, cleanUrl: cleanUrl, urlKey: urlKey, domainOf: domainOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FanoutRadar;
})(typeof globalThis !== 'undefined' ? globalThis : this);
