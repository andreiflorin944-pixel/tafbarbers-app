// Plata cu cardul prin NETOPIA cap-coadă, fără bani reali: tunsoare plătită (IPN semnat), întoarcerea clientului fără IPN
// (verificare /operation/status), anulare → sold, returnare parțială din panou (/operation/credit), abonament fără retragere automată.
// Un NETOPIA „de probă” ascultă pe portul 8799; IPN-urile le semnăm noi cu o cheie RSA de probă.
// Rulează după test-api.mjs (contul de proprietar), pe `wrangler dev` local cu .dev.vars:
//   NETOPIA_API_KEY=ntp_test_key  NETOPIA_POS_SIGNATURE=TEST-POS1-AAAA-BBBB-CCCC  NETOPIA_MOCK_BASE=http://127.0.0.1:8799
//   NETOPIA_PUBLIC_KEY = cheia publică a cheii de probă test-netopia-key.txt (doar pentru teste), pe un rând cu \n:
//   openssl rsa -in test-netopia-key.txt -pubout | awk '{printf "%s\\n", $0}'
import { createHash, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const B = 'http://127.0.0.1:8787/v1';
const ROOT = 'http://127.0.0.1:8787';
const POS = 'TEST-POS1-AAAA-BBBB-CCCC';
const PRIV = readFileSync(new URL('./test-netopia-key.txt', import.meta.url), 'utf8');
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');

// --- NETOPIA de probă ---
const calls = [];
let n = 0;
const statusOf = new Map(); // ntpID → status întors de /operation/status
const mock = createServer((rq, rs) => {
  let data = '';
  rq.on('data', (d) => (data += d));
  rq.on('end', () => {
    const body = data ? JSON.parse(data) : {};
    calls.push({ path: rq.url, body, auth: rq.headers.authorization });
    n++;
    let out = {};
    if (rq.url === '/payment/card/start') out = { payment: { paymentURL: `https://secure-sandbox.netopia.test/ui/card?p=${n}`, ntpID: String(900000 + n), status: 1 }, error: { code: '101', message: 'Redirect user to payment page' } };
    else if (rq.url === '/operation/status') out = { payment: { ntpID: body.ntpID, status: statusOf.get(body.ntpID) ?? 1, amount: body.amount } };
    else if (rq.url === '/operation/credit') out = { payment: { ntpID: body.ntpID, status: 8 }, error: { code: '00', message: 'Approved' } };
    rs.writeHead(200, { 'Content-Type': 'application/json' });
    rs.end(JSON.stringify(out));
  });
});
await new Promise((res) => mock.listen(8799, '127.0.0.1', res));
const lastStart = () => calls.filter((c) => c.path === '/payment/card/start').at(-1);

const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** IPN semnat ca de NETOPIA: JWT RS512 cu sub = SHA-512 al corpului. */
async function ipn(ev, { pos = POS, tamper = false } = {}) {
  const body = JSON.stringify(ev);
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'RS512' }));
  const claims = b64u(JSON.stringify({ iss: 'NETOPIA Payments', aud: [pos], sub: createHash('sha512').update(body).digest('base64'), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 }));
  const sig = b64u(createSign('RSA-SHA512').update(`${head}.${claims}`).sign(PRIV));
  const r = await fetch(`${B}/payments/netopia`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Verification-token': `${head}.${claims}.${sig}` }, body: tamper ? body.replace('"status":3', '"status":5') : body });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const paid = (start, status = 3) => ({ order: { orderID: start.body.order.orderID }, payment: { ntpID: String(900000 + calls.indexOf(start) + 1), amount: start.body.order.amount, currency: 'RON', code: '00', message: 'Approved', status } });

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;
r = await req('GET', '/admin/payments/status', null, at);
ok(r.body.provider === 'netopia' && r.body.netopia.on && r.body.netopia.mode === 'live', `panou: plățile noi merg prin NETOPIA (${r.body.provider}, ${r.body.netopia?.mode})`);
ok(r.body.netopia.ipnUrl.endsWith('/v1/payments/netopia'), 'panou: adresa IPN');
r = await req('GET', '/business');
ok(r.body.onlinePayments === true && r.body.autoRenewPay === false, 'aplicația: plata online pornită, fără retragere automată');

async function newClient(name) {
  const phone = '0745' + rnd();
  const email = `ntp${rnd()}@test.ro`;
  const ip = { 'CF-Connecting-IP': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  let x = await req('POST', '/auth/otp', { phone, email, channel: 'email' }, null, ip);
  x = await req('POST', '/auth/verify', { phone, code: x.body?.devCode, name, email, acceptTerms: true }, null, ip);
  const tok = x.body.token;
  x = await req('GET', '/me', null, tok);
  return { tok, id: x.body.id, phone: x.body.phone, email };
}
async function freeSlot() {
  for (let i = 0; i < 60; i++) {
    const day = new Date(Date.now() + (3 + Math.floor(Math.random() * 60)) * 86400000).toISOString().slice(0, 10);
    const x = await req('GET', `/availability?serviceId=svc-classic&barberId=barber-andrei&day=${day}`);
    const free = Array.isArray(x.body) ? x.body : [];
    if (free.length) return free[Math.floor(Math.random() * free.length)];
  }
}
const ana = await newClient('Ana Maria Plată');

// --- 1. Tunsoare plătită, confirmată prin IPN ---
r = await req('POST', '/bookings', { serviceId: 'svc-classic', barberId: 'barber-andrei', start: (await freeSlot())?.start }, ana.tok);
const bk = r.body.id ?? r.body.booking?.id;
const price = r.body.price ?? r.body.booking?.price;
ok(!!bk && price > 0, `programare făcută (${price} lei)`);
r = await req('POST', `/bookings/${bk}/pay`, null, ana.tok);
ok(r.status === 200 && r.body.url?.startsWith('https://secure-sandbox.netopia.test/'), 'plata tunsorii: se deschide pagina NETOPIA');
let s = lastStart();
ok(s.auth === 'ntp_test_key', 'cheia API pleacă în Authorization');
ok(s.body.order.posSignature === POS && s.body.order.amount === price && s.body.order.currency === 'RON', `NETOPIA primește POS-ul și suma în lei (${s.body.order.amount})`);
ok(s.body.order.billing.email === ana.email && s.body.order.billing.firstName === 'Ana' && s.body.order.billing.lastName === 'Maria Plată' && s.body.order.billing.country === 642, 'datele clientului pentru plată');
ok(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(s.body.order.dateTime), `data comenzii cu fus orar (${s.body.order.dateTime})`);
ok(s.body.config.notifyUrl.endsWith('/v1/payments/netopia') && s.body.config.redirectUrl.includes('/plata/netopia?o='), 'adresele de notificare și întoarcere');
r = await ipn(paid(s), { pos: 'ALT-POS' });
ok(r.status === 400, 'IPN pentru alt punct de vânzare: respins');
r = await ipn(paid(s), { tamper: true });
ok(r.status === 400, 'IPN cu corp modificat: respins');
r = await fetch(`${B}/payments/netopia`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(paid(s)) });
ok(r.status === 400, 'IPN fără semnătură: respins');
r = await req('GET', `/me/bookings`, null, ana.tok);
ok(!(r.body ?? []).find((x) => x.id === bk)?.onlinePaid, 'fără IPN bun programarea nu e plătită');
r = await ipn(paid(s));
ok(r.status === 200 && r.body.errorCode === 0, `IPN bun: răspuns { errorCode: 0 } (${JSON.stringify(r.body)})`);
r = await ipn(paid(s));
ok(r.status === 200 && r.body.errorCode === 0, 'același IPN a doua oară: tot 0 (fără plată dublă)');
r = await req('GET', `/me/bookings`, null, ana.tok);
ok((r.body ?? []).find((x) => x.id === bk)?.onlinePaid === price, `programarea apare plătită (${price} lei)`);
r = await req('GET', '/admin/payments', null, at);
let row = r.body.items?.find((x) => x.kind === 'booking' && x.ref === bk);
ok(!!row && row.status === 'paid' && row.amount === price && row.stripeRef.startsWith('ntp_'), 'Plăți online: plata NETOPIA în registru');
ok(r.body.items.filter((x) => x.ref === bk).length === 1, 'o singură plată în registru');
const back = await fetch(`${ROOT}/plata/netopia?o=${encodeURIComponent(s.body.order.orderID)}`, { redirect: 'manual' });
ok(back.status === 302 && /\/plata\/gata\?tip=booking/.test(back.headers.get('location') ?? ''), `întoarcerea clientului → pagina „plată reușită” (${back.headers.get('location')})`);
r = await req('POST', `/bookings/${bk}/pay`, null, ana.tok);
ok(r.status === 409 && r.body.error === 'booking_paid', 'a doua plată pentru aceeași tunsoare: refuzată');

// --- 2. Anulare → sold; returnare parțială din panou prin NETOPIA ---
r = await req('POST', `/bookings/${bk}/cancel`, null, ana.tok);
if (r.status === 404) r = await req('DELETE', `/bookings/${bk}`, null, ana.tok);
ok(r.status === 200, 'clientul anulează tunsoarea plătită');
ok(!calls.some((c) => c.path === '/operation/credit'), 'la anulare banii NU se returnează singuri');
r = await req('GET', '/me', null, ana.tok);
ok(r.body.credit === price, `banii rămân sold (${r.body.credit} lei)`);
r = await req('GET', '/admin/payments?status=credit', null, at);
row = r.body.items?.find((x) => x.ref === bk);
r = await req('POST', `/admin/payments/${row?.id}/refund-credit`, null, at);
const credit = calls.filter((c) => c.path === '/operation/credit').at(-1);
ok(r.status === 200 && r.body.refunded === price * 100, `proprietarul returnează pe card ${price} lei`);
ok(credit && credit.body.amount === price && credit.body.ntpID === row.stripeRef.slice(4), `NETOPIA primește returnarea (${JSON.stringify(credit?.body)})`);
r = await req('GET', '/me', null, ana.tok);
ok(!r.body.credit, 'după returnare soldul e 0');

// --- 3. Clientul se întoarce fără IPN: verificăm noi starea la NETOPIA ---
r = await req('POST', '/bookings', { serviceId: 'svc-classic', barberId: 'barber-andrei', start: (await freeSlot())?.start }, ana.tok);
const bk3 = r.body.id ?? r.body.booking?.id;
r = await req('POST', `/bookings/${bk3}/pay`, null, ana.tok);
s = lastStart();
const ntp3 = String(900000 + calls.indexOf(s) + 1);
let ret = await fetch(`${ROOT}/plata/netopia?o=${encodeURIComponent(s.body.order.orderID)}`, { redirect: 'manual' });
ok(ret.status === 302 && /\/plata\/anulata/.test(ret.headers.get('location') ?? ''), 'neplătit încă → pagina „anulată”');
statusOf.set(ntp3, 5);
ret = await fetch(`${ROOT}/plata/netopia?o=${encodeURIComponent(s.body.order.orderID)}`, { redirect: 'manual' });
ok(ret.status === 302 && /\/plata\/gata/.test(ret.headers.get('location') ?? ''), 'plătit la NETOPIA (fără IPN) → pagina „plată reușită”');
r = await req('GET', `/me/bookings`, null, ana.tok);
ok((r.body ?? []).find((x) => x.id === bk3)?.onlinePaid > 0, 'programarea e plătită și fără IPN');
r = await ipn({ order: { orderID: s.body.order.orderID }, payment: { ntpID: ntp3, amount: s.body.order.amount, currency: 'RON', status: 5 } });
r = await req('GET', '/admin/payments', null, at);
ok(r.body.items.filter((x) => x.ref === bk3).length === 1, 'IPN-ul venit după: tot o singură plată');
r = await ipn({ order: { orderID: 'np_strain' }, payment: { ntpID: '1', amount: 10, status: 3 } });
ok(r.status === 200 && r.body.errorCode === 0, 'IPN pentru o comandă care nu e a aplicației: ignorat, răspuns 0');

// --- 4. Abonament: cu NETOPIA se plătește o dată (fără retragere automată) ---
r = await req('POST', '/admin/plans', { name: `Lunar NTP ${rnd()}`, price: 150, periodDays: 30, cuts: 4, serviceIds: [] }, at);
const planId = r.body.id;
r = await req('POST', `/me/subscriptions/${planId}/pay`, null, ana.tok);
ok(r.status === 200 && r.body.recurring === false && r.body.url?.includes('netopia'), 'abonament: o plată prin NETOPIA, fără recurență');
s = lastStart();
r = await ipn(paid(s));
r = await req('GET', '/me/subscriptions', null, ana.tok);
const subs = Array.isArray(r.body) ? r.body : r.body?.subscriptions ?? [];
ok(subs.some((x) => x.planId === planId || x.plan?.id === planId || x.name?.startsWith('Lunar NTP')), 'abonamentul s-a activat după IPN');

mock.close();
console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
process.exit(fails ? 1 : 0);
