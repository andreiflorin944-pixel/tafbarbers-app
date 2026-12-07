// Calendarul invers (programările noastre → Barberly), cu un server Barberly de probă pe portul 8799.
// Rulează după test-api.mjs, pe `wrangler dev` local pornit cu BARBERLY_API_BASE=http://127.0.0.1:8799 în .dev.vars.
import http from 'node:http';

const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}

// --- Barberly de probă ---
const KEY = 'bk_test_cheie_de_proba_123';
const LOC = '11111111-1111-1111-1111-111111111111';
const calls = [];
let n = 0;
let tooLate = false;
const server = http.createServer((q, s) => {
  let raw = '';
  q.on('data', (d) => (raw += d));
  q.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: q.method, url: q.url, body });
    const send = (code, j) => { s.writeHead(code, { 'Content-Type': 'application/json' }); s.end(j === undefined ? '' : JSON.stringify(j)); };
    if (q.headers['x-api-key'] !== KEY) return send(401, { title: 'Unauthorized' });
    if (q.method === 'GET' && q.url === '/v1/locations') return send(200, [{ id: LOC, name: 'TAF Barbers Iasi' }]);
    if (q.method === 'POST' && q.url === `/v1/locations/${LOC}/team-members`) return send(200, [{ id: 'tm-florin', firstName: 'Florin', lastName: 'T' }, { id: 'tm-andrei', firstName: 'Andrei', lastName: null }]);
    if (q.method === 'POST' && q.url === `/v1/locations/${LOC}/services`) return send(200, [{ id: null, name: 'Toate', services: [{ id: 'bs-beard', name: 'Barbă', duration: 30 }, { id: 'bs-other', name: 'Altceva', duration: 45 }] }]);
    const acct = { customer: { customerId: 'cust-1', firstName: 'Florin', lastName: 'T', phoneNumber: '+40747857517' } };
    if (q.url === '/v1/accounts/login') return body.password === Buffer.from('parola-bună').toString('base64') ? send(200, acct) : send(401, { title: 'Unauthorized' });
    if (q.url === '/v1/accounts/password/reset') return send(202);
    if (q.url === '/v1/accounts/password/reset/confirm') return body.confirmationCode === '123456' ? send(200, acct) : send(400, { title: 'Invalid code' });
    // Salonul cere clienți înregistrați, ca TAFBarber's.
    if ((q.method === 'POST' && q.url === '/v1/bookings') || (q.method === 'PUT' && q.url.startsWith('/v1/bookings/'))) {
      if (!body.customer?.customerId) return send(400, { title: 'Bad Request', detail: 'This salon requires customers to be registered. Provide the customer id of a registered customer.' });
    }
    if (q.method === 'POST' && q.url === '/v1/bookings') return send(201, { id: `bb-${++n}`, status: 'Confirmed' });
    if (tooLate && q.method === 'PUT') return send(400, { title: 'Bad Request', detail: 'This booking can no longer be changed. The salon requires at least 12 ore notice.' });
    if (q.method === 'PUT' && q.url.startsWith('/v1/bookings/')) return send(200, { id: q.url.split('/')[3], status: 'Confirmed' });
    if (q.method === 'POST' && /\/v1\/bookings\/[^/]+\/cancel$/.test(q.url)) return send(204);
    send(404, { title: 'Not found' });
  });
});
await new Promise((r) => server.listen(8799, '127.0.0.1', r));

try {
  let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
  ok(r.status === 200, 'admin login');
  const at = r.body.token;

  r = await req('PUT', '/admin/barberly/push', { key: 'bk_greșită_1234567' }, at);
  ok(r.status === 400 && r.body.error === 'barberly_key_rejected', 'wrong key rejected before saving');
  r = await req('PUT', '/admin/barberly/push', { key: KEY }, at);
  ok(r.status === 200 && r.body.hasKey && r.body.keyHint === KEY.slice(-4) && r.body.locationId === LOC, 'key saved, location picked');
  ok(r.body.barberMap['barber-florin'] === 'tm-florin' && r.body.barberMap['barber-andrei'] === 'tm-andrei', 'barbers matched by first name');
  ok(r.body.serviceMap['svc-beard'] === 'bs-beard' || Object.values(r.body.serviceMap).includes('bs-beard'), `services matched ${JSON.stringify(r.body.serviceMap)}`);
  r = await req('PUT', '/admin/barberly/push', { enabled: true }, at);
  ok(r.status === 400 && r.body.error === 'barberly_push_incomplete', 'cannot enable without salon phone');
  r = await req('PUT', '/admin/barberly/push', { phone: '0747 857 517', enabled: true }, at);
  ok(r.status === 200 && r.body.enabled && r.body.phone === '+40747857517', 'enabled with salon phone');

  // O programare nouă la noi → apare în Barberly.
  const day = new Date(Date.now() + 5 * 864e5);
  while ([0, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() + 1);
  const start = `${day.toISOString().slice(0, 10)}T09:00:00Z`; // 11:00 sau 12:00 la București
  r = await req('POST', '/admin/bookings', { phone: '0722000999', name: 'Ion Sincron', serviceId: 'svc-beard', barberId: 'barber-andrei', start, force: true, notify: false }, at);
  ok(r.status === 201, 'booking created at us');
  const bk = r.body;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  ok(r.status === 200 && r.body.sent === 0 && r.body.errors >= 1, 'without a registered customer Barberly refuses');
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.log.some((e) => e.state === 'error' && e.detail.includes('registered')), 'refusal reason shown in panel');

  // Legarea contului de client Barberly: parolă greșită, apoi „nu știu parola” cu cod, apoi intrare cu parola.
  r = await req('POST', '/admin/barberly/push/account', { action: 'login', password: 'gresita' }, at);
  ok(r.status === 400 && r.body.error === 'barberly_account_failed' && /Parola/.test(r.body.message), 'wrong password refused');
  r = await req('POST', '/admin/barberly/push/account', { action: 'reset', password: 'parola-bună' }, at);
  ok(r.status === 200 && r.body.codeSent && r.body.recipient === '+40747857517', 'reset code sent to salon phone');
  const reset = calls.find((c) => c.url === '/v1/accounts/password/reset');
  ok(reset && reset.body.newPassword === Buffer.from('parola-bună').toString('base64'), 'new password sent Base64');
  r = await req('POST', '/admin/barberly/push/account', { action: 'reset_confirm', code: '000000' }, at);
  ok(r.status === 400, 'wrong code refused');
  r = await req('POST', '/admin/barberly/push/account', { action: 'reset_confirm', code: '123456' }, at);
  ok(r.status === 200 && r.body.customerId === 'cust-1' && r.body.customerName === 'Florin T', 'account linked after reset');
  await req('POST', '/admin/barberly/push/account', { action: 'unlink' }, at);
  r = await req('POST', '/admin/barberly/push/account', { action: 'login', password: 'parola-bună' }, at);
  ok(r.status === 200 && r.body.customerId === 'cust-1', 'account linked with password');
  ok(!JSON.stringify(r.body).includes('parola'), 'password not returned');

  calls.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  ok(r.status === 200 && r.body.sent >= 1 && r.body.errors === 0, `run after linking retries the refused ones: ${JSON.stringify(r.body)}`);
  const post = calls.find((c) => c.method === 'POST' && c.url === '/v1/bookings' && c.body.note.includes('Ion Sincron'));
  ok(!!post, 'POST /v1/bookings sent');
  ok(post && post.body.teamMemberId === 'tm-andrei' && post.body.locationId === LOC && post.body.customer.phoneNumber === '+40747857517' && post.body.customer.customerId === 'cust-1', 'right barber, location, registered salon customer');
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(start)).split(':');
  ok(post && post.body.timeSlot.date === start.slice(0, 10) && post.body.timeSlot.startMinutesOfDay === +local[0] * 60 + +local[1], `local wall time ${JSON.stringify(post?.body.timeSlot)}`);
  ok(post && post.body.timeSlot.durationMinutes === Math.round((Date.parse(bk.end) - Date.parse(bk.start)) / 60000), 'duration from our booking');
  ok(post && !JSON.stringify(post.body).includes('0722000999'), 'client phone not sent to Barberly');

  // A doua rulare: nimic nou.
  calls.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  ok(r.body.sent === 0 && r.body.moved === 0 && !calls.some((c) => c.url.startsWith('/v1/bookings')), 'second run sends nothing');

  // Mutată la noi → mutată în Barberly (PUT pe același id).
  const later = new Date(Date.parse(start) + 3600_000).toISOString();
  r = await req('PATCH', `/admin/bookings/${bk.id}`, { start: later, force: true, notify: false }, at);
  ok(r.status === 200, 'moved at us');
  calls.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  const put = calls.find((c) => c.method === 'PUT');
  ok(r.body.moved === 1 && put && /^\/v1\/bookings\/bb-\d+$/.test(put.url), `moved in Barberly ${put?.url}`);

  // E-mailul Barberly pentru programarea trimisă de noi (client = numărul salonului) nu se copiază înapoi.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Aplicatia TAF', text: `Numire nouă: Aplicatia TAF\nCLIENT\nAplicatia TAF\n+40747857517\nCÂND\n${later.slice(0, 10)} 12:00\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  ok(r.status === 200 && r.body.result === 'ignored', `own booking e-mail ignored (${r.body?.result}: ${r.body?.detail})`);
  // O programare reală în Barberly a cuiva cu același număr (ex. proprietarul se programează singur), la altă oră: se copiază.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Florin Test', text: `Numire nouă: Florin Test\nCLIENT\nFlorin Test\n+40747857517\nCÂND\n${later.slice(0, 10)} 17:00\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  ok(r.status === 200 && r.body.result === 'created', `real booking with salon phone still copied (${r.body?.result}: ${r.body?.detail})`);
  const fromBarberly = r.body.bookingId;

  // Două servicii de tuns pe același rând (ex. tată + copil): ambele intră, al doilea ca serviciu adăugat, ora ține pentru amândouă.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Tata Copil', text: `Numire nouă: Tata Copil\nCLIENT\nTata Copil\n+40740000111\nCÂND\n${later.slice(0, 10)} 13:00\nSERVICII\nSkin Fade Haircut / Tuns Skin Fade, Kids Haircut / Tuns Copii (sub 7 ani)\nTotal\n125 lei\nCU\nFlorin` }, at);
  ok(r.status === 200 && r.body.result === 'created' && !r.body.detail, `two services on one line imported (${r.body?.result}: ${r.body?.detail})`);
  const twoId = r.body.bookingId;
  const list = (await req('GET', `/admin/bookings?from=${later.slice(0, 10)}T00:00:00Z&to=${later.slice(0, 10)}T23:59:59Z`, null, at)).body;
  const twoB = (Array.isArray(list) ? list : list?.bookings ?? []).find((x) => x.id === twoId);
  ok(twoB && (Date.parse(twoB.end) - Date.parse(twoB.start)) / 60000 === 60 && twoB.price === 125, `two services hold 60 min, 125 lei (${twoB?.start} → ${twoB?.end}, ${twoB?.price})`);
  ok(twoB?.extras?.length === 1 && twoB.extras[0].serviceId === 'svc-kids', `second service saved as extra ${JSON.stringify(twoB?.extras)}`);
  // Un rând necunoscut lângă total mare: intră, dar jurnalul arată atenționarea.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Doi Tunsori', text: `Numire nouă: Doi Tunsori\nCLIENT\nDoi Tunsori\n+40740000222\nCÂND\n${later.slice(0, 10)} 15:00\nSERVICII\nSkin Fade Haircut / Tuns Skin Fade\nTotal: 140 lei\nCU\nFlorin` }, at);
  ok(r.body.result === 'created' && /Atenție: în e-mail totalul e 140 lei/.test(r.body.detail), `warns when total is above services (${r.body.detail})`);

  // Venită din Barberly și mutată la noi: nu o putem muta noi acolo, deci apare în lista „De mutat de mână”.
  const moved2 = new Date(Date.parse(`${later.slice(0, 10)}T00:00:00Z`) + 86400_000 + 9 * 3600_000).toISOString().replace('.000Z', 'Z');
  r = await req('PATCH', `/admin/bookings/${fromBarberly}`, { start: moved2, force: true, notify: false }, at);
  ok(r.status === 200, 'Barberly booking moved at us');
  calls.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(!calls.some((c) => c.method === 'PUT' || (c.method === 'POST' && c.url === '/v1/bookings')), 'Barberly booking not pushed back');
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.manual?.length === 1 && r.body.manual[0].bookingId === fromBarberly && r.body.manual[0].startsAt === moved2, `listed to move by hand ${JSON.stringify(r.body.manual)}`);
  r = await req('POST', '/admin/barberly/push/manual-done', { bookingId: fromBarberly, startsAt: moved2 }, at);
  ok(r.status === 200 && r.body.manual.length === 0, '„Am mutat-o” removes it');

  // Mutată prea aproape de oră (Barberly refuză): ora nouă se ocupă cu o programare nouă, iar cea veche rămâne de anulat de mână.
  const later2 = new Date(Date.parse(later) + 3600_000).toISOString().replace('.000Z', 'Z');
  r = await req('PATCH', `/admin/bookings/${bk.id}`, { start: later2, force: true, notify: false }, at);
  tooLate = true;
  calls.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  tooLate = false;
  ok(r.body.moved === 1 && r.body.errors === 0 && calls.some((c) => c.method === 'POST' && c.url === '/v1/bookings'), `too late to change: new slot booked ${JSON.stringify(r.body)}`);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.log.some((e) => e.bookingId === bk.id && e.state === 'synced' && /Anuleaz/.test(e.detail)), 'panel says to cancel the old one by hand');
  calls.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  ok(r.body.moved === 0 && r.body.sent === 0, 'not sent again');

  // Anulată la noi → anulată în Barberly.
  r = await req('PATCH', `/admin/bookings/${bk.id}`, { status: 'cancelled' }, at);
  ok(r.body.status === 'cancelled', 'cancelled at us');
  calls.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  ok(r.body.cancelled === 1 && calls.some((c) => c.method === 'POST' && /\/cancel$/.test(c.url)), 'cancelled in Barberly');

  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.log.some((e) => e.bookingId === bk.id && e.state === 'cancelled'), 'panel log shows it');
  ok(!JSON.stringify(r.body).includes(KEY), 'key never returned to the panel');

  r = await req('PUT', '/admin/barberly/push', { key: null }, at);
  ok(r.body.hasKey === false && r.body.enabled === false, 'key removed, push off');
} finally {
  server.close();
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
