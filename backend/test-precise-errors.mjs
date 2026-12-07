// Mesaje de eroare precise (cererea lui florin, 5 dec 2026): serverul spune exact ce e greșit, cu amănunte (minute, încercări, secunde).
// Rulează pe `npm run dev`, cu DEV_OTP=1 și ADMIN_SETUP_KEY în .dev.vars.
const B = 'http://127.0.0.1:8787';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
async function req(method, path, body, token, headers = {}) {
  const r = await fetch(B + '/v1' + path, { method, headers: { 'Content-Type': 'application/json', ...headers, ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const rnd = () => String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
const ip = () => ({ 'CF-Connecting-IP': `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });

let r = await req('POST', '/admin/setup', { setupKey: 'local-setup-key-123', email: 'owner@taf.ro', password: 'parola-lunga-1' });
r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: 'parola-lunga-1' });
const at = r.body.token;
ok(!!at, 'owner login');
await req('PUT', '/admin/captcha', { siteKey: '', secret: null, enforce: false }, at);
await req('PUT', '/admin/automations/switch', { key: 'otpSms', enabled: true }, at);

// --- Echipa (panou) ---
r = await req('POST', '/admin/login', { email: `nimeni${rnd()}@taf.ro`, password: 'ceva-ceva-1' }, null, ip());
ok(r.status === 404 && r.body.error === 'no_staff_account', 'panou: e-mail fără cont -> no_staff_account');
r = await req('POST', '/admin/login', { email: 'nu-e-mail', password: 'ceva-ceva-1' }, null, ip());
ok(r.status === 400 && r.body.error === 'invalid_email', 'panou: e-mail scris greșit -> invalid_email');
r = await req('POST', '/admin/login', { email: 'owner@taf.ro', password: '' }, null, ip());
ok(r.status === 400 && r.body.error === 'password_required', 'panou: parolă necompletată -> password_required');
const sEmail = `frizer${rnd()}@taf.ro`;
r = await req('POST', '/admin/admins', { email: sEmail, name: 'Test', password: 'parola-frizer-1', role: 'barber' }, at);
const staffOk = r.status === 200 || r.status === 201;
if (staffOk) {
  const h = ip();
  r = await req('POST', '/admin/login', { email: sEmail, password: 'gresita-123' }, null, h);
  ok(r.status === 401 && r.body.error === 'password_incorrect' && r.body.attemptsLeft === 4, `panou: parolă greșită -> password_incorrect, mai are ${r.body.attemptsLeft}`);
  for (let i = 0; i < 3; i++) r = await req('POST', '/admin/login', { email: sEmail, password: 'gresita-123' }, null, h);
  ok(r.body.attemptsLeft === 1, 'panou: după 4 greșeli mai are 1 încercare');
  r = await req('POST', '/admin/login', { email: sEmail, password: 'gresita-123' }, null, h);
  ok(r.status === 429 && r.body.error === 'login_locked' && r.body.minutes === 15, `panou: a 5-a greșeală blochează (${r.body.minutes} min)`);
  r = await req('POST', '/admin/login', { email: sEmail, password: 'parola-frizer-1' }, null, h);
  ok(r.status === 429 && r.body.error === 'login_locked' && r.body.minutes >= 14, 'panou: blocat chiar cu parola bună, spune minutele');
} else console.log('SKIP cont frizer (status ' + r.status + ')');

// --- Client ---
const phone = '0745' + rnd();
const email = `ana${rnd()}@test.ro`;
r = await req('POST', '/auth/otp', { phone, channel: 'sms' }, null, ip());
const code = r.body.devCode;
r = await req('POST', '/auth/otp', { phone, channel: 'sms' }, null, ip());
ok(r.status === 429 && r.body.error === 'code_wait' && r.body.seconds > 0 && r.body.seconds <= 45, `cod cerut iar imediat -> code_wait (${r.body.seconds} s)`);
r = await req('POST', '/auth/verify', { phone, code: '12ab', name: 'Ana', acceptTerms: true, email }, null, ip());
ok(r.status === 400 && r.body.error === 'code_format', 'cod cu litere / prea scurt -> code_format');
r = await req('POST', '/auth/verify', { phone, code: code === '000000' ? '111111' : '000000', name: 'Ana', acceptTerms: true, email }, null, ip());
ok(r.status === 400 && r.body.error === 'wrong_code' && r.body.attemptsLeft === 7, `cod greșit -> wrong_code, mai are ${r.body.attemptsLeft}`);
r = await req('POST', '/auth/verify', { phone, code: ` ${code.slice(0, 3)} ${code.slice(3)} `, name: 'Ana', acceptTerms: true, email }, null, ip());
ok(!!r.body.token, 'cod bun cu spații -> intră');
const tok = r.body.token;
r = await req('POST', '/auth/verify', { phone, code, name: 'Ana', acceptTerms: true, email }, null, ip());
ok(r.status === 400 && r.body.error === 'code_not_found', 'cod deja folosit -> code_not_found');

r = await req('POST', '/auth/password/login', { identifier: 'nu-e-mail@', password: 'x' }, null, ip());
ok(r.status === 400 && r.body.error === 'invalid_identifier', 'parolă: identificator greșit -> invalid_identifier');
r = await req('POST', '/auth/password/login', { identifier: `nimeni${rnd()}@test.ro`, password: 'parola-1234' }, null, ip());
ok(r.status === 404 && r.body.error === 'no_account_email', 'parolă: e-mail fără cont -> no_account_email');
r = await req('POST', '/auth/password/login', { identifier: '0799' + rnd(), password: 'parola-1234' }, null, ip());
ok(r.status === 404 && r.body.error === 'no_account_phone', 'parolă: telefon fără cont -> no_account_phone');
r = await req('POST', '/auth/password/login', { identifier: email, password: 'parola-1234' }, null, ip());
ok(r.status === 400 && r.body.error === 'no_password', 'parolă: cont fără parolă -> no_password');
r = await req('POST', '/me/password', { password: 'parola-buna-1' }, tok);
ok(r.status === 200, 'clientul își pune parolă');
const h2 = ip();
r = await req('POST', '/auth/password/login', { identifier: email, password: '' }, null, h2);
ok(r.status === 400 && r.body.error === 'password_required', 'parolă necompletată -> password_required');
r = await req('POST', '/auth/password/login', { identifier: email, password: 'gresita-123' }, null, h2);
ok(r.status === 401 && r.body.error === 'password_incorrect' && r.body.attemptsLeft === 4, `parolă greșită -> password_incorrect, mai are ${r.body.attemptsLeft}`);
r = await req('POST', '/auth/password/login', { identifier: phone, password: 'parola-buna-1' }, null, h2);
ok(r.status === 200 && !!r.body.token, 'parola bună (cu telefonul) -> intră');
r = await req('POST', '/me/password', { password: 'parola-noua-22', current: 'nu-e-asta-1' }, tok);
ok(r.status === 400 && r.body.error === 'wrong_password', 'schimbare: parola actuală greșită -> wrong_password');

r = await req('POST', '/auth/password/reset', { identifier: `nimeni${rnd()}@test.ro`, code: '123456', password: 'parola-noua-1' }, null, ip());
ok(r.status === 404 && r.body.error === 'no_account_email', 'resetare pe e-mail fără cont -> no_account_email');

console.log(fails ? `\n${fails} FAIL` : '\nTOATE AU TRECUT');
process.exit(fails ? 1 : 0);
