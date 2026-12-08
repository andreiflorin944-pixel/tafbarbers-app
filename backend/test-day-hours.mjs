// Program pe zile (panou → Pauze, ore speciale și concedii): o duminică lucrătoare doar pentru un frizer, zi liberă, revenire. Rulează după test-api.mjs.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
async function req(method, path, body, token) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
const at = r.body.token;
// next Sunday at least 3 days ahead
const d0 = new Date(Date.now() + 3 * 86400000); while (d0.getUTCDay() !== 0) d0.setUTCDate(d0.getUTCDate() + 1);
const sun = d0.toISOString().slice(0, 10);
r = await req('GET', '/barbers'); const [b1, b2] = r.body.map((x) => x.id);
r = await req('GET', `/availability?serviceId=svc-classic&day=${sun}`); ok(r.status === 200 && r.body.length === 0, `sunday closed: ${r.body?.length}`);
r = await req('GET', '/business'); ok(!(r.body.openDays ?? []).includes(sun), 'openDays empty');
r = await req('PUT', `/admin/barbers/${b1}/day/${sun}`, { hours: [{ start: 600, end: 960 }] }, at); ok(r.status === 200, `set sunday ${r.status} ${JSON.stringify(r.body)}`);
r = await req('GET', `/availability?serviceId=svc-classic&day=${sun}`); ok(r.body.length > 0 && r.body.every((s) => s.barberId === b1), `sunday open only b1: ${r.body.length}`);
const loc = new Intl.DateTimeFormat('ro-RO', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit' });
ok(loc.format(new Date(r.body[0].start)) === '10:00', 'first 10:00 ' + loc.format(new Date(r.body[0].start)));
ok(new Date(r.body.at(-1).end) <= new Date(new Date(r.body[0].start).getTime() + 6 * 3600000), 'last ends by 16:00');
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${b2}&day=${sun}`); ok(r.body.length === 0, 'b2 still closed');
r = await req('GET', '/business'); ok(r.body.openDays.includes(sun), 'openDays has sunday');
r = await req('GET', '/admin/barbers', null, at); ok(r.body.find((x) => x.id === b1).dayHours.some((d) => d.day === sun), 'admin barbers dayHours');
// day off on a weekday
const mon = new Date(d0.getTime() + 2 * 86400000).toISOString().slice(0, 10);
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${b2}&day=${mon}`); const before = r.body.length; ok(before > 0, 'monday open');
r = await req('PUT', `/admin/barbers/${b2}/day/${mon}`, { off: true }, at); ok(r.status === 200, 'monday off');
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${b2}&day=${mon}`); ok(r.body.length === 0, 'monday off -> no slots');
r = await req('PUT', `/admin/barbers/${b2}/day/${mon}`, { reset: true }, at);
r = await req('GET', `/availability?serviceId=svc-classic&barberId=${b2}&day=${mon}`); ok(r.body.length === before, 'reset -> usual');
r = await req('PUT', `/admin/barbers/${b2}/day/${mon}`, { hours: [{ start: 600, end: 700 }, { start: 650, end: 800 }] }, at); ok(r.status === 400, 'overlap rejected');
r = await req('PUT', `/admin/barbers/${b2}/day/${mon}`, { hours: [] }, at); ok(r.status === 400, 'empty rejected');
// booking on sunday works for a client? book via admin
r = await req('GET', `/availability?serviceId=svc-classic&day=${sun}`);
const slot = r.body[1];
r = await req('POST', '/admin/bookings', { serviceId: 'svc-classic', barberId: b1, start: slot.start, name: 'Test Duminica', phone: '0740111222' }, at);
ok(r.status === 201 || r.status === 200, `book sunday ${r.status} ${JSON.stringify(r.body).slice(0,120)}`);
r = await req('PUT', `/admin/barbers/${b1}/day/${sun}`, { off: true }, at); ok(r.body.affected?.length === 1, `affected on off: ${r.body.affected?.length}`);
await req('PUT', `/admin/barbers/${b1}/day/${sun}`, { reset: true }, at);
console.log(fails ? `${fails} FAILED` : 'ALL OK');
