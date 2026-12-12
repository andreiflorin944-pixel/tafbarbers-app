// Clienți dublați (Clienți → Posibile duplicate): grupuri, „Nu este aceeași persoană”, îmbinare, numărul vechi legat de fișa păstrată.
// Rulează după test-api.mjs (contul de proprietar), pe `wrangler dev` local.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
const ip = () => ({ 'CF-Connecting-IP': `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
async function appClient(name, email) {
  const phone = '0737' + rnd();
  const h = ip();
  let r = await req('POST', '/auth/otp', { phone, email, channel: 'email' }, null, h);
  r = await req('POST', '/auth/verify', { phone, code: r.body?.devCode, name, email, acceptTerms: true }, null, h);
  const tok = r.body.token;
  r = await req('GET', '/me', null, tok);
  return { tok, id: r.body.id, phone: r.body.phone };
}

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;
const tag = rnd();
const name = `Ion Dublat${tag}`;
const email = `dublat${tag}@test.ro`;

// A: cont în aplicație. B: adus din panou (ex. Barberly), alt telefon, același e-mail și nume, cu o programare viitoare și un bonus.
const A = await appClient(name, email);
const bPhone = '0738' + rnd();
r = await req('POST', '/admin/clients', { name, phone: bPhone, email, notes: 'preferă foarfeca' }, at);
ok(r.status === 201, 'panel creates B');
const Bid = r.body.id;
r = await req('GET', '/barbers'); const barberId = r.body[0].id;
const d = new Date(Date.now() + 4 * 86_400_000); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
d.setUTCHours(9, 0, 0, 0);
r = await req('POST', '/admin/bookings', { clientId: Bid, serviceId: 'svc-classic', barberId, start: d.toISOString(), force: true, notify: false }, at);
ok(r.status === 201 || r.status === 200, `booking on B ${r.status}`);
const bkB = r.body;
r = await req('POST', `/admin/clients/${Bid}/bonuses`, { standard: true }, at); ok(r.status === 200 || r.status === 201, `bonus on B ${r.status}`);

// A nu vede programarea lui B.
r = await req('GET', '/me/bookings', null, A.tok); ok(!r.body.some((b) => b.id === bkB.id), 'A does not see B booking before merge');

r = await req('GET', '/admin/clients/duplicates', null, at);
ok(r.status === 200, 'duplicates page');
const g = r.body.groups.find((x) => x.profiles.some((p) => p.id === A.id) && x.profiles.some((p) => p.id === Bid));
ok(g && g.kind === 'email', `group by email ${g?.kind}`);
ok(g?.keepId === A.id, 'app account stays');
ok(g?.hidden === 1, `hidden future bookings ${g?.hidden}`);
ok(!r.body.groups.some((x) => x.kind === 'name' && x.profiles.every((p) => [A.id, Bid].includes(p.id))), 'same set not repeated in name tab');
r = await req('GET', '/admin/clients/duplicates/summary', null, at); ok(r.body.mergeable >= 1 && !!r.body.at, `summary ${JSON.stringify(r.body)}`);

r = await req('GET', `/admin/clients/merge/preview?keep=${A.id}&remove=${Bid}`, null, at);
ok(r.status === 200 && r.body.profiles.length === 2 && r.body.suggestedKeep === A.id && r.body.blocked === null, 'preview');

r = await req('POST', '/admin/clients/merge', { keepId: A.id, removeId: Bid }, at);
ok(r.status === 200 && r.body.moved.bookings === 1 && r.body.moved.bonuses === 1, `merge ${JSON.stringify(r.body)}`);
r = await req('GET', '/me/bookings', null, A.tok); ok(r.body.some((b) => b.id === bkB.id), 'A sees the booking after merge');
r = await req('GET', `/admin/clients/${A.id}`, null, at);
ok(r.body.notes === 'preferă foarfeca' && r.body.bonuses?.length >= 1, 'notes and bonus moved to A');
r = await req('GET', '/admin/clients/duplicates', null, at);
ok(!r.body.groups.some((x) => x.profiles.some((p) => p.id === Bid)), 'B gone from duplicates');
r = await req('POST', '/admin/clients/merge', { keepId: A.id, removeId: Bid }, at); ok(r.status === 404, 'merge twice refused');

// Numărul lui B rămâne legat de A.
const bE164 = '+40' + bPhone.slice(1);
r = await req('POST', '/admin/clients', { name: 'Altcineva', phone: bPhone }, at); ok(r.status === 409 && r.body.error === 'client_exists', 'panel: merged number = existing client');
const d2 = new Date(d.getTime() + 86_400_000); while ([0, 6].includes(d2.getUTCDay())) d2.setUTCDate(d2.getUTCDate() + 1);
r = await req('POST', '/admin/bookings', { phone: bPhone, name: 'X', serviceId: 'svc-classic', barberId, start: d2.toISOString(), force: true, notify: false }, at);
ok(r.status < 300 && r.body.clientId === A.id, `panel booking by merged number goes to A (${r.body?.clientId})`);
r = await req('POST', '/auth/otp', { phone: bPhone, email: `nou${tag}@test.ro`, channel: 'email' }, null, ip());
ok(r.status === 409 && r.body.error === 'phone_merged', 'app sign-up with merged number refused');
r = await req('POST', '/admin/clients/import', { rows: [{ name: 'Ion', phone: bE164, history: { visits: 99 } }] }, at);
ok(r.status === 200 && r.body.created === 0 && r.body.skippedCount === 1, `import skips merged number ${JSON.stringify(r.body)}`);

// „Nu este aceeași persoană”.
const twin = `Maria Gemene${tag}`;
const c1 = (await req('POST', '/admin/clients', { name: twin, phone: '0739' + rnd() }, at)).body.id;
const c2 = (await req('POST', '/admin/clients', { name: twin, phone: '0739' + rnd() }, at)).body.id;
r = await req('GET', '/admin/clients/duplicates', null, at);
ok(r.body.groups.some((x) => x.kind === 'name' && x.profiles.some((p) => p.id === c1) && x.profiles.some((p) => p.id === c2)), 'name group found');
r = await req('POST', '/admin/clients/duplicates/not-same', { ids: [c1, c2] }, at); ok(r.status === 200, 'not same person');
r = await req('GET', '/admin/clients/duplicates', null, at);
ok(!r.body.groups.some((x) => x.profiles.some((p) => p.id === c1)), 'group hidden after not-same');

// Ambele cu cont în aplicație: nu se pot îmbina.
const n2 = `Vlad Doi${tag}`;
const X = await appClient(n2, `x${tag}@test.ro`);
const Y = await appClient(n2, `y${tag}@test.ro`);
r = await req('GET', '/admin/clients/duplicates', null, at);
const gy = r.body.groups.find((x) => x.profiles.some((p) => p.id === X.id) && x.profiles.some((p) => p.id === Y.id));
ok(gy?.blocked === 'both_app', `both app blocked ${gy?.blocked}`);
r = await req('POST', '/admin/clients/merge', { keepId: X.id, removeId: Y.id }, at); ok(r.status === 409 && r.body.error === 'both_have_app', 'merge both app refused');
r = await req('POST', '/admin/clients/merge', { keepId: X.id, removeId: X.id }, at); ok(r.status === 400, 'same id refused');

await req('PATCH', `/admin/bookings/${bkB.id}`, { status: 'cancelled' }, at);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
