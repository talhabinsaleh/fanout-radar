// Fanout Radar web API: shared helpers (Google service account + Sheets REST, no dependencies).
const crypto = require('crypto');

let cachedToken = null;

function serviceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT || '';
  if (!raw) return null;
  try {
    const txt = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(txt);
    if (!sa.client_email || !sa.private_key) return null;
    return sa;
  } catch (e) { return null; }
}

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }

async function accessToken() {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.token;
  const sa = serviceAccount();
  if (!sa) throw httpError(503, 'The Fanout Radar server is not connected to Google yet (missing service account).');
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600
  }));
  const sig = crypto.createSign('RSA-SHA256').update(header + '.' + claim).sign(sa.private_key);
  const jwt = header + '.' + claim + '.' + b64url(sig);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + jwt
  });
  const j = await r.json();
  if (!j.access_token) throw httpError(502, 'Google sign-in for the server failed: ' + (j.error_description || j.error || r.status));
  cachedToken = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cachedToken.token;
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

function sheetIdFrom(url) {
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(String(url || '')) || /^([a-zA-Z0-9_-]{30,})$/.exec(String(url || '').trim());
  return m ? m[1] : null;
}

async function sheets(id, path, opts = {}) {
  const token = await accessToken();
  const r = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + id + path, {
    method: opts.method || 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  const text = await r.text();
  let j = {};
  try { j = text ? JSON.parse(text) : {}; } catch (e) { j = { raw: text }; }
  if (!r.ok) {
    const email = (serviceAccount() || {}).client_email;
    if (r.status === 403) throw httpError(403, 'Fanout Radar can’t edit this sheet yet. In the sheet click Share and add ' + email + ' as Editor.');
    if (r.status === 404) throw httpError(404, 'Sheet not found. Check the link (it should look like docs.google.com/spreadsheets/d/…).');
    throw httpError(r.status, 'Google Sheets error: ' + ((j.error && j.error.message) || r.status));
  }
  return j;
}

function colLetter(n) { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function q(name) { return "'" + String(name).replace(/'/g, "''") + "'"; }

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Fanout-Radar');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 4.5e6) throw httpError(413, 'Too much data in one request'); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

function handler(fn) {
  return async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    try { send(res, 200, await fn(req)); }
    catch (e) { send(res, e.status && e.status < 600 ? e.status : 500, { ok: false, error: e.message || String(e) }); }
  };
}

/** Make sure each tab exists and has its header row; returns the live header order per tab. */
async function ensureTabs(id, tabs) {
  const meta = await sheets(id, '?fields=properties.title,sheets.properties(sheetId,title)');
  const existing = {};
  (meta.sheets || []).forEach(s => { existing[s.properties.title] = s.properties.sheetId; });
  const add = tabs.filter(t => existing[t.name] === undefined);
  if (add.length) {
    const r = await sheets(id, ':batchUpdate', { method: 'POST', body: { requests: add.map(t => ({ addSheet: { properties: { title: t.name, gridProperties: { frozenRowCount: 1 } } } })) } });
    (r.replies || []).forEach((rep, i) => { existing[add[i].name] = rep.addSheet.properties.sheetId; });
  }
  const ranges = tabs.map(t => 'ranges=' + encodeURIComponent(q(t.name) + '!1:1')).join('&');
  const got = await sheets(id, '/values:batchGet?' + ranges);
  const headerRows = (got.valueRanges || []).map(v => (v.values && v.values[0]) || []);
  const order = {}, writes = [], formats = [];
  tabs.forEach((t, i) => {
    let cur = headerRows[i].map(String);
    const missing = (t.headers || []).filter(h => cur.indexOf(h) < 0);
    if (missing.length) {
      const startCol = cur.length;
      cur = cur.concat(missing);
      writes.push({ range: q(t.name) + '!' + colLetter(startCol) + '1', values: [missing] });
      formats.push({ repeatCell: { range: { sheetId: existing[t.name], startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }, backgroundColor: { red: 0.118, green: 0.106, blue: 0.294 } } }, fields: 'userEnteredFormat(textFormat,backgroundColor)' } });
    }
    order[t.name] = cur;
  });
  if (writes.length) await sheets(id, '/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data: writes } });
  if (formats.length) await sheets(id, ':batchUpdate', { method: 'POST', body: { requests: formats } }).catch(() => {});
  return { title: meta.properties && meta.properties.title, order, sheetIds: existing };
}

module.exports = { serviceAccount, sheetIdFrom, sheets, ensureTabs, colLetter, q, handler, body, httpError };
