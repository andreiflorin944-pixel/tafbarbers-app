// Suprapunerea: din panou, cu „force” (Mută oricum / Altă oră), echipa poate pune o programare peste alta.
// Clienții (aplicație, site) nu pot niciodată. Rulează după test-api.mjs, pe `wrangler dev` local.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;
const ip = { 'CF-Connecting-IP': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
const register = async (name) => {
  const phone = '0737' + rnd();
  const email = `over${rnd()}@test.ro`;
  let x = await req('POST', '/auth/otp', { phone, email, channel: 'email' }, null, ip);
  x = await req('POST', '/auth/verify', { phone, code: x.body?.devCode, name, email, acceptTerms: true }, null, ip);
  return x.body.token;
};
const tok = await register('Client Suprapus');
const tok2 = await register('Alt Client');
ok(!!tok && !!tok2, 'clients registered');

const SVC = 'svc-classic';
r = await req('GET', '/barbers');
const barberId = r.body[0].id;
let slots = [];
for (let i = 3; i < 14 && slots.length < 6; i++) {
  const d = new Date(Date.now() + i * 86_400_000).toISOString().slice(0, 10);
  r = await req('GET', `/availability?serviceId=${SVC}&barberId=${barberId}&day=${d}`);
  if (r.status === 200 && r.body.length > 6) slots = r.body;
}
ok(slots.length > 6, 'found a day with free slots');
const A = slots[2].start;

r = await req('POST', '/bookings', { serviceId: SVC, barberId, start: A }, tok);
ok(r.status === 201, `client books A (${r.status})`);
const a = r.body;
const mid = new Date(Date.parse(a.start) + 10 * 60_000).toISOString();

// Clientul nu poate pune peste.
r = await req('POST', '/bookings', { serviceId: SVC, barberId, start: A }, tok2);
ok(r.status === 409 && r.body?.error === 'slot_unavailable', 'other client cannot take A');
r = await req('POST', '/bookings', { serviceId: SVC, barberId, start: mid }, tok2);
ok(r.status === 409, 'other client cannot overlap A (off-grid start)');

// Panoul, fără „force”: refuzat; cu „force”: se poate.
r = await req('POST', '/admin/bookings', { phone: '0722' + rnd(), name: 'Peste', serviceId: SVC, barberId, start: A, notify: false }, at);
ok(r.status === 409, `panel without force cannot overlap (${r.status})`);
r = await req('POST', '/admin/bookings', { phone: '0722' + rnd(), name: 'Peste', serviceId: SVC, barberId, start: mid, force: true, notify: false }, at);
ok(r.status === 201, `panel with force creates overlapping booking (${r.status})`);
const over = r.body;

// Mutare (tragere în calendar): fără force refuzată, cu force acceptată.
const far = slots[slots.length - 1].start;
r = await req('POST', '/bookings', { serviceId: SVC, barberId, start: far }, tok2);
ok(r.status === 201, 'second client books later slot');
const b2 = r.body;
r = await req('PATCH', `/admin/bookings/${b2.id}`, { start: A, notify: false }, at);
ok(r.status === 409 && r.body?.error === 'slot_unavailable', 'move onto A without force refused');
r = await req('PATCH', `/admin/bookings/${b2.id}`, { start: A, force: true, notify: false }, at);
ok(r.status === 200 && r.body.start === a.start, `move onto A with force allowed (${r.status})`);

// Clientul tot nu vede A liberă și nu o poate lua.
r = await req('GET', `/availability?serviceId=${SVC}&barberId=${barberId}&day=${A.slice(0, 10)}`);
ok(r.status === 200 && !r.body.some((s) => s.start === A), 'A not offered to clients');
const tok3 = await register('Al Treilea');
r = await req('POST', '/bookings', { serviceId: SVC, barberId, start: A }, tok3);
ok(r.status === 409, 'third client still cannot book A');

for (const id of [a.id, over.id, b2.id]) await req('PATCH', `/admin/bookings/${id}`, { status: 'cancelled' }, at);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
