// Ștergerea doar a unei părți dintr-un bloc din program: doar o zi dintr-un bloc recurent, doar la un frizer dintr-un bloc „Toți frizerii”.
// Rulează după test-api.mjs (folosește contul de proprietar creat acolo), pe `wrangler dev` local.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

let r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
ok(r.status === 200, 'admin login');
const at = r.body.token;
r = await req('GET', '/admin/barbers', null, at);
for (const b of r.body.slice(0, 2)) if (!b.active) await req('PATCH', `/admin/barbers/${b.id}`, { active: true }, at);
r = await req('GET', '/admin/barbers', null, at);
const team = r.body.filter((b) => b.active).map((b) => b.id);
ok(team.length >= 2, `at least 2 active barbers (${team.length})`);

// Resturi de la o rulare oprită la jumătate.
for (const b of (await req('GET', '/admin/blocks', null, at)).body) if (b.kind === 'members' && b.start === '05:00') await req('DELETE', `/admin/blocks/${b.id}`, null, at);

// Bloc „Doar membri” pentru toți, în fiecare zi, ora 05:00–05:30 (în afara programului, ca să nu încurce alte teste).
const from = day(2), to = day(15);
r = await req('POST', '/admin/blocks', { barberId: null, kind: 'members', repeat: true, weekdays: [0, 1, 2, 3, 4, 5, 6], fromDay: from, untilDay: day(30), start: '05:00', end: '05:30' }, at);
ok(r.status === 201, `block created ${r.status}`);
const id = r.body.block.id;
const occ = async () => (await req('GET', `/admin/blocks/occurrences?from=${from}&to=${to}`, null, at)).body.filter((o) => o.start.includes('T03:') || o.start.includes('T04:')).filter((o) => o.kind === 'members');
let o = await occ();
ok(o.filter((x) => x.blockId === id).length === 14, `14 occurrences for all (${o.length})`);

// Doar ziua de peste 3 zile, la toți.
const d3 = day(3);
r = await req('POST', `/admin/blocks/${id}/remove`, { day: d3 }, at);
ok(r.status === 200, 'remove one day');
o = await occ();
ok(!o.some((x) => x.day === d3) && o.filter((x) => x.blockId === id).length === 13, 'that day is gone, the other 13 stay');
r = await req('GET', '/admin/blocks', null, at);
ok(r.body.find((b) => b.id === id)?.skipDays?.includes(d3), 'list shows the skipped day');

// Doar ziua de peste 5 zile, doar la primul frizer: blocul se împarte pe frizeri.
const d5 = day(5);
r = await req('POST', `/admin/blocks/${id}/remove`, { day: d5, barberId: team[0] }, at);
ok(r.status === 200, 'remove one day for one barber');
o = await occ();
ok(!o.some((x) => x.blockId === id), 'the all-barbers block was split');
ok(!o.some((x) => x.day === d5 && x.barberId === team[0]) && o.some((x) => x.day === d5 && x.barberId === team[1]), 'gone only for barber 1 on that day');
ok(!o.some((x) => x.day === d3), 'earlier skipped day stays skipped after the split');
ok(o.filter((x) => x.barberId === team[0]).length === 12 && o.filter((x) => x.barberId === team[1]).length === 13, 'other days kept for both barbers');

// Toate săptămânile, doar la al doilea frizer.
const b2 = o.find((x) => x.barberId === team[1]).blockId;
r = await req('POST', `/admin/blocks/${b2}/remove`, { barberId: team[1] }, at);
ok(r.status === 200, 'remove all weeks for barber 2');
o = await occ();
ok(!o.some((x) => x.barberId === team[1]) && o.some((x) => x.barberId === team[0]), 'barber 2 has none, barber 1 still has his');

// Curățenie.
for (const b of new Set(o.map((x) => x.blockId))) await req('DELETE', `/admin/blocks/${b}`, null, at);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
