// Campanii: „Anunț informativ” (audience=all) ajunge la toți cei cu aplicația; cele obișnuite doar la cei cu ofertele bifate.
// Plus: o campanie programată se poate șterge, una trimisă nu. Rulează după test-api.mjs, pe `wrangler dev` local.
const B = 'http://127.0.0.1:8787/v1';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, extra = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...extra, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
const ip = () => ({ 'CF-Connecting-IP': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
async function appClient(name, email = `aud${rnd()}@test.ro`) {
  const phone = '0738' + rnd();
  const h = ip();
  let r = await req('POST', '/auth/otp', { phone, email, channel: 'email' }, null, h);
  r = await req('POST', '/auth/verify', { phone, code: r.body?.devCode, name, email, acceptTerms: true }, null, h);
  return r.body.token;
}
const at = (await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' })).body.token;
ok(!!at, 'admin login');

const before = (await req('GET', '/admin/campaigns/audience', null, at)).body;
const noMk = await appClient('Fara Oferte');
const tokA = `ExponentPushToken[aud-${rnd()}]`;
await req('POST', '/push-tokens', { token: tokA, platform: 'ios' }, noMk);
let r = await req('GET', '/admin/campaigns/audience', null, at);
ok(r.body.pushAll === before.pushAll + 1 && r.body.push === before.push, `pushAll counts app users without offers ${JSON.stringify(r.body)}`);

const logFor = async (id) => (await req('GET', '/admin/messages', null, at)).body.filter((m) => m.campaign_id === id || m.campaignId === id).map((m) => m.recipient);

r = await req('POST', '/admin/campaigns', { channel: 'push', title: 'Oferta', body: 'Reducere', sendNow: true }, at);
const mk = r.body.id;
r = await req('POST', '/admin/campaigns', { channel: 'push', title: 'Program sarbatori', body: '25-27 inchis', sendNow: true, audience: 'all' }, at);
const all = r.body.id;
await new Promise((x) => setTimeout(x, 1500));
const list = (await req('GET', '/admin/campaigns', null, at)).body;
ok(list.find((c) => c.id === all)?.audience === 'all' && list.find((c) => c.id === mk)?.audience === 'marketing', 'audience saved');
const raw = (await req('GET', '/admin/messages', null, at)).body;
const sentTo = (id) => raw.filter((m) => m.campaign_id === id).map((m) => m.recipient);
ok(sentTo(all).includes(tokA), `informative push reached client without offers (${sentTo(all).length})`);
ok(!sentTo(mk).includes(tokA), 'marketing push skipped client without offers');

// e-mail cu audience=all rămâne doar pentru cei cu ofertele bifate
r = await req('POST', '/admin/campaigns', { channel: 'email', title: 'X', body: 'Y', scheduledAt: new Date(Date.now() + 864e5).toISOString(), audience: 'all' }, at);
const em = r.body.id;
ok((await req('GET', '/admin/campaigns', null, at)).body.find((c) => c.id === em)?.audience === 'marketing', 'email cannot be sent to all');
r = await req('DELETE', `/admin/campaigns/${em}`, null, at); ok(r.status === 200, 'scheduled campaign deleted');
ok(!(await req('GET', '/admin/campaigns', null, at)).body.some((c) => c.id === em), 'deleted campaign gone');
r = await req('DELETE', `/admin/campaigns/${all}`, null, at); ok(r.status === 409, 'sent campaign cannot be deleted');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
