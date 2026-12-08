// GET /api/proxies?country=US&max=8
// Finds FREE public proxies in a country that can really reach ChatGPT from that country.
// Candidates come from public free-proxy lists; each one is tested in parallel by opening
// chatgpt.com/cdn-cgi/trace through it (Cloudflare reports the country it sees).
// Only proxies whose country matches are returned, fastest first. Cached ~10 minutes.
// Traffic through these proxies is HTTPS end to end: the proxy only sees which site is visited.
const net = require('net');
const dns = require('dns').promises;
const tls = require('tls');
const { handler, httpError } = require('./_lib');

const cache = new Map();          // country -> { at, list }
const TTL = 10 * 60 * 1000;

function fetchText(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || 6000);
  return fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } })
    .then(r => r.ok ? r.text() : '').catch(() => '').finally(() => clearTimeout(t));
}
// Big all-country lists: downloaded once per server instance, then filtered per country.
let bigCache = { at: 0, data: null };
async function bigLists() {
  if (bigCache.data && Date.now() - bigCache.at < TTL) return bigCache.data;
  const [mono, vak, spys, spysS, fpl] = await Promise.all([
    fetchJson('https://raw.githubusercontent.com/monosans/proxy-list/main/proxies.json', 8000),
    fetchJson('https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/proxylist.json', 8000),
    fetchText('https://spys.me/proxy.txt'), fetchText('https://spys.me/socks.txt'), fetchText('https://free-proxy-list.net/')
  ]);
  bigCache = { at: Date.now(), data: { mono, vak, spys, spysS, fpl } };
  return bigCache.data;
}

function fetchJson(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || 6000);
  return fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'fanout-radar' } })
    .then(r => r.ok ? r.json() : null).catch(() => null).finally(() => clearTimeout(t));
}

async function candidates(cc) {
  const out = [];
  const add = (scheme, host, port) => {
    scheme = String(scheme || '').toLowerCase().replace('https', 'http');
    if (!/^(http|socks4|socks5)$/.test(scheme) || !/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || !(+port > 0)) return;
    out.push({ scheme, host, port: +port });
  };
  const [pf, ps, gn, big] = await Promise.all([
    fetchJson('https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/' + cc + '/data.json'),
    fetchJson('https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=' + cc.toLowerCase() + '&proxy_format=protocolipport&format=json'),
    fetchJson('https://proxylist.geonode.com/api/proxy-list?country=' + cc + '&limit=200&page=1&sort_by=lastChecked&sort_type=desc'),
    bigLists()
  ]);
  // Recently-checked lists first (more likely alive), the big list last.
  ((ps && ps.proxies) || []).filter(p => p.alive !== false).forEach(p => add(p.protocol, p.ip, p.port));
  ((gn && gn.data) || []).forEach(p => (p.protocols || []).forEach(pr => add(pr, p.ip, p.port)));
  (Array.isArray(big.mono) ? big.mono : []).forEach(p => {
    const g = p.geolocation && p.geolocation.country;
    if (g && g.iso_code === cc) add(p.protocol, p.host, p.port);
  });
  (Array.isArray(big.vak) ? big.vak : []).forEach(p => {
    if (p.country_code !== cc) return;
    ['http', 'socks4', 'socks5'].forEach(k => { if (p[k] === '1') add(k, p.ip, p.port); });
  });
  [[big.spys, 'http'], [big.spysS, 'socks5']].forEach(([txt, sch]) => {
    const re = new RegExp('^(\\d+\\.\\d+\\.\\d+\\.\\d+):(\\d+) ' + cc + '-', 'gm');
    let m; while ((m = re.exec(txt || ''))) add(sch, m[1], m[2]);
  });
  { const re = new RegExp('<td>(\\d+\\.\\d+\\.\\d+\\.\\d+)</td><td>(\\d+)</td><td>' + cc + '</td>', 'g');
    let m; while ((m = re.exec(big.fpl || ''))) add('http', m[1], m[2]); }
  (Array.isArray(pf) ? pf : []).forEach(p => add(p.protocol, p.ip, p.port));
  const seen = new Set();
  return out.filter(p => { const k = p.scheme + p.host + p.port; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Open a TCP tunnel to chatgpt.com:443 through the proxy. */
let cgIp = null;
async function tunnel(p, ms) {
  if (p.scheme === 'socks4' && !cgIp) cgIp = (await dns.lookup('chatgpt.com', { family: 4 })).address;
  return new Promise((resolve, reject) => {
    const s = net.connect(p.port, p.host);
    const fail = (e) => { s.destroy(); reject(e instanceof Error ? e : new Error(String(e))); };
    s.setTimeout(ms, () => fail('timeout'));
    s.once('error', fail);
    const host = 'chatgpt.com';
    s.once('connect', () => {
      if (p.scheme === 'http') {
        s.write('CONNECT ' + host + ':443 HTTP/1.1\r\nHost: ' + host + ':443\r\n\r\n');
        let buf = '';
        const on = (d) => {
          buf += d.toString('latin1');
          if (buf.indexOf('\r\n\r\n') < 0) return;
          s.removeListener('data', on);
          /^HTTP\/1\.[01] 200/.test(buf) ? resolve(s) : fail('connect refused');
        };
        s.on('data', on);
      } else if (p.scheme === 'socks5') {
        s.write(Buffer.from([5, 1, 0]));
        let stage = 0;
        const on = (d) => {
          if (stage === 0) {
            if (d[0] !== 5 || d[1] !== 0) return fail('socks5 auth');
            stage = 1;
            const hb = Buffer.from(host);
            s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hb.length]), hb, Buffer.from([1, 187])]));
          } else {
            s.removeListener('data', on);
            d[1] === 0 ? resolve(s) : fail('socks5 connect');
          }
        };
        s.on('data', on);
      } else { // socks4 with an IP, as Chrome does
        s.write(Buffer.concat([Buffer.from([4, 1, 1, 187]), Buffer.from(cgIp.split('.').map(Number)), Buffer.from([0])]));
        s.once('data', (d) => d[1] === 0x5a ? resolve(s) : fail('socks4 connect'));
      }
    });
  });
}

/** Ask Cloudflare (through the proxy) which country it sees. */
async function test(p, ms) {
  const t0 = Date.now();
  const raw = await tunnel(p, ms);
  return new Promise((resolve, reject) => {
    const left = Math.max(1000, ms - (Date.now() - t0));
    const s = tls.connect({ socket: raw, servername: 'chatgpt.com' });
    const timer = setTimeout(() => { s.destroy(); reject(new Error('timeout')); }, left);
    let body = '';
    s.once('secureConnect', () => s.write('GET /cdn-cgi/trace HTTP/1.1\r\nHost: chatgpt.com\r\nConnection: close\r\nUser-Agent: Mozilla/5.0\r\n\r\n'));
    s.on('data', d => { body += d.toString(); });
    s.on('error', e => { clearTimeout(timer); reject(e); });
    s.on('close', () => {
      clearTimeout(timer);
      const loc = /\nloc=([A-Z]{2})/.exec(body);
      loc ? resolve({ loc: loc[1], ms: Date.now() - t0 }) : reject(new Error('no trace'));
    });
  });
}

async function find(cc, want) {
  const list = await candidates(cc);
  const good = [];
  let i = 0;
  const deadline = Date.now() + 22000;
  async function worker() {
    while (i < list.length && good.length < want * 2 && Date.now() < deadline) {
      const p = list[i++];
      try {
        const r = await Promise.race([test(p, 6000), new Promise((_, rej) => setTimeout(() => rej(new Error('hard timeout')), 8000))]);
        if (r.loc === cc) good.push(Object.assign({}, p, { ms: r.ms }));
      } catch (e) { /* dead proxy */ }
    }
  }
  // Never run past the deadline: return whatever works so far.
  await Promise.race([Promise.all(Array.from({ length: 120 }, worker)), new Promise(r => setTimeout(r, 24000))]);
  good.sort((a, b) => a.ms - b.ms);
  return { tested: Math.min(i, list.length), found: list.length, list: good.slice(0, want) };
}

module.exports = handler(async (req) => {
  const u = new URL(req.url, 'http://x');
  const cc = String(u.searchParams.get('country') || '').toUpperCase();
  const max = Math.min(15, Math.max(1, +u.searchParams.get('max') || 8));
  if (!/^[A-Z]{2}$/.test(cc)) throw httpError(400, 'country must be a 2-letter code');
  const c = cache.get(cc);
  if (c && !u.searchParams.get('fresh') && Date.now() - c.at < TTL && c.list.length) return { ok: true, country: cc, cached: true, proxies: c.list.slice(0, max) };
  const r = await find(cc, max);
  cache.set(cc, { at: Date.now(), list: r.list });
  return { ok: true, country: cc, cached: false, candidates: r.found, tested: r.tested, proxies: r.list };
});
