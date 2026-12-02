// Decorul de Crăciun (Aspect aplicație → Decor de Crăciun): setări, perioada și ce primește aplicația în /business.
// Rulează după test-api.mjs (folosește contul de proprietar creat acolo), pe `wrangler dev` local.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;

r = await req('GET', '/admin/holiday-decor', null, at);
ok(r.status === 200 && r.body.enabled === false && r.body.hat && r.body.snow && r.body.message.ro.startsWith('Sărbători fericite'), 'off by default, hat + snow + message ready');
r = await req('GET', '/business'); ok(r.body.decor === null, 'app gets no decor while off');

r = await req('PUT', '/admin/holiday-decor', { enabled: true, startsAt: day(2), endsAt: day(1) }, at); ok(r.status === 400 && r.body.error === 'invalid_dates', 'end before start refused');
r = await req('PUT', '/admin/holiday-decor', { startsAt: 'mâine' }, at); ok(r.status === 400, 'bad date refused');
r = await req('PUT', '/admin/holiday-decor', { enabled: true }); ok(r.status === 401, 'needs login');

// Programat în viitor: încă nu se vede.
r = await req('PUT', '/admin/holiday-decor', { enabled: true, startsAt: day(3), endsAt: day(10) }, at); ok(r.status === 200 && r.body.enabled, 'saved');
r = await req('GET', '/business'); ok(r.body.decor === null, 'not visible before start');

// În perioadă: căciula, ninsoarea și mesajul în limba aplicației.
r = await req('PUT', '/admin/holiday-decor', { startsAt: day(-1), endsAt: day(5) }, at);
r = await req('GET', '/business?lang=ro');
ok(r.body.decor && r.body.decor.hat === true && r.body.decor.snow === true && r.body.decor.message === 'Sărbători fericite de la echipa TAF!', `visible now (${JSON.stringify(r.body.decor)})`);
r = await req('GET', '/business?lang=en'); ok(r.body.decor?.message === 'Happy holidays from the TAF team!', 'english message');

// Doar ninsoarea, fără mesaj.
r = await req('PUT', '/admin/holiday-decor', { hat: false, message: { ro: '' } }, at);
ok(r.status === 200 && r.body.message.ro === '', 'message cleared');
r = await req('GET', '/business'); ok(r.body.decor && r.body.decor.hat === false && r.body.decor.snow === true && r.body.decor.message === null, 'snow only');

// Încheiat: dispare singur.
r = await req('PUT', '/admin/holiday-decor', { startsAt: day(-10), endsAt: day(-1) }, at);
r = await req('GET', '/business'); ok(r.body.decor === null, 'gone after the end day');

// Oprit de mână.
r = await req('PUT', '/admin/holiday-decor', { enabled: false, startsAt: '', endsAt: '', hat: true, message: { ro: 'Sărbători fericite de la echipa TAF!' } }, at);
r = await req('GET', '/business'); ok(r.status === 200 && r.body.decor === null, 'off again');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
