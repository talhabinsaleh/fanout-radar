// POST /api/connect {sheetUrl, tabs?:[{name, headers}], check?:true}
// Checks the service account can open the sheet; unless check:true, also creates the tabs + headers
// (which proves it can edit).
const { sheetIdFrom, sheets, ensureTabs, handler, body, httpError } = require('./_lib');
module.exports = handler(async (req) => {
  if (req.method !== 'POST') throw httpError(405, 'Use POST');
  const b = await body(req);
  const id = sheetIdFrom(b.sheetUrl);
  if (!id) throw httpError(400, 'That is not a Google Sheet link.');
  if (b.check || !Array.isArray(b.tabs) || !b.tabs.length) {
    const meta = await sheets(id, '?fields=properties.title');
    return { ok: true, title: meta.properties.title, checked: 'read' };
  }
  const tabs = b.tabs.filter(t => t && typeof t.name === 'string' && t.name.length < 100).slice(0, 5)
    .map(t => ({ name: t.name, headers: Array.isArray(t.headers) ? t.headers.slice(0, 50).map(String) : [] }));
  const r = await ensureTabs(id, tabs);
  return { ok: true, title: r.title, tabs: Object.keys(r.order), checked: 'edit' };
});
