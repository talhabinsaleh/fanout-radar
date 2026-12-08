// POST /api/append {sheetUrl, action:'append'|'replace', tabs:[{name, headers, rows, idColumn?}]}
// Rows are matched to the sheet's existing header order, so older tabs keep working.
// With idColumn, rows whose id is already in the sheet are skipped (safe to re-send).
const { sheetIdFrom, sheets, ensureTabs, colLetter, q, handler, body, httpError } = require('./_lib');

module.exports = handler(async (req) => {
  if (req.method !== 'POST') throw httpError(405, 'Use POST');
  const b = await body(req);
  const id = sheetIdFrom(b.sheetUrl);
  if (!id) throw httpError(400, 'That is not a Google Sheet link.');
  const replace = b.action === 'replace';
  const tabs = (Array.isArray(b.tabs) ? b.tabs : []).slice(0, 5).filter(t => t && t.name && Array.isArray(t.headers));
  if (!tabs.length) throw httpError(400, 'Nothing to write');
  let total = 0;
  tabs.forEach(t => { t.rows = Array.isArray(t.rows) ? t.rows : []; total += t.rows.length; });
  if (total > 6000) throw httpError(413, 'Too many rows in one request (max 6000)');

  const { order } = await ensureTabs(id, tabs.map(t => ({ name: t.name, headers: t.headers })));
  const written = {};
  for (const t of tabs) {
    const live = order[t.name];
    const idx = t.headers.map(h => live.indexOf(String(h)));
    let rows = t.rows.map(r => {
      const out = new Array(live.length).fill('');
      idx.forEach((to, from) => { if (to >= 0) { const v = r[from]; out[to] = v === null || v === undefined ? '' : (typeof v === 'number' ? v : String(v).slice(0, 49000)); } });
      return out;
    });
    if (replace) {
      await sheets(id, '/values/' + encodeURIComponent(q(t.name) + '!A2:' + colLetter(Math.max(live.length, 26) - 1)) + ':clear', { method: 'POST', body: {} });
      if (rows.length) await sheets(id, '/values/' + encodeURIComponent(q(t.name) + '!A2') + '?valueInputOption=RAW', { method: 'PUT', body: { values: rows } });
    } else {
      if (t.idColumn && live.indexOf(t.idColumn) >= 0 && rows.length) {
        const col = colLetter(live.indexOf(t.idColumn));
        const got = await sheets(id, '/values/' + encodeURIComponent(q(t.name) + '!' + col + '2:' + col));
        const have = new Set((got.values || []).map(v => String(v[0])));
        const c = live.indexOf(t.idColumn);
        rows = rows.filter(r => !have.has(String(r[c])));
      }
      if (rows.length) {
        await sheets(id, '/values/' + encodeURIComponent(q(t.name) + '!A1') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { method: 'POST', body: { values: rows } });
      }
    }
    written[t.name] = rows.length;
  }
  return { ok: true, written };
});
