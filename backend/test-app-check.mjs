// Clienți → Verificare conturi aplicație: programările de pe altă fișă a aceluiași om ajung în contul din aplicație.
// Rulează după test-api.mjs (contul de proprietar), pe `wrangler dev` local (wrangler.local.toml, fără [ai] și routes).
import { execFileSync } from 'node:child_process';
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const sql = (command) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'tafbarbers', '--local', '-c', 'wrangler.local.toml', '--command', command], { stdio: 'pipe' });
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
const ip = () => ({ 'CF-Connecting-IP': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
async function smsClient(phone, name, email) {
  const h = ip();
  let r = await req('POST', '/auth/otp', { phone }, null, h);
  r = await req('POST', '/auth/verify', { phone, code: r.body?.devCode, name, email, acceptTerms: true }, null, h);
  const tok = r.body?.token;
  r = await req('GET', '/me', null, tok);
  return { tok, id: r.body?.id, phone: r.body?.phone };
}
const future = (days, h) => { const d = new Date(Date.now() + days * 86_400_000); d.setUTCHours(h, 0, 0, 0); return d.toISOString().replace(/\.\d{3}Z$/, 'Z'); };
function oldRecord(id, phone, name, bookingId, start) {
  const end = new Date(Date.parse(start) + 30 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  sql(`INSERT INTO clients (id, phone, name, marketing_push) VALUES ('${id}', '${phone}', '${name}', 0);
       INSERT INTO bookings (id, client_id, barber_id, service_id, starts_at, ends_at, price_bani, source, status) VALUES ('${bookingId}', '${id}', '${barberId}', 'svc-classic', '${start}', '${end}', 5000, 'admin', 'confirmed');`);
}

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;
r = await req('GET', '/barbers'); const barberId = r.body[0].id;

// Prefixe greșite: același număr.
const t1 = rnd();
r = await req('POST', '/admin/clients', { name: `Prefix ${t1}`, phone: `+40 0739 ${t1.slice(0, 3)} ${t1.slice(3)}` }, at);
r = await req('GET', `/admin/clients/${r.body?.id}`, null, at);
ok(r.body?.phone === `+40739${t1}`, `panel: +40 07… saved as +407… (${r.body?.phone})`);

// 1) Fișă veche din Barberly cu numărul scris greșit (+4007…) și o programare; clientul își face cont prin SMS cu 07…:
//    fișa se îmbină imediat în cont, iar programarea apare în aplicație.
const t2 = rnd();
oldRecord(`cl_old${t2}`, `+400738${t2}`, `Vechi ${t2}`, `bk_old${t2}`, future(5, 9));
const A = await smsClient(`0738${t2}`, `Nou ${t2}`, `nou${t2}@test.ro`);
ok(!!A.tok, 'app sign-up by SMS');
r = await req('GET', '/me/bookings', null, A.tok);
ok(r.body.some((b) => b.id === `bk_old${t2}`), 'old booking visible in app right after sign-up');
r = await req('GET', `/admin/clients/cl_old${t2}`, null, at);
ok(!!r.body?.deletedAt || r.status === 404 || String(r.body?.phone ?? '').startsWith('merged:'), `old record merged (${r.status} ${r.body?.phone})`);

// 2) Cont existent, apoi apare o fișă cu același număr scris diferit (ex. import): „Repară acum cazurile sigure”.
const t3 = rnd();
const C = await smsClient(`0736${t3}`, `Client ${t3}`, `c${t3}@test.ro`);
oldRecord(`cl_late${t3}`, `+400736${t3}`, `Client ${t3}`, `bk_late${t3}`, future(6, 10));
r = await req('GET', '/me/bookings', null, C.tok); ok(!r.body.some((b) => b.id === `bk_late${t3}`), 'not visible before fix');
r = await req('GET', '/admin/clients/app-check', null, at);
const pb = r.body.problems?.find((p) => p.app.id === C.id);
ok(r.status === 200 && pb?.kind === 'phone' && pb?.hidden === 1, `check finds the hidden booking (${JSON.stringify(pb && { kind: pb.kind, hidden: pb.hidden })})`);
ok(r.body.appAccounts >= 2 && r.body.hidden >= 1, 'summary counts');
r = await req('POST', '/admin/clients/app-check/fix-safe', null, at);
ok(r.status === 200 && r.body.merged >= 1, `fix-safe ${JSON.stringify(r.body)}`);
r = await req('GET', '/me/bookings', null, C.tok); ok(r.body.some((b) => b.id === `bk_late${t3}`), 'visible after fix');
r = await req('GET', '/admin/clients/app-check', null, at);
ok(!r.body.problems.some((p) => p.app.id === C.id), 'problem gone');
ok(r.body.auto.recent.some((x) => x.keptId === C.id && x.bookings === 1), 'listed under auto fixes');
// Numărul vechi rămâne legat de cont: o programare nouă din panou pe el merge tot în cont.
r = await req('POST', '/admin/bookings', { phone: `+400736${t3}`, name: 'X', serviceId: 'svc-classic', barberId, start: future(7, 11), force: true, notify: false }, at);
ok(r.status < 300 && r.body.clientId === C.id, `panel booking on old number goes to account (${r.body?.clientId})`);

// 3) Același om, alt număr (doar numele la fel): apare pentru verificare, nu se îmbină singur.
const t4 = rnd();
const D = await smsClient(`0735${t4}`, `Ana Verif${t4}`, `d${t4}@test.ro`);
oldRecord(`cl_name${t4}`, `+40734${t4}`, `Ana Verif${t4}`, `bk_name${t4}`, future(8, 9));
r = await req('POST', '/admin/clients/app-check/fix-safe', null, at);
r = await req('GET', '/admin/clients/app-check', null, at);
const pn = r.body.problems.find((p) => p.app.id === D.id);
ok(pn?.kind === 'name' && pn.others[0].id === `cl_name${t4}`, 'same-name case listed for the owner');
r = await req('GET', '/me/bookings', null, D.tok); ok(!r.body.some((b) => b.id === `bk_name${t4}`), 'same-name NOT merged automatically');

// 4) „Verifică un client”.
r = await req('GET', `/admin/clients/app-check/lookup?q=${encodeURIComponent(`0735 ${t4}`)}`, null, at);
ok(r.status === 200 && r.body.clients.some((c) => c.id === D.id && c.app), 'lookup by phone finds account');
ok(r.body.related.some((c) => c.id === `cl_name${t4}` && c.reason === 'name' && c.upcoming.length === 1), 'lookup shows the other record with its booking');
r = await req('GET', `/admin/clients/app-check/lookup?q=${encodeURIComponent(`ana verif${t4}`)}`, null, at);
ok(r.body.clients.length === 2, `lookup by name (${r.body.clients?.length})`);
r = await req('POST', '/admin/clients/merge', { keepId: D.id, removeId: `cl_name${t4}` }, at);
ok(r.status === 200, 'owner moves it with one click');
r = await req('GET', '/me/bookings', null, D.tok); ok(r.body.some((b) => b.id === `bk_name${t4}`), 'visible after owner merge');

// Doar proprietarul.
r = await req('GET', '/admin/clients/app-check', null, A.tok); ok(r.status === 401 || r.status === 403, 'client cannot open the check');

console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
process.exit(fails ? 1 : 0);
