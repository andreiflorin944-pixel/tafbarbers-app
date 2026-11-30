// Pachetul de sezon ca serviciu: îl văd și se programează la el doar clienții cu voucherul pachetului, doar în zilele permise.
// Rulează după test-api.mjs, pe `wrangler dev` local cu .dev.vars ca la test-stripe.mjs:
//   STRIPE_SECRET_KEY=sk_test_local  STRIPE_WEBHOOK_SECRET=whsec_local_test  STRIPE_MOCK_BASE=http://127.0.0.1:8798
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';

const H = 'http://127.0.0.1:8787';
const B = H + '/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const calls = [];
let n = 0;
const RUN = Date.now().toString(36);
const mock = createServer((rq, rs) => {
  let data = '';
  rq.on('data', (d) => (data += d));
  rq.on('end', () => {
    calls.push({ path: rq.url, form: Object.fromEntries(new URLSearchParams(data)) });
    n++;
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify(rq.url === '/v1/checkout/sessions' ? { id: `cs_${RUN}_${n}`, url: `https://checkout.stripe.test/${n}` } : { id: `x_${n}`, status: 'succeeded' }));
  });
});
await new Promise((res) => mock.listen(8798, '127.0.0.1', res));
const meta = (form) => Object.fromEntries(Object.entries(form).filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
async function webhook(ev) {
  const body = JSON.stringify(ev);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', 'whsec_local_test').update(`${t}.${body}`).digest('hex');
  return fetch(`${B}/payments/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': `t=${t},v1=${sig}` }, body });
}
const day = (k) => new Date(Date.now() + k * 86400000).toISOString().slice(0, 10);
const ip = { 'CF-Connecting-IP': `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };


let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
const at = r.body.token;
r = await req('GET', '/admin/automations', null, at);
await req('PUT', '/admin/automations', { ...r.body, giftCard: { ...r.body.giftCard, enabled: true } }, at);
r = await req('PUT', '/admin/season-campaign', { enabled: true, theme: 'christmas', target: 'gift_card', amount: 180, packageName: 'Experiența TAF', packageItems: 'Tuns, Aranjarea bărbii', packagePrice: 149.99, startsAt: day(-1), endsAt: day(10), voucherFrom: day(2), voucherDays: 60, bookFrom: day(3) }, at);
ok(r.status === 200 && r.body.voucherFrom === day(2) && r.body.voucherDays === 60 && r.body.bookFrom === day(3), 'voucher rules saved');
r = await req('PUT', '/admin/season-campaign', { voucherFrom: '', voucherDays: 30 }, at); ok(r.status === 400 && r.body.error === 'voucher_from_required', 'days without start day refused');

r = await req('POST', '/admin/services', { name: `Experiența TAF ${RUN}`, price: 180, durationMin: 60, giftPackage: true }, at);
ok(r.status === 201 && r.body.giftPackage === true, 'package service created');
const svc = r.body.id;

async function client(name) {
  const phone = '0744' + Math.floor(100000 + Math.random() * 899999);
  const cip = { 'CF-Connecting-IP': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  let x = await req('POST', '/auth/otp', { phone, email: `pk${phone.slice(-6)}@test.ro`, channel: 'sms' }, null, cip);
  x = await req('POST', '/auth/verify', { phone, code: x.body?.devCode, name, email: `pk${phone.slice(-6)}@test.ro`, acceptTerms: true }, null, cip);
  const tok = x.body.token;
  x = await req('GET', '/me', null, tok);
  return { tok, phone: x.body.phone };
}
const ana = await client('Fara Voucher');
const ion = await client('Are Voucher');

r = await req('GET', '/services', null, ana.tok);
let pa = r.body.find((s) => s.id === svc);
ok(pa && pa.packageBuy?.price === 149.99 && pa.packageBuy.value === 180 && !pa.packageWindow, 'no voucher: package shown to buy (149.99), not bookable');
r = await req('GET', '/services'); ok(r.body.find((s) => s.id === svc)?.packageBuy?.price === 149.99, 'guest: package shown to buy');
r = await req('GET', '/services', null, at); ok(r.body.some((s) => s.id === svc), 'staff sees the package service');

// Voucher vândut la salon pentru Ion (pe numărul lui).
r = await req('POST', '/admin/gift-cards', { amount: 180, recipientName: 'Ion', recipientPhone: ion.phone, payMethod: 'cash' }, at);
ok(r.status === 201 && r.body.packageName === 'Experiența TAF' && r.body.validFrom === day(2), `voucher valid from ${r.body.validFrom}`);
const exp = r.body.expiresAt;
ok(exp && exp.slice(0, 10) >= day(60) && exp.slice(0, 10) <= day(62), `expires 60 days after start (${exp})`);
const code = r.body.code;

r = await req('GET', '/services', null, ion.tok);
const ps = r.body.find((s) => s.id === svc);
ok(ps && ps.packageWindow?.from === day(3) && ps.packageWindow.until >= day(60), `with voucher: package listed, bookable ${ps?.packageWindow?.from} → ${ps?.packageWindow?.until}`);
r = await req('GET', '/me/gift-cards', null, ion.tok); ok(r.body.received.some((g) => g.code === code && g.validFrom === day(2)), 'app shows voucher with start day');

r = await req('GET', `/availability?serviceId=${svc}&day=${day(1)}`, null, ion.tok); ok(Array.isArray(r.body) && r.body.length === 0, 'before booking start day: no hours');
r = await req('GET', `/availability?serviceId=${svc}&day=${day(5)}`, null, ana.tok); ok(r.body.length === 0, 'client without voucher: no hours');
let slotDay = null, slot = null;
for (let k = 3; k <= 12 && !slot; k++) {
  r = await req('GET', `/availability?serviceId=${svc}&day=${day(k)}`, null, ion.tok);
  if (r.body.length) { slotDay = day(k); slot = r.body[0]; }
}
ok(!!slot, `with voucher: free hours on ${slotDay}`);
r = await req('POST', '/bookings', { serviceId: svc, start: slot.start }, ana.tok); ok(r.status === 409, 'client without voucher cannot book even sending the hour');
r = await req('POST', '/bookings', { serviceId: svc, start: slot.start, barberId: slot.barberId }, ion.tok);
ok(r.status === 201 && (r.body.note ?? '').includes(code), `booked, note has voucher code (${r.body.note})`);
const bk = r.body.id;
r = await req('GET', '/services', null, ion.tok); ok(r.body.find((s) => s.id === svc)?.packageBuy && !r.body.find((s) => s.id === svc)?.packageWindow, 'voucher used by the booking: package only to buy again');
r = await req('POST', `/bookings/${bk}/cancel`, null, ion.tok);
r = await req('GET', '/services', null, ion.tok); ok(r.body.some((s) => s.id === svc), 'booking cancelled: voucher free again');

// Vânzarea s-a terminat (după 24 decembrie): cine n-are voucher nu mai vede pachetul.
await req('PUT', '/admin/season-campaign', { endsAt: day(-1), startsAt: day(-5) }, at);
r = await req('GET', '/services', null, ana.tok); ok(!r.body.some((s) => s.id === svc), 'sale over: package hidden for clients without voucher');
r = await req('GET', '/services', null, ion.tok); ok(r.body.find((s) => s.id === svc)?.packageWindow, 'sale over: voucher holder still books');
await req('PUT', '/admin/season-campaign', { startsAt: day(-1), endsAt: day(10) }, at);

// Valabilitatea schimbată în panou se aplică și voucherelor deja vândute.
await req('PUT', '/admin/season-campaign', { voucherDays: 30 }, at);
r = await req('GET', '/admin/gift-cards?status=paid', null, at);
const row = r.body.find((g) => g.code === code);
ok(row && row.expiresAt.slice(0, 10) <= day(32), `new validity applied to sold voucher (${row?.expiresAt})`);

await req('PATCH', `/admin/services/${svc}`, { active: false }, at);
await req('PUT', '/admin/season-campaign', { enabled: false, packagePrice: null, amount: 120, startsAt: '', endsAt: '', voucherFrom: '', voucherDays: null, bookFrom: '' }, at);
mock.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
