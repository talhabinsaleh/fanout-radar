/* Fanout Radar: shared row builders (background + side panel). */
(function (root) {
  'use strict';

  var FANOUT_HEADERS = ['Captured At', 'Platform', 'Target Market', 'Prompt', 'Category', 'Topic', 'Keyword', 'Run #',
    'Query #', 'Fan-out Query', 'Query Type', 'Model', 'Searched From', 'Your Domain Cited?', 'Your Domain Read?', 'Chat URL', 'Capture ID'];
  var SOURCE_HEADERS = ['Captured At', 'Platform', 'Target Market', 'Prompt', 'Category', 'Topic', 'Run #', 'Domain', 'URL', 'Title', 'Published',
    'Cited in Answer?', 'Your Domain?', 'Searched From', 'Capture ID'];
  var FREQ_HEADERS = ['Platform', 'Target Market', 'Prompt', 'Category', 'Topic', 'Keyword', 'Runs', 'Fan-out Query', 'Query Type', 'Seen In Runs', 'Frequency %'];
  var DOMAIN_HEADERS = ['Domain', 'Answers It Appeared In', 'Times Read', 'Times Cited', 'Cited %', 'Your Domain?'];

  /** Generic labels for any niche; older captures used pillar/cluster names. */
  function tagsOf(c) {
    var t = c.tags || {};
    return { category: t.category || t.pillar || t.pillarId || '', topic: t.topic || t.cluster || '', keyword: t.keyword || '', market: t.market || '' };
  }
  var COUNTRY_NAMES = null;
  function countryName(code) {
    if (!code) return '';
    try { COUNTRY_NAMES = COUNTRY_NAMES || new Intl.DisplayNames(['en'], { type: 'region' }); return COUNTRY_NAMES.of(String(code).toUpperCase()) || code; }
    catch (e) { return code; }
  }
  /** Where the AI searched from: Gemini reports a place; for ChatGPT we record the internet (IP) country. */
  function searchedFrom(c) {
    if (c.location) return c.location;
    if (c.ipCountry) return countryName(c.ipCountry) + ' (IP)';
    return '';
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function parseTargets(str) {
    return String(str || '').split(/[\s,]+/).map(function (s) {
      return s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    }).filter(Boolean);
  }

  function isTarget(domain, targets) {
    domain = String(domain || '').toLowerCase();
    return targets.some(function (t) { return domain === t || domain.slice(-(t.length + 1)) === '.' + t; });
  }

  function domainOfUrl(u) { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } }

  function targetStats(cap, targets) {
    var cited = false, retrieved = false;
    if (targets.length) {
      (cap.sources || []).forEach(function (s) { if (isTarget(s.domain, targets)) { retrieved = true; if (s.cited) cited = true; } });
      (cap.citations || []).forEach(function (u) { if (isTarget(domainOfUrl(u), targets)) cited = true; });
    }
    return { cited: cited, retrieved: retrieved };
  }

  /** Image searches (ChatGPT illustrating its answer) are excluded unless asked for. */
  function seoQueries(cap, opts) {
    var inc = opts && opts.includeImages;
    return (cap.queries || []).filter(function (q) { return inc || q.type !== 'image'; });
  }

  function platformName(cap) { return cap.platform === 'gemini' ? 'Gemini' : 'ChatGPT'; }

  function chatUrl(cap) {
    if (cap.chatUrl) return cap.chatUrl;
    if (cap.platform === 'gemini') return cap.url || '';
    if (cap.conversationId && !cap.temporary) return 'https://chatgpt.com/c/' + cap.conversationId;
    return cap.url || '';
  }

  function fanoutRows(cap, targets, opts) {
    var t = tagsOf(cap);
    var ts = targetStats(cap, targets || []);
    var base = [fmtTime(cap.savedAt), platformName(cap), t.market, cap.prompt || '', t.category, t.topic, t.keyword, cap.run || ''];
    var tail = [cap.model || '', searchedFrom(cap), targets && targets.length ? (ts.cited ? 'YES' : 'no') : '', targets && targets.length ? (ts.retrieved ? 'YES' : 'no') : '', chatUrl(cap), cap.id];
    var qs = seoQueries(cap, opts);
    if (!qs.length) {
      var note = cap.platform === 'gemini'
        ? (cap.sources && cap.sources.length ? '(Gemini hides its search queries; ' + cap.sources.length + ' sources in the Sources tab)' : '(Gemini answered without searching)')
        : '(no web search: ChatGPT answered without searching)';
      return [base.concat(['', note, '']).concat(tail)];
    }
    return qs.map(function (q, i) {
      return base.concat([i + 1, q.q, q.type]).concat(tail);
    });
  }

  function sourceRows(cap, targets) {
    var t = tagsOf(cap), from = searchedFrom(cap);
    return (cap.sources || []).map(function (s) {
      return [fmtTime(cap.savedAt), platformName(cap), t.market, cap.prompt || '', t.category, t.topic, cap.run || '', s.domain, s.url, s.title,
        s.pubDate || '', s.cited ? 'YES' : 'no', targets && targets.length ? (isTarget(s.domain, targets) ? 'YES' : 'no') : '', from, cap.id];
    });
  }

  function normPrompt(p) { return String(p || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

  /** Group captures by prompt; count how many runs each fan-out appeared in. */
  function aggregate(captures, targets, opts) {
    var groups = {}, order = [];
    captures.forEach(function (c) {
      var k = (c.platform || 'chatgpt') + '|' + ((c.tags && c.tags.market) || '') + '|' + normPrompt(c.basePrompt || c.prompt);
      if (!k) return;
      if (!groups[k]) { groups[k] = { platform: platformName(c), prompt: c.basePrompt || c.prompt, tags: tagsOf(c), runs: 0, queries: {}, domains: {}, targetCited: 0, targetRetrieved: 0, searched: 0 }; order.push(k); }
      var g = groups[k];
      g.runs++;
      var qs = seoQueries(c, opts);
      if (qs.length || (c.sources && c.sources.length)) g.searched++;
      var seen = {};
      qs.forEach(function (q) {
        var qk = q.q.toLowerCase();
        if (seen[qk]) return; seen[qk] = 1;
        if (!g.queries[qk]) g.queries[qk] = { q: q.q, type: q.type, count: 0 };
        g.queries[qk].count++;
      });
      var dseen = {};
      (c.sources || []).forEach(function (s) {
        if (!s.domain) return;
        if (!g.domains[s.domain]) g.domains[s.domain] = { domain: s.domain, retrieved: 0, cited: 0, runs: 0 };
        var d = g.domains[s.domain];
        d.retrieved++; if (s.cited) d.cited++;
        if (!dseen[s.domain]) { dseen[s.domain] = 1; d.runs++; }
      });
      var ts = targetStats(c, targets || []);
      if (ts.cited) g.targetCited++;
      if (ts.retrieved) g.targetRetrieved++;
    });
    return order.map(function (k) {
      var g = groups[k];
      g.queryList = Object.keys(g.queries).map(function (q) { return g.queries[q]; }).sort(function (a, b) { return b.count - a.count; });
      g.domainList = Object.keys(g.domains).map(function (d) { return g.domains[d]; }).sort(function (a, b) { return (b.cited - a.cited) || (b.retrieved - a.retrieved); });
      return g;
    });
  }

  function freqRows(groups) {
    var rows = [];
    groups.forEach(function (g) {
      g.queryList.forEach(function (q) {
        rows.push([g.platform, g.tags.market, g.prompt, g.tags.category, g.tags.topic, g.tags.keyword, g.runs, q.q, q.type, q.count, Math.round(100 * q.count / g.runs)]);
      });
    });
    return rows;
  }

  /** Which websites the AIs read and cite, across all captures. */
  function domainRows(captures, targets) {
    var d = {};
    captures.forEach(function (c) {
      var seen = {};
      (c.sources || []).forEach(function (s) {
        if (!s.domain) return;
        var r = d[s.domain] || (d[s.domain] = { domain: s.domain, answers: 0, read: 0, cited: 0 });
        r.read++; if (s.cited) r.cited++;
        if (!seen[s.domain]) { seen[s.domain] = 1; r.answers++; }
      });
    });
    return Object.keys(d).map(function (k) { return d[k]; })
      .sort(function (a, b) { return (b.cited - a.cited) || (b.answers - a.answers) || (b.read - a.read); })
      .map(function (r) { return [r.domain, r.answers, r.read, r.cited, r.read ? Math.round(100 * r.cited / r.read) : 0, targets && targets.length ? (isTarget(r.domain, targets) ? 'YES' : 'no') : '']; });
  }

  /** All tabs for an Excel/Sheets export. */
  function workbook(captures, targets, opts) {
    var fan = [], src = [];
    captures.forEach(function (c) { fan = fan.concat(fanoutRows(c, targets, opts)); src = src.concat(sourceRows(c, targets)); });
    var live = captures.filter(function (c) { return !c.fromSaved; });
    return [
      { name: 'Fan-Out Frequency', headers: FREQ_HEADERS, rows: freqRows(aggregate(live, targets, opts)), widths: [10, 16, 50, 22, 30, 22, 6, 60, 10, 12, 12] },
      { name: 'Fan-Out Queries', headers: FANOUT_HEADERS, rows: fan },
      { name: 'Sources', headers: SOURCE_HEADERS, rows: src },
      { name: 'Top Domains', headers: DOMAIN_HEADERS, rows: domainRows(captures, targets) }
    ];
  }

  function toCSV(headers, rows) {
    function esc(v) {
      v = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
    }
    return '﻿' + [headers].concat(rows).map(function (r) { return r.map(esc).join(','); }).join('\r\n');
  }

  function toTSV(rows) {
    return rows.map(function (r) { return r.map(function (v) { return String(v === undefined || v === null ? '' : v).replace(/[\t\n\r]+/g, ' '); }).join('\t'); }).join('\n');
  }

  root.FanoutRows = {
    FANOUT_HEADERS: FANOUT_HEADERS, SOURCE_HEADERS: SOURCE_HEADERS, FREQ_HEADERS: FREQ_HEADERS, DOMAIN_HEADERS: DOMAIN_HEADERS,
    domainRows: domainRows, workbook: workbook, tagsOf: tagsOf, searchedFrom: searchedFrom, countryName: countryName,
    fanoutRows: fanoutRows, seoQueries: seoQueries, platformName: platformName, sourceRows: sourceRows, aggregate: aggregate, freqRows: freqRows,
    toCSV: toCSV, toTSV: toTSV, parseTargets: parseTargets, isTarget: isTarget, targetStats: targetStats, fmtTime: fmtTime, chatUrl: chatUrl
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FanoutRows;
})(typeof globalThis !== 'undefined' ? globalThis : this);
