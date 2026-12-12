// „Mută programarea” din aplicație: clientul își mută singur programarea (același frizer, același serviciu),
// până cu `moveHours` ore înainte (Setări). Rulează după test-api.mjs (contul de proprietar), pe `wrangler dev` local.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
const ip = () => ({ 'CF-Connecting-IP': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
async function client(name) {
  const phone = '0736' + rnd();
  const email = `muta${rnd()}@test.ro`;
  const h = ip();
  let r = await req('POST', '/auth/otp', { phone, email, channel: 'email' }, null, h);
  r = await req('POST', '/auth/verify', { phone, code: r.body?.devCode, name, email, acceptTerms: true }, null, h);
  const tok = r.body.token;
  r = await req('GET', '/me', null, tok);
  return { tok, id: r.body.id };
}

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;
r = await req('GET', '/business'); ok(r.body.moveHours === 2, `moveHours default 2 (${r.body.moveHours})`);

const me = await client('Client Mutare');
const other = await client('Alt Client');
r = await req('GET', '/barbers'); const barberId = r.body[0].id;

// O zi lucrătoare peste câteva zile: prima și a doua oră liberă.
const d = new Date(Date.now() + 3 * 86_400_000);
while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
const day = d.toISOString().slice(0, 10);
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${barberId}&day=${day}`, null, me.tok);
const free = r.body;
ok(free.length > 6, `free slots ${free.length}`);
r = await req('POST', '/bookings', { serviceId: 'svc-classic', barberId, start: free[0].start }, me.tok);
ok(r.status === 201 || r.status === 200, `client books ${r.status}`);
const bk = r.body;

// Ora de acum contează ca liberă doar pentru el (exclude).
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${barberId}&day=${day}&exclude=${bk.id}`, null, me.tok);
ok(r.body.some((s) => s.start === bk.start), 'own slot free with exclude');
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${barberId}&day=${day}&exclude=${bk.id}`, null, other.tok);
ok(!r.body.some((s) => s.start === bk.start), "exclude ignored for someone else's booking");

// Mutare pe o oră liberă.
const target = free[free.length - 1].start;
r = await req('POST', `/bookings/${bk.id}/move`, { start: target }, me.tok);
ok(r.status === 200 && r.body.start === target && r.body.barberId === barberId && r.body.serviceId === 'svc-classic', `moved ${r.status} ${r.body?.error ?? ''}`);
r = await req('GET', `/admin/bookings/${bk.id}/activity`, null, at);
ok(r.body.log.some((e) => e.kind === 'moved' && e.detail.by === 'client'), 'activity log: moved by client');

// Peste altă programare: refuzat.
r = await req('POST', '/bookings', { serviceId: 'svc-classic', barberId, start: free[3].start }, other.tok);
const busy = r.body;
r = await req('POST', `/bookings/${bk.id}/move`, { start: busy.start }, me.tok);
ok(r.status === 409 && r.body.error === 'slot_unavailable', 'busy slot refused');
// Oră ciudată (nu e în lista orelor libere).
r = await req('POST', `/bookings/${bk.id}/move`, { start: new Date(Date.parse(free[0].start) + 7 * 60_000).toISOString() }, me.tok);
ok(r.status === 409, 'odd time refused');
// Programarea altcuiva.
r = await req('POST', `/bookings/${busy.id}/move`, { start: free[0].start }, me.tok);
ok(r.status === 404, "other client's booking not found");
r = await req('POST', `/bookings/${bk.id}/move`, { start: free[0].start });
ok(r.status === 401, 'needs login');
r = await req('POST', `/bookings/${bk.id}/move`, { start: 'x' }, me.tok);
ok(r.status === 400 && r.body.error === 'invalid_start', 'invalid start');

// Prea aproape de oră: sub 2 ore nu se mai poate; între 2 și 12 ore se poate muta, dar nu anula.
const at5 = (ms) => { const x = new Date(Date.now() + ms); x.setUTCSeconds(0, 0); x.setUTCMinutes(Math.ceil(x.getUTCMinutes() / 5) * 5); return x.toISOString(); };
const near = (await req('POST', '/admin/bookings', { clientId: me.id, serviceId: 'svc-classic', barberId, start: at5(90 * 60_000), force: true, notify: false }, at)).body;
r = await req('POST', `/bookings/${near.id}/move`, { start: free[1].start }, me.tok);
ok(r.status === 409 && r.body.error === 'too_late_to_move', 'under 2h refused');
const mid = (await req('POST', '/admin/bookings', { clientId: me.id, serviceId: 'svc-classic', barberId, start: at5(5 * 3_600_000), force: true, notify: false }, at)).body;
r = await req('POST', `/bookings/${mid.id}/cancel`, null, me.tok);
ok(r.status === 409 && r.body.error === 'too_late_to_cancel', '5h before: cancel refused');
r = await req('POST', `/bookings/${mid.id}/move`, { start: free[1].start }, me.tok);
ok(r.status === 200 && r.body.start === free[1].start, `5h before: move allowed ${r.body?.error ?? ''}`);

// Setarea din panou se aplică imediat: 6 ore.
r = await req('PUT', '/admin/settings', { moveHours: 6 }, at); ok(r.status === 200, 'owner sets moveHours 6');
r = await req('GET', '/business'); ok(r.body.moveHours === 6, 'app sees moveHours 6');
const mid2 = (await req('POST', '/admin/bookings', { clientId: me.id, serviceId: 'svc-classic', barberId, start: at5(5 * 3_600_000 + 1_800_000), force: true, notify: false }, at)).body;
r = await req('POST', `/bookings/${mid2.id}/move`, { start: free[2].start }, me.tok);
ok(r.status === 409 && r.body.error === 'too_late_to_move', '6h rule refuses 5h30');
await req('PUT', '/admin/settings', { moveHours: 2 }, at);

// Anulată: nu se mai mută.
await req('PATCH', `/admin/bookings/${near.id}`, { status: 'cancelled' }, at);
r = await req('POST', `/bookings/${near.id}/move`, { start: free[1].start }, me.tok);
ok(r.status === 409, 'cancelled booking not movable');

for (const b of [bk, busy, mid, mid2]) await req('PATCH', `/admin/bookings/${b.id}`, { status: 'cancelled' }, at);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
