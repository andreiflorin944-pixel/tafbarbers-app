// Conectorul Claude (MCP + OAuth, mcp.ts). Rulează după test-api.mjs, pe `wrangler dev` local.
import { createHash, randomBytes } from 'node:crypto';
const O = 'http://127.0.0.1:8787';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const b64 = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ip = { 'CF-Connecting-IP': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
const CB = 'https://claude.ai/api/mcp/auth_callback';

let r = await fetch(`${O}/.well-known/oauth-protected-resource`);
let j = await r.json();
ok(r.status === 200 && j.resource === `${O}/mcp` && j.authorization_servers[0] === O, 'protected resource metadata');
j = await (await fetch(`${O}/.well-known/oauth-authorization-server`)).json();
ok(j.code_challenge_methods_supported[0] === 'S256' && j.registration_endpoint === `${O}/oauth/register`, 'auth server metadata');

r = await fetch(`${O}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}' });
ok(r.status === 401 && (r.headers.get('www-authenticate') ?? '').includes('resource_metadata='), 'mcp without token -> 401 + resource_metadata');

const reg = (uris) => fetch(`${O}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: uris }) });
r = await reg(['https://evil.example/cb']);
ok(r.status === 400, 'register with foreign redirect rejected');
r = await reg([CB]);
j = await r.json();
ok(r.status === 201 && j.client_id, 'register claude.ai client');
const clientId = j.client_id;

const verifier = b64(randomBytes(32));
const challenge = b64(createHash('sha256').update(verifier).digest());
const q = { response_type: 'code', client_id: clientId, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'panou' };
r = await fetch(`${O}/oauth/authorize?${new URLSearchParams(q)}`);
let html = await r.text();
ok(r.status === 200 && html.includes('Permite accesul') && r.headers.get('x-frame-options') === 'DENY', 'authorize page');
r = await fetch(`${O}/oauth/authorize?${new URLSearchParams({ ...q, redirect_uri: 'https://claude.ai/other' })}`);
ok(r.status === 400, 'authorize with unregistered redirect -> 400 page');

const post = (extra) => fetch(`${O}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...ip }, body: new URLSearchParams({ ...q, ...extra }) });
r = await post({ email: 'owner@taf.ro', password: 'gresita-gresita' });
html = await r.text();
ok(r.status === 400 && html.includes('Parola e greșită'), 'wrong password shows error');
r = await post({ email: 'owner@taf.ro', password: 'parola-lunga-1' });
const loc = new URL(r.headers.get('location') ?? 'http://x/');
ok(r.status === 302 && loc.origin + loc.pathname === CB && loc.searchParams.get('state') === 'xyz' && loc.searchParams.get('code'), 'login -> redirect with code');
const code = loc.searchParams.get('code');

const tok = (body) => fetch(`${O}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
r = await tok({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CB, code_verifier: 'gresit' + verifier });
ok(r.status === 400, 'wrong PKCE verifier rejected');
r = await tok({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CB, code_verifier: verifier });
ok(r.status === 400, 'code is single-use (burned by failed try)');

// Cod nou, schimb corect.
r = await post({ email: 'owner@taf.ro', password: 'parola-lunga-1' });
const code2 = new URL(r.headers.get('location')).searchParams.get('code');
r = await tok({ grant_type: 'authorization_code', code: code2, client_id: clientId, redirect_uri: CB, code_verifier: verifier });
j = await r.json();
ok(r.status === 200 && j.access_token && j.refresh_token && j.token_type === 'Bearer', 'token exchange');
let access = j.access_token;
const refresh = j.refresh_token;

const rpc = async (method, params, t = access, id = 1) => {
  const res = await fetch(`${O}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
let x = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
ok(x.status === 200 && x.body.result.protocolVersion === '2025-06-18' && x.body.result.instructions.includes('TAF Barbers'), 'initialize');
r = await fetch(`${O}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access}` }, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' });
ok(r.status === 202, 'notification -> 202');
x = await rpc('tools/list');
const names = x.body.result.tools.map((t) => t.name);
ok(names.includes('programari') && names.includes('campanie_trimite') && !names.some((n) => /refund|retur/.test(n)), `tools/list (${names.length}), no refund tool`);
ok(x.body.result.tools.find((t) => t.name === 'campanie_trimite').annotations.destructiveHint === true, 'send tool marked destructive');

const call = async (name, args = {}) => {
  const res = await rpc('tools/call', { name, arguments: args });
  const c = res.body.result;
  let data = null; try { data = JSON.parse(c.content[0].text); } catch {}
  return { isError: c.isError, text: c.content[0].text, data };
};
let t = await call('programari', { de_la: '2020-01-01', pana_la: '2030-12-31' });
ok(!t.isError && Array.isArray(t.data), `programari: ${t.data?.length}`);
t = await call('rezumat_salon');
ok(!t.isError && t.data && typeof t.data === 'object', 'rezumat_salon');
t = await call('raport', { tip: 'payments' });
ok(!t.isError, 'raport payments');
t = await call('stocuri');
ok(!t.isError && Array.isArray(t.data), 'stocuri');
t = await call('frizeri_si_servicii');
ok(!t.isError && t.data.servicii.length > 0, 'frizeri_si_servicii');
t = await call('cauta_client', { text: 'Test' });
ok(!t.isError && Array.isArray(t.data), 'cauta_client');
const cid = t.data?.[0]?.id;
if (cid) {
  t = await call('fisa_client', { client_id: cid });
  ok(!t.isError && t.data.fisa, 'fisa_client');
  t = await call('email_catre_client', { client_id: cid, subiect: 'Test', text: 'Salut!\n\nMulțumim.' });
  ok(!t.isError && t.data?.trimis === true, `email_catre_client: ${t.text.slice(0, 80)}`);
}
t = await call('citeste_panou', { cale: '/orders?status=open' });
ok(!t.isError, 'citeste_panou orders');
t = await call('citeste_panou', { cale: '/settings' });
ok(t.isError && t.text.includes('path_not_allowed'), 'citeste_panou /settings not allowed');
t = await call('citeste_panou', { cale: '/clients.csv' });
ok(t.isError, 'citeste_panou csv not allowed');
t = await call('campanie_previzualizare', { canal: 'push', filtru: { kind: 'all' } });
ok(!t.isError, 'campanie_previzualizare');
t = await call('campanie_creeaza_ciorna', { canal: 'push', titlu: 'Test Claude', text: 'Salut de la Claude' });
ok(!t.isError && t.data?.status === 'draft', `ciornă campanie: ${t.text.slice(0, 80)}`);
t = await call('campanie_trimite', { campanie_id: 'cmp_nu_exista' });
ok(t.isError, 'trimite campanie inexistentă -> eroare');
x = await rpc('tools/call', { name: 'nu_exista', arguments: {} });
ok(x.body.error?.code === -32602, 'unknown tool -> -32602');

// Reînnoire: cheia veche de acces nu mai merge, cea nouă da; cheia de reînnoire e de o singură folosință.
r = await tok({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId });
j = await r.json();
ok(r.status === 200 && j.access_token !== access, 'refresh ok');
x = await rpc('ping', {}, access);
ok(x.status === 401, 'old access revoked after refresh');
access = j.access_token;
x = await rpc('ping', {}, access);
ok(x.status === 200, 'new access works');
r = await tok({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId });
ok(r.status === 400, 'old refresh token rejected');

// „Ieși de pe celelalte dispozitive” din panou oprește și reînnoirea.
const panel = (await (await fetch(`${O}/v1/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...ip }, body: JSON.stringify({ email: 'owner@taf.ro', password: 'parola-lunga-1' }) })).json()).token;
r = await fetch(`${O}/v1/admin/me/logout-others`, { method: 'POST', headers: { Authorization: `Bearer ${panel}` } });
ok(r.status === 200, 'logout others from panel');
x = await rpc('ping', {}, access);
ok(x.status === 401, 'claude access cut by logout-others');
r = await tok({ grant_type: 'refresh_token', refresh_token: j.refresh_token, client_id: clientId });
ok(r.status === 400, 'refresh refused after logout-others');

// Cont de frizer (nu proprietar): nu poate da acces.
const staffEmail = `frizer${Date.now()}@taf.ro`;
r = await fetch(`${O}/v1/admin/admins`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${panel}` }, body: JSON.stringify({ email: staffEmail, password: 'parola-frizer-1', name: 'Frizer', role: 'barber' }) });
const staff = await r.json();
if (r.status < 300) {
  r = await post({ email: staffEmail, password: 'parola-frizer-1' });
  html = await r.text();
  ok(r.status === 400 && html.includes('Doar contul de proprietar'), 'barber account cannot authorize');
} else ok(false, `create staff ${r.status} ${JSON.stringify(staff)}`);

console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
process.exit(fails ? 1 : 0);
