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
// Ore ocupate în Barberly (pauză, alt client): { tm, date, from, to } în minute locale. POST peste ele → „already taken”.
const busy = [];
const accepted = [];
const closedDays = [];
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
    if (q.method === 'POST' && q.url === '/v1/bookings') {
      const t = body.timeSlot;
      if (busy.some((b) => b.tm === body.teamMemberId && b.date === t.date && b.from < t.startMinutesOfDay + t.durationMinutes && b.to > t.startMinutesOfDay))
        return send(400, { title: 'Bad Request', detail: 'Appointment time is already taken.' });
      const id = `bb-${++n}`;
      accepted.push({ id, ...body });
      return send(201, { id, status: 'Confirmed' });
    }
    // Zilele de lucru în Barberly: toate sunt „disponibile”, în afară de cele din `closedDays`.
    const av = q.url.match(/^\/v1\/locations\/[^/]+\/availability\/(\d+)\/(\d+)$/);
    if (q.method === 'POST' && av) {
      const [y, m] = [+av[1], +av[2]];
      const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return send(200, Array.from({ length: n }, (_, i) => {
        const date = `${y}-${String(m).padStart(2, '0')}-${String(i + 1).padStart(2, '0')}`;
        return { date, year: y, month: m, day: i + 1, dayOfWeek: 'Monday', isAvailable: !closedDays.includes(date), timeSlots: [] };
      }));
    }
    if (tooLate && /\/cancel$/.test(q.url)) return send(400, { title: 'Bad Request', detail: 'This booking can no longer be cancelled. The salon requires at least 12 ore notice.' });
    if (tooLate && q.method === 'PUT') return send(400, { title: 'Bad Request', detail: 'This booking can no longer be changed. The salon requires at least 12 ore notice.' });
    if (q.method === 'PUT' && q.url.startsWith('/v1/bookings/')) {
      const t = body.timeSlot;
      if (busy.some((b) => b.tm === body.teamMemberId && b.date === t.date && b.from < t.startMinutesOfDay + t.durationMinutes && b.to > t.startMinutesOfDay))
        return send(400, { title: 'Bad Request', detail: 'Appointment time is already taken.' });
      return send(200, { id: q.url.split('/')[3], status: 'Confirmed' });
    }
    if (q.method === 'POST' && /\/v1\/bookings\/[^/]+\/cancel$/.test(q.url)) {
      // Ora ocupată de această programare se eliberează în Barberly.
      const cid = q.url.split('/')[3];
      for (let i = busy.length - 1; i >= 0; i--) if (busy[i].id === cid) busy.splice(i, 1);
      return send(204);
    }
    send(404, { title: 'Not found' });
  });
});
await new Promise((r) => server.listen(8799, '127.0.0.1', r));

const lm = (iso) => { const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).split(':'); return +h * 60 + +m; };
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

  // Venită din Barberly și mutată la noi: pe a clientului n-o putem muta acolo, dar ora nouă se ține ocupată cu una de-a noastră,
  // iar ora veche apare în lista „De anulat de mână”.
  const fromStart = (await req('GET', `/admin/bookings?from=${later.slice(0, 10)}T00:00:00Z&to=${later.slice(0, 10)}T23:59:59Z`, null, at)).body;
  const origStart = (Array.isArray(fromStart) ? fromStart : fromStart?.bookings ?? []).find((x) => x.id === fromBarberly)?.start;
  const moved2 = new Date(Date.parse(`${later.slice(0, 10)}T00:00:00Z`) + 86400_000 + 9 * 3600_000).toISOString().replace('.000Z', 'Z');
  r = await req('PATCH', `/admin/bookings/${fromBarberly}`, { start: moved2, force: true, notify: false }, at);
  ok(r.status === 200, 'Barberly booking moved at us');
  calls.length = 0;
  accepted.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(!calls.some((c) => c.method === 'PUT'), 'client booking in Barberly not touched');
  const hold = accepted.find((a) => a.note.includes('Florin Test'));
  ok(hold && hold.timeSlot.startMinutesOfDay === lm(moved2), `new time held in Barberly ${JSON.stringify(hold?.timeSlot)}`);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.manual?.length === 1 && r.body.manual[0].bookingId === fromBarberly && r.body.manual[0].action === 'cancel_old' && r.body.manual[0].fromAt === origStart && r.body.manual[0].startsAt === moved2, `listed: cancel the old time by hand ${JSON.stringify(r.body.manual)}`);
  // Echipa anulează în Barberly ora veche: e-mailul de anulare NU anulează programarea la noi, iar rândul dispare singur.
  const ohm = `${String(Math.floor(lm(origStart) / 60)).padStart(2, '0')}:${String(lm(origStart) % 60).padStart(2, '0')}`;
  r = await req('POST', '/admin/barberly/paste', { subject: 'Programare anulată: Florin Test', text: `Programare anulată\nCLIENT\nFlorin Test\n+40747857517\nCÂND\n${later.slice(0, 10)} ${ohm}\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  ok(r.status === 200 && r.body.result === 'updated' && r.body.bookingId === fromBarberly, `old-time cancel e-mail keeps booking (${r.body?.result}: ${r.body?.detail})`);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(!r.body.manual?.length, 'list cleared by the cancel e-mail');
  // De acum e „a noastră”: mutată iar la noi, se mută și în Barberly (pe același id).
  const moved3 = new Date(Date.parse(moved2) + 3600_000).toISOString().replace('.000Z', 'Z');
  await req('PATCH', `/admin/bookings/${fromBarberly}`, { start: moved3, force: true, notify: false }, at);
  calls.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(calls.some((c) => c.method === 'PUT' && c.url === `/v1/bookings/${hold?.id}` && c.body.timeSlot.startMinutesOfDay === lm(moved3)), 'later moves go to Barberly by themselves');

  // Venită din Barberly și anulată la noi (ex. clientul din aplicație): rămâne de anulat de mână, până vine e-mailul de anulare.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Anul Lanoi', text: `Numire nouă: Anul Lanoi\nCLIENT\nAnul Lanoi\n+40740000777\nCÂND\n${later.slice(0, 10)} 18:00\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  const anul = r.body.bookingId;
  ok(r.body.result === 'created', `imported ${r.body.result} ${r.body.detail}`);
  r = await req('PATCH', `/admin/bookings/${anul}`, { status: 'cancelled' }, at);
  ok(r.body.status === 'cancelled', 'cancelled at us');
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.manual?.some((m) => m.bookingId === anul && m.action === 'cancel'), `listed: cancel in Barberly ${JSON.stringify(r.body.manual)}`);
  r = await req('POST', '/admin/barberly/paste', { subject: 'Programare anulată: Anul Lanoi', text: `Programare anulată\nCLIENT\nAnul Lanoi\n+40740000777\nCÂND\n${later.slice(0, 10)} 18:00\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  ok(r.body.result === 'cancelled' && r.body.bookingId === anul, `cancel e-mail recognised (${r.body.result}: ${r.body.detail})`);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(!r.body.manual?.some((m) => m.bookingId === anul), 'list cleared');

  // WALK-IN din Barberly (fără telefon): intră la noi ca „Client fără programare”, iar anularea lui îl anulează.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: WALK-IN', text: `Numire nouă: WALK-IN\nCLIENT\nWALK-IN\nCÂND\n${later.slice(0, 10)} 19:00\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  ok(r.body.result === 'created', `walk-in imported (${r.body.result}: ${r.body.detail})`);
  const wk = r.body.bookingId;
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: WALK-IN', text: `Programare anulată\nCLIENT\nWALK-IN\nCÂND\n${later.slice(0, 10)} 19:00\nSERVICII\nBarbă\nCU\nAndrei` }, at);
  ok(r.body.result === 'cancelled' && r.body.bookingId === wk, `walk-in cancel (${r.body.result}: ${r.body.detail})`);

  // Clientul are două programări în Barberly și o mută pe una: se mută cea din aceeași zi, nu se face una nouă.
  const dA = later.slice(0, 10);
  const dB = new Date(Date.parse(`${dA}T00:00:00Z`) + 2 * 86400_000).toISOString().slice(0, 10);
  const mk2 = (subj, d, hm) => ({ subject: subj, text: `${subj}\nCLIENT\nDoi Programari\n+40740000888\nCÂND\n${d} ${hm}\nSERVICII\nBarbă\nCU\nAndrei` });
  const pa = (await req('POST', '/admin/barberly/paste', mk2('Numire nouă: Doi Programari', dA, '16:30'), at)).body.bookingId;
  const pb = (await req('POST', '/admin/barberly/paste', mk2('Numire nouă: Doi Programari', dB, '16:30'), at)).body.bookingId;
  r = await req('POST', '/admin/barberly/paste', mk2('Numirea s-a schimbat: Doi Programari', dB, '17:30'), at);
  ok(r.body.result === 'updated' && r.body.bookingId === pb, `change with two bookings moves the same-day one (${r.body.result}: ${r.body.detail})`);
  for (const id of [pa, pb, wk]) await req('PATCH', `/admin/bookings/${id}`, { status: 'cancelled' }, at);

  // E-mail de modificare la ora la care programarea e deja la noi (mutată întâi la noi, apoi și în Barberly): nu se face dublură.
  r = await req('POST', '/admin/barberly/paste', { subject: `Numirea s-a schimbat: ${later.slice(0, 10)} 13:00 Tata Copil`, text: `Numirea s-a schimbat\nCLIENT\nTata Copil\n+40740000111\nCÂND\n${later.slice(0, 10)} 13:00\nSERVICII\nSkin Fade Haircut / Tuns Skin Fade, Kids Haircut / Tuns Copii (sub 7 ani)\nTotal\n125 lei\nCU\nFlorin` }, at);
  ok(r.status === 200 && r.body.result === 'updated' && r.body.bookingId === twoId, `change at same time keeps one booking (${r.body?.result}: ${r.body?.detail})`);
  // Programare nouă în Barberly pusă de mână pentru un client care are deja ora asta la noi: nu se dublează.
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Tata Copil', text: `Numire nouă: Tata Copil\nCLIENT\nTata Copil\n+40740000111\nCÂND\n${later.slice(0, 10)} 13:00\nSERVICII\nSkin Fade Haircut / Tuns Skin Fade\nCU\nFlorin` }, at);
  ok(r.status === 200 && r.body.result === 'duplicate' && r.body.bookingId === twoId, `new e-mail for an existing booking not duplicated (${r.body?.result}: ${r.body?.detail})`);
  const list2 = (await req('GET', `/admin/bookings?from=${later.slice(0, 10)}T00:00:00Z&to=${later.slice(0, 10)}T23:59:59Z`, null, at)).body;
  const tata = (Array.isArray(list2) ? list2 : list2?.bookings ?? []).filter((x) => x.status !== 'cancelled' && x.start === twoB?.start && x.barberId === twoB?.barberId);
  ok(tata.length === 1, `only one booking at that time (${tata.length})`);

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

  // Programare peste pauza din Barberly (primele 15 minute): se pune doar restul, ca bucată separată.
  const day2 = new Date(Date.now() + 6 * 864e5);
  while ([0, 6].includes(day2.getUTCDay())) day2.setUTCDate(day2.getUTCDate() + 1);
  const d2 = day2.toISOString().slice(0, 10);
  const s2 = `${d2}T10:15:00Z`;
  busy.push({ tm: 'tm-florin', date: d2, from: lm(s2) - 15, to: lm(s2) + 15 });
  r = await req('POST', '/admin/bookings', { phone: '0722000777', name: 'Ion Pauza', serviceId: 'svc-haircut-beard-classic', barberId: 'barber-florin', start: s2, force: true, notify: false }, at);
  ok(r.status === 201, 'booking over Barberly break created at us');
  const pz = r.body;
  const len = Math.round((Date.parse(pz.end) - Date.parse(pz.start)) / 60000);
  accepted.length = 0;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  const piece = accepted.find((a) => a.note.includes('Ion Pauza'));
  ok(r.body.errors === 0 && piece && piece.timeSlot.startMinutesOfDay === lm(s2) + 15 && piece.timeSlot.durationMinutes === len - 15, `only the free part sent ${JSON.stringify(piece?.timeSlot)} (${JSON.stringify(r.body)})`);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.log.some((e) => e.bookingId === pz.id && e.state === 'synced' && /15 min/.test(e.detail)), 'panel says 15 min were already busy in Barberly');

  // Toată ora ocupată în Barberly (ex. în afara programului de acolo): nu e eroare, e acoperită.
  const s3 = `${d2}T15:00:00Z`;
  busy.push({ tm: 'tm-florin', date: d2, from: lm(s3) - 60, to: lm(s3) + 120 });
  r = await req('POST', '/admin/bookings', { phone: '0722000666', name: 'Ion Seara', serviceId: 'svc-haircut-beard-classic', barberId: 'barber-florin', start: s3, force: true, notify: false }, at);
  const sr = r.body;
  r = await req('POST', '/admin/barberly/push/run', {}, at);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.log.some((e) => e.bookingId === sr.id && e.state === 'synced' && /Nu e nevoie/.test(e.detail)), 'fully busy in Barberly → covered, not an error');

  // Timp blocat la noi („Ocupat”) → ocupat și în Barberly; șters la noi → eliberat acolo.
  r = await req('POST', '/admin/blocks', { barberId: 'barber-andrei', kind: 'other', label: 'Ocupat', day: d2, start: '16:00', end: '16:30' }, at);
  ok(r.status === 201, 'block created');
  const blkId = r.body.block.id;
  accepted.length = 0;
  for (let i = 0; i < 6 && !accepted.some((a) => a.note.includes('Blocat') && a.timeSlot.date === d2 && a.timeSlot.startMinutesOfDay === 960); i++) await req('POST', '/admin/barberly/push/run', {}, at);
  const bp = accepted.find((a) => a.note.includes('Blocat') && a.timeSlot.date === d2 && a.timeSlot.startMinutesOfDay === 960);
  ok(bp && bp.teamMemberId === 'tm-andrei' && bp.timeSlot.durationMinutes === 30, `block sent to Barberly ${JSON.stringify(bp?.timeSlot)}`);
  r = await req('GET', '/admin/barberly/push', null, at);
  ok(r.body.log.some((e) => e.clientName === 'Timp blocat' && e.state === 'synced'), 'panel log shows the block');
  await req('DELETE', `/admin/blocks/${blkId}`, null, at);
  calls.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(calls.some((c) => c.url === `/v1/bookings/${bp?.id}/cancel`), 'deleted block freed in Barberly');
  // E-mailul Barberly pentru bucata pusă de noi (nu începe la ora programării) nu se copiază înapoi.
  const pieceHm = `${String(Math.floor((lm(s2) + 15) / 60)).padStart(2, '0')}:${String((lm(s2) + 15) % 60).padStart(2, '0')}`;
  r = await req('POST', '/admin/barberly/paste', { subject: 'Numire nouă: Aplicatia TAF', text: `Numire nouă: Aplicatia TAF\nCLIENT\nAplicatia TAF\n+40747857517\nCÂND\n${d2} ${pieceHm}\nSERVICII\nBarbă\nCU\nFlorin` }, at);
  ok(r.status === 200 && r.body.result === 'ignored', `piece e-mail ignored (${r.body?.result}: ${r.body?.detail})`);

  // Mai multe servicii (ex. Tuns copii + Barbă): toate ajung în Barberly, nu doar primul.
  r = await req('GET', '/admin/barberly/push', null, at);
  await req('PUT', '/admin/barberly/push', { services: { ...r.body.serviceMap, 'svc-kids': 'bs-other', 'svc-beard': 'bs-beard' } }, at);
  const s4 = `${d2}T08:00:00Z`;
  r = await req('POST', '/admin/bookings', { phone: '0722000555', name: 'Tata Copil', serviceId: 'svc-kids', extraServiceIds: ['svc-beard'], barberId: 'barber-florin', start: s4, force: true, notify: false }, at);
  ok(r.status === 201, `booking with two services created ${r.status} ${JSON.stringify(r.body?.extras)}`);
  const two = r.body;
  accepted.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  const tp = accepted.find((a) => a.note.includes('Tata Copil'));
  ok(tp && JSON.stringify(tp.serviceIds) === JSON.stringify(['bs-other', 'bs-beard']) && tp.timeSlot.durationMinutes === Math.round((Date.parse(two.end) - Date.parse(two.start)) / 60000), `all services sent ${JSON.stringify(tp?.serviceIds)} ${tp?.timeSlot.durationMinutes}`);
  // Serviciu scos la noi → retrimisă în Barberly (pe același id) doar cu ce a rămas.
  calls.length = 0;
  r = await req('DELETE', `/admin/bookings/${two.id}/extras/${two.extras[0].id}`, null, at);
  ok(r.status === 200, `extra removed ${r.status}`);
  await req('POST', '/admin/barberly/push/run', {}, at);
  const tput = calls.find((c) => c.method === 'PUT' && c.url === `/v1/bookings/${tp?.id}`);
  ok(tput && JSON.stringify(tput.body.serviceIds) === JSON.stringify(['bs-other']), `services updated in Barberly ${JSON.stringify(tput?.body.serviceIds)}`);

  // Client (aplicație, site) pe o oră luată deja în Barberly de un client încă necopiat la noi (e-mailul vine cu întârziere):
  // programarea NU se face, clientul primește „ora nu mai e liberă”. Pe o oră liberă: se pune în Barberly pe loc.
  const ipc = { 'CF-Connecting-IP': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  const phoneC = '0737' + String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
  const reqc = async (method, path, body, token) => {
    const x = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...ipc, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await x.json(); } catch {}
    return { status: x.status, body: j };
  };
  r = await reqc('POST', '/auth/otp', { phone: phoneC, email: `rasa${phoneC}@test.ro`, channel: 'email' });
  r = await reqc('POST', '/auth/verify', { phone: phoneC, code: r.body?.devCode, name: 'Client Site', email: `rasa${phoneC}@test.ro`, acceptTerms: true });
  const ct = r.body?.token;
  ok(!!ct, 'client registered');
  let cslots = [];
  let cday = '';
  for (let i = 6; i < 20 && cslots.length < 4; i++) {
    cday = new Date(Date.now() + i * 864e5).toISOString().slice(0, 10);
    r = await reqc('GET', `/availability?serviceId=svc-beard&barberId=barber-andrei&day=${cday}`);
    if (r.status === 200 && r.body.length > 4) cslots = r.body;
  }
  ok(cslots.length > 4, 'client: day with free slots');
  const cs = cslots[1].start;
  busy.push({ tm: 'tm-andrei', date: cday, from: lm(cs), to: lm(cs) + 30 });
  calls.length = 0;
  r = await reqc('POST', '/bookings', { serviceId: 'svc-beard', barberId: 'barber-andrei', start: cs }, ct);
  ok(r.status === 409 && r.body?.error === 'slot_unavailable', `client refused when Barberly already has someone ${r.status} ${JSON.stringify(r.body)}`);
  ok(calls.some((c) => c.method === 'POST' && c.url === '/v1/bookings'), 'Barberly asked right away, not after 5 minutes');
  r = await req('GET', `/admin/bookings?from=${cday}T00:00:00Z&to=${cday}T23:59:59Z`, null, at);
  ok(!JSON.stringify(r.body ?? '').includes('Client Site'), 'refused booking not kept');
  r = await reqc('GET', `/availability?serviceId=svc-beard&barberId=barber-andrei&day=${cday}`);
  ok(!r.body.some((x) => x.start === cs), 'slot refused by Barberly hidden from clients for a while (no endless „just taken”)');
  r = await req('GET', `/admin/bookings?from=${cday}T00:00:00Z&to=${cday}T23:59:59Z`, null, at);
  ok(r.status === 200, 'panel still works');
  // Ziua închisă în Barberly (ex. prea departe pentru Barberly) și fără programări venite de acolo: nu e alt client, programarea se face.
  let fday = '';
  let fslots = [];
  for (let i = 24; i > 14 && fslots.length < 2; i--) {
    fday = new Date(Date.now() + i * 864e5).toISOString().slice(0, 10);
    r = await reqc('GET', `/availability?serviceId=svc-beard&barberId=barber-andrei&day=${fday}`);
    if (r.status === 200 && r.body.length > 2) fslots = r.body;
  }
  busy.push({ tm: 'tm-andrei', date: fday, from: 0, to: 24 * 60 });
  closedDays.push(fday);
  r = await reqc('POST', '/bookings', { serviceId: 'svc-beard', barberId: 'barber-andrei', start: fslots[1].start }, ct);
  ok(r.status === 201, `closed day in Barberly: booking kept ${r.status} ${JSON.stringify(r.body)} ${fday}`);
  if (r.status === 201) await reqc('POST', `/bookings/${r.body.id}/cancel`, {}, ct);
  closedDays.length = 0;
  busy.length = 0;
  // Oră liberă și în Barberly: pusă acolo pe loc, cron-ul n-o mai trimite.
  accepted.length = 0;
  const cs2 = cslots[3].start;
  r = await reqc('POST', '/bookings', { serviceId: 'svc-beard', barberId: 'barber-andrei', start: cs2 }, ct);
  ok(r.status === 201, `client booking on free slot ${r.status}`);
  ok(accepted.some((a) => a.note.includes('Client Site')), 'sent to Barberly immediately');
  const before = accepted.length;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(accepted.filter((a) => a.note.includes('Client Site')).length === 1 && accepted.length >= before, 'cron does not send it again');
  const cb = (await reqc('GET', '/me/bookings', null, ct)).body;
  const mine = (Array.isArray(cb) ? cb : cb?.bookings ?? []).find((b) => b.start === cs2 && b.status === 'confirmed');
  const bid = accepted.find((a) => a.note.includes('Client Site'))?.id;
  ok(!!mine && !!bid, `client booking found ${!!mine} ${bid}`);
  // Clientul își mută singur programarea pe o oră luată deja în Barberly: mutarea NU se face.
  const cs3 = cslots[2].start;
  busy.push({ tm: 'tm-andrei', date: cday, from: lm(cs3), to: lm(cs3) + 30 });
  r = await reqc('POST', `/bookings/${mine?.id}/move`, { start: cs3 }, ct);
  ok(r.status === 409 && r.body?.error === 'slot_unavailable', `client move onto Barberly client refused ${r.status} ${JSON.stringify(r.body)}`);
  r = await reqc('GET', '/me/bookings', null, ct);
  ok(JSON.stringify(r.body).includes(cs2), 'booking stays at the old time');
  busy.length = 0;
  r = await reqc('GET', `/availability?serviceId=svc-beard&barberId=barber-andrei&day=${cday}`);
  ok(!r.body.some((x) => x.start === cs3), 'time refused by Barberly on move also hidden from clients');
  // Pe o oră liberă și în Barberly: mutată acolo pe loc (același id), cron-ul nu mai are ce face.
  const cs4 = cslots[4].start;
  calls.length = 0;
  r = await reqc('POST', `/bookings/${mine?.id}/move`, { start: cs4 }, ct);
  ok(r.status === 200, `client move on free slot ${r.status} ${JSON.stringify(r.body)}`);
  const mput = calls.find((c) => c.method === 'PUT' && c.url === `/v1/bookings/${bid}`);
  ok(mput && mput.body.timeSlot.startMinutesOfDay === lm(cs4), `moved in Barberly right away ${JSON.stringify(mput?.body.timeSlot)}`);
  calls.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(!calls.some((c) => c.url === `/v1/bookings/${bid}` || (c.method === 'POST' && c.url === '/v1/bookings' && c.body.note.includes('Client Site'))), 'cron does not move it again');

  // Clientul anulează și reface aceeași oră: noua programare găsește ora ocupată de cea veche, încă neanulată în Barberly.
  // Anularea se face ÎNTÂI, iar programarea „acoperită” se retrimite când ora se eliberează (18 dec: Nepes, apoi un client Barberly peste el).
  const T = `${cday}T13:00:00Z`;
  r = await req('POST', '/admin/bookings', { phone: '0722000444', name: 'Vechi Anulat', serviceId: 'svc-beard', barberId: 'barber-andrei', start: T, force: true, notify: false }, at);
  const oldB = r.body;
  accepted.length = 0;
  await req('POST', '/admin/barberly/push/run', {}, at);
  const oldId = accepted.find((a) => a.note.includes('Vechi Anulat'))?.id;
  ok(!!oldId, 'old booking placed in Barberly');
  busy.push({ tm: 'tm-andrei', date: cday, from: lm(T), to: lm(T) + 30, id: oldId });
  r = await req('POST', '/admin/bookings', { phone: '0722000333', name: 'Nou Acoperit', serviceId: 'svc-beard', barberId: 'barber-andrei', start: T, force: true, notify: false }, at);
  const newB = r.body;
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(!accepted.some((a) => a.note.includes('Nou Acoperit')), 'new one covered while the old one is still in Barberly');
  r = await req('PATCH', `/admin/bookings/${oldB.id}`, { status: 'cancelled' }, at);
  ok(r.body.status === 'cancelled', 'old one cancelled at us');
  await req('POST', '/admin/barberly/push/run', {}, at);
  ok(!busy.some((b) => b.id === oldId), 'old one freed in Barberly');
  ok(accepted.some((a) => a.note.includes('Nou Acoperit')), 'new one placed in Barberly in the same run, slot not left free');
  r = await req('PATCH', `/admin/bookings/${newB.id}`, { status: 'cancelled' }, at);
  await req('POST', '/admin/barberly/push/run', {}, at);

  r = await req('PUT', '/admin/barberly/push', { key: null }, at);
  ok(r.body.hasKey === false && r.body.enabled === false, 'key removed, push off');
} finally {
  server.close();
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
