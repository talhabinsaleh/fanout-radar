// GET /api/info -> which email to share sheets with
const { serviceAccount, handler } = require('./_lib');
module.exports = handler(async () => {
  const sa = serviceAccount();
  return { ok: true, app: 'Fanout Radar', version: '2.5.0', configured: !!sa, serviceAccountEmail: sa ? sa.client_email : null };
});
