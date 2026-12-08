/**
 * Fanout Radar → Google Sheets receiver
 *
 * Setup (2 minutes):
 *  1. Open your Google Sheet → Extensions → Apps Script.
 *  2. Replace everything in Code.gs with this file and click Save.
 *  3. Set SECRET below to any password-like text (copy the same text into the extension's Settings).
 *  4. Deploy → New deployment → type "Web app".
 *       Execute as: Me      Who has access: Anyone
 *     Click Deploy, allow access, and copy the Web app URL (ends in /exec).
 *  5. Paste that URL into the extension's Settings and click "Test connection".
 *
 * The script only ever creates/writes its own tabs (AI Fan-Outs, AI Sources,
 * Fan-Out Frequency by default). It never edits your other tabs.
 */
var SECRET = 'change-me';

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    var data = JSON.parse(e.postData.contents);
    if (SECRET && data.secret !== SECRET) return json_({ ok: false, error: 'Wrong secret key. Use the same key in the extension and in Code.gs.' });
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (data.action === 'ping') return json_({ ok: true, sheet: ss.getName() });

    var written = {};
    (data.tabs || []).forEach(function (t) {
      var sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name);
      ensureHeaders_(sh, t.headers);
      if (data.action === 'replace') {
        if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
      } else if (t.idColumn) {
        // drop rows for captures already in the sheet (re-sync safe)
        var col = t.headers.indexOf(t.idColumn);
        var existing = {};
        if (col >= 0 && sh.getLastRow() > 1) {
          sh.getRange(2, col + 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { existing[r[0]] = 1; });
        }
        t.rows = t.rows.filter(function (r) { return !existing[r[col]]; });
      }
      if (t.rows && t.rows.length) {
        sh.getRange(sh.getLastRow() + 1, 1, t.rows.length, t.headers.length).setValues(t.rows.map(function (r) {
          var out = r.slice(0, t.headers.length);
          while (out.length < t.headers.length) out.push('');
          return out;
        }));
      }
      written[t.name] = t.rows ? t.rows.length : 0;
    });
    return json_({ ok: true, written: written });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function doGet() { return json_({ ok: true, app: 'Fanout Radar receiver' }); }

function ensureHeaders_(sh, headers) {
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#1e1b4b').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
