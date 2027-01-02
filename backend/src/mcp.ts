import { Hono, type Context } from 'hono';
import { randomToken, sha256, verifyPassword } from './auth';
import { clearFailures, failWrongPassword, loginKeys, recordFailure, throwIfLocked } from './clientPassword';
import { sendBrandEmail } from './emailLayout';
import { HttpError, type AppEnv, type Env } from './env';
import { addDays, iso, localDay, localToUtc } from './time';

// Conectorul Claude pentru administrare (cererea lui florin, 1 ian 2027): florin adaugă în Claude (web, telefon, desktop)
// conectorul „TAF Barbers”, intră o dată cu contul lui de proprietar din panou, iar apoi îl întreabă pe Claude de programări,
// încasări, stocuri, clienți și campanii. Nu e nevoie de cheie API: Claude folosește abonamentul lui florin.
//
// - Protocolul: MCP (Model Context Protocol) pe HTTP, fără stare pe server: POST /mcp cu JSON-RPC, răspuns JSON.
// - Intrarea: OAuth 2.1 cu PKCE (S256) și înregistrare automată a aplicației (RFC 7591), cum cere Claude pentru conectori.
//   Doar contul de proprietar (org_admin) poate da acces. Adresele de întoarcere permise: doar Claude (claude.ai / claude.com)
//   și calculatorul propriu (localhost, pentru Claude Code), ca un link fals să nu poată trimite accesul în altă parte.
// - Cheia primită de Claude e o sesiune de echipă obișnuită (30 de zile, se prelungește la folosire): uneltele citesc prin
//   aceleași rute ca panoul (/v1/admin/...), deci aceleași drepturi și aceleași verificări. „Ieși de pe celelalte
//   dispozitive” din panou scoate și Claude.
// - Uneltele care schimbă ceva (campanie, e-mail, ieșire din stoc) sunt marcate ca atare: Claude cere voie înainte de fiecare.
//   Returnările de bani NU există aici (regula lui florin: doar el returnează, din panou).

type Inner = (req: Request, env: Env, ctx: Context<AppEnv>['executionCtx']) => Response | Promise<Response>;

const CODE_TTL_MS = 10 * 60_000;
const REFRESH_DAYS = 90;
const ACCESS_DAYS = 30;
const DAY = 86_400_000;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const origin = (c: Context) => new URL(c.req.url).origin;
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** Doar Claude și calculatorul propriu pot primi codul de acces. */
export function allowedRedirect(u: string): boolean {
  let x: URL;
  try {
    x = new URL(u);
  } catch {
    return false;
  }
  if (x.hash) return false;
  if (x.protocol === 'http:') return x.hostname === 'localhost' || x.hostname === '127.0.0.1';
  if (x.protocol !== 'https:') return false;
  const h = x.hostname.toLowerCase();
  return h === 'claude.ai' || h === 'claude.com' || h.endsWith('.claude.ai') || h.endsWith('.claude.com');
}

async function s256(verifier: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const oauthError = (c: Context, error: string, description: string, status: 400 | 401 = 400) =>
  c.json({ error, error_description: description }, status, { 'Cache-Control': 'no-store' });

async function getClient(env: Env, id: string) {
  const r = await env.DB.prepare('SELECT id, name, redirect_uris FROM oauth_clients WHERE id = ?').bind(id).first<{ id: string; name: string; redirect_uris: string }>();
  if (!r) return null;
  return { id: r.id, name: r.name, redirectUris: JSON.parse(r.redirect_uris) as string[] };
}

/** O sesiune de echipă nouă pentru Claude, plus cheia de reînnoire care o înlocuiește mai târziu. */
async function issueTokens(env: Env, clientId: string, adminId: string) {
  const access = randomToken();
  const refresh = randomToken();
  const accessHash = await sha256(access);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token_hash, kind, subject_id, expires_at) VALUES (?, ?, ?, ?)').bind(accessHash, 'admin', adminId, iso(new Date(now + ACCESS_DAYS * DAY))),
    env.DB.prepare('INSERT INTO oauth_refresh (token_hash, client_id, admin_id, access_hash, expires_at) VALUES (?, ?, ?, ?, ?)').bind(
      await sha256(refresh),
      clientId,
      adminId,
      accessHash,
      iso(new Date(now + REFRESH_DAYS * DAY)),
    ),
  ]);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_DAYS * 86_400, refresh_token: refresh, scope: 'panou' };
}

async function ownerFor(env: Env, token: string | null) {
  if (!token) return null;
  return env.DB.prepare(
    `SELECT a.id, a.role FROM sessions s JOIN admins a ON a.id = s.subject_id
     WHERE s.token_hash = ? AND s.kind = 'admin' AND s.expires_at > ? AND a.role = 'org_admin'`,
  )
    .bind(await sha256(token), iso(new Date()))
    .first<{ id: string; role: string }>();
}

// ---------------------------------------------------------------- Pagina de intrare

function loginPage(o: { q: Record<string, string>; clientName: string; redirectHost: string; error?: string; email?: string }) {
  const hidden = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']
    .filter((k) => o.q[k] !== undefined)
    .map((k) => `<input type="hidden" name="${k}" value="${esc(o.q[k])}">`)
    .join('');
  return `<!doctype html><html lang="ro"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Conectează Claude la TAF Barbers</title>
<style>body{margin:0;background:#000;color:#eee;font:16px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif}main{max-width:420px;margin:0 auto;padding:40px 20px}
h1{color:#F9A11B;font-size:24px;margin:0 0 8px}p{color:#bbb}.box{background:#111;border:1px solid #333;border-radius:14px;padding:16px;margin:18px 0}
label{display:block;margin:14px 0 6px;color:#ccc}input[type=email],input[type=password]{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #444;background:#0b0b0b;color:#fff;font-size:16px}
button{margin-top:20px;width:100%;padding:14px;border:0;border-radius:12px;background:#F9A11B;color:#000;font-weight:700;font-size:16px}.err{background:#3a0d0d;border:1px solid #a33;color:#fbb;padding:12px;border-radius:10px}
ul{padding-left:20px;color:#bbb;margin:6px 0}</style></head>
<body><main><h1>Conectează Claude la TAF Barbers</h1>
<p><b>${esc(o.clientName || 'Claude')}</b> cere acces la panoul salonului. Accesul îl poate da doar proprietarul.</p>
<div class="box">Cu acest acces, Claude poate:<ul><li>citi programările, încasările, stocurile, clienții și rapoartele;</li>
<li>pregăti campanii și e-mailuri, pe care le trimite doar după ce spui „Da”.</li></ul>Nu poate returna bani și nu poate schimba setările.
<p style="margin:10px 0 0;font-size:13px">Răspunsul merge la: ${esc(o.redirectHost)}</p></div>
${o.error ? `<div class="err">${esc(o.error)}</div>` : ''}
<form method="post" action="/oauth/authorize">${hidden}
<label for="e">E-mailul contului din panou</label><input id="e" name="email" type="email" autocomplete="username" required value="${esc(o.email ?? '')}">
<label for="p">Parola</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Permite accesul</button></form></main></body></html>`;
}

const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer' };

/** Verifică cererea de acces; întoarce clientul sau textul erorii (fără redirect, dacă adresa de întoarcere nu e sigură). */
async function checkAuthorize(env: Env, q: Record<string, string>) {
  const client = q.client_id ? await getClient(env, q.client_id) : null;
  if (!client) return { error: 'Aplicația care cere acces nu e cunoscută. Adaugă din nou conectorul în Claude.' } as const;
  if (!q.redirect_uri || !client.redirectUris.includes(q.redirect_uri) || !allowedRedirect(q.redirect_uri))
    return { error: 'Adresa de întoarcere nu e permisă.' } as const;
  if (q.response_type !== 'code') return { error: 'Cerere greșită (response_type).' } as const;
  if (!q.code_challenge || q.code_challenge_method !== 'S256') return { error: 'Cerere greșită (lipsește PKCE S256).' } as const;
  return { client } as const;
}

const LOGIN_ERRORS: Record<string, string> = {
  login_locked: 'Prea multe încercări greșite. Încearcă din nou peste câteva minute.',
  invalid_email: 'Scrie adresa de e-mail a contului din panou.',
  password_required: 'Scrie parola.',
  no_staff_account: 'Nu există cont în panou cu acest e-mail.',
  password_incorrect: 'Parola e greșită.',
};

// ---------------------------------------------------------------- Uneltele

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (x: ToolCtx, a: Record<string, unknown>) => Promise<unknown>;
};
type ToolCtx = { env: Env; adminId: string; get: (path: string) => Promise<unknown>; send: (method: string, path: string, body?: unknown) => Promise<unknown> };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const day = (v: unknown, fallback: string) => (typeof v === 'string' && DAY_RE.test(v) ? v : fallback);
const tz = (env: Env) => env.TIMEZONE || 'Europe/Bucharest';
const today = (env: Env) => localDay(tz(env), new Date());

const dayProp = (d: string) => ({ type: 'string', pattern: DAY_RE.source, description: d });
const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const RO = { readOnlyHint: true, openWorldHint: false } as const;

const FILTER = {
  type: 'object',
  description:
    'Cui merge campania. {"kind":"all"} = toți cei care au acceptat oferte pe acel canal; {"kind":"cond", ...} = doar cei care îndeplinesc condițiile; {"kind":"one","clientId":"..."} = un singur client.',
  properties: {
    kind: { type: 'string', enum: ['all', 'cond', 'one'] },
    notSinceDays: { type: 'integer', description: 'N-au mai venit de cel puțin atâtea zile.' },
    withinDays: { type: 'integer', description: 'Au venit în ultimele atâtea zile.' },
    minVisits: { type: 'integer', description: 'Au cel puțin atâtea vizite.' },
    barberId: { type: 'string', description: 'Doar clienții acestui frizer (id din unealta frizeri_si_servicii).' },
    noUpcoming: { type: 'boolean', description: 'Fără programare viitoare.' },
    neverVisited: { type: 'boolean', description: 'Nu au venit niciodată.' },
    clientId: { type: 'string' },
  },
  required: ['kind'],
  additionalProperties: false,
};

/** Rutele de citit permise la citeste_panou (restul uneltelor acoperă ce se întreabă des). */
const READ_PREFIXES = [
  '/orders', '/subscriptions', '/plans', '/gift-cards', '/gift-promos', '/waitlist', '/bookings', '/birthdays', '/referrals', '/time-off', '/blocks',
  '/nir', '/messages', '/reports', '/campaigns', '/campaign-templates', '/automations', '/season-campaign', '/raffle', '/custom-sub', '/google-rating',
  '/stats', '/link-stats', '/app-errors', '/products', '/services', '/barbers', '/locations', '/clients', '/payments', '/dashboard', '/promos',
  '/social-promo', '/referral-settings', '/birthday-settings', '/notes', '/tasks', '/barberly', '/announce',
];

export const TOOLS: Tool[] = [
  {
    name: 'rezumat_salon',
    title: 'Rezumatul salonului',
    description: 'Tabloul de bord din panou: programările și clienții de azi, încasări, clienți care riscă să nu mai vină, clienți de top. Bun pentru „cum stăm azi?” și raportul de dimineață.',
    inputSchema: obj(),
    annotations: RO,
    run: (x) => x.get('/dashboard'),
  },
  {
    name: 'programari',
    title: 'Programări',
    description: 'Programările dintre două zile (ora României). Arată clientul, frizerul, serviciul, ora, prețul și starea. Implicit: azi.',
    inputSchema: obj({
      de_la: dayProp('Prima zi, AAAA-LL-ZZ (implicit azi).'),
      pana_la: dayProp('Ultima zi inclusiv, AAAA-LL-ZZ (implicit aceeași zi).'),
      frizer_id: { type: 'string', description: 'Doar acest frizer (id din frizeri_si_servicii).' },
      stare: { type: 'string', enum: ['confirmed', 'completed', 'cancelled', 'no_show', 'pending'], description: 'Doar programările cu această stare.' },
    }),
    annotations: RO,
    run: (x, a) => {
      const from = day(a.de_la, today(x.env));
      const to = day(a.pana_la, from);
      const p = new URLSearchParams({ from: iso(localToUtc(tz(x.env), from, 0)), to: iso(localToUtc(tz(x.env), addDays(to, 1), 0)) });
      if (str(a.frizer_id)) p.set('barberId', str(a.frizer_id));
      if (str(a.stare)) p.set('status', str(a.stare));
      return x.get(`/bookings?${p}`);
    },
  },
  {
    name: 'raport',
    title: 'Raport',
    description:
      'Rapoartele din panou pe o perioadă. Tipuri: day = raportul zilei; bookings = lista programărilor; upcoming = rezervări viitoare; payments = plăți și încasări (pe metode, pe frizeri, bacșiș); debts = clienți care datorează bani; retention = păstrarea clienților, noi vs. care revin, top clienți; register = registrul de încasări (casă); stock = situația stocului și mișcările de produse.',
    inputSchema: obj(
      {
        tip: { type: 'string', enum: ['day', 'bookings', 'upcoming', 'payments', 'debts', 'retention', 'register', 'stock'] },
        de_la: dayProp('Prima zi, AAAA-LL-ZZ (implicit acum 30 de zile; la „day”: azi).'),
        pana_la: dayProp('Ultima zi, AAAA-LL-ZZ (implicit azi).'),
        frizer_id: { type: 'string' },
      },
      ['tip'],
    ),
    annotations: RO,
    run: (x, a) => {
      const kind = str(a.tip, 20);
      const t = today(x.env);
      const p = new URLSearchParams({ from: day(a.de_la, kind === 'day' ? t : addDays(t, -30)), to: day(a.pana_la, t), lang: 'ro' });
      if (str(a.frizer_id)) p.set('barberId', str(a.frizer_id));
      return x.get(`/reports/${encodeURIComponent(kind)}?${p}`);
    },
  },
  {
    name: 'plati_online',
    title: 'Plăți online cu cardul',
    description: 'Plățile cu cardul (NETOPIA/Stripe) dintre două zile: cine a plătit, cât, pentru ce, starea (plătit, returnat, sold în cont). Returnările le face doar florin, din panou.',
    inputSchema: obj({ de_la: dayProp('Implicit acum 30 de zile.'), pana_la: dayProp('Implicit azi.'), stare: { type: 'string' } }),
    annotations: RO,
    run: (x, a) => {
      const t = today(x.env);
      const p = new URLSearchParams({ from: day(a.de_la, addDays(t, -30)), to: day(a.pana_la, t) });
      if (str(a.stare)) p.set('status', str(a.stare));
      return x.get(`/payments?${p}`);
    },
  },
  {
    name: 'stocuri',
    title: 'Stocuri și produse',
    description: 'Toate produsele cu stocul curent, unitatea, prețul de vânzare și costul. Stocul null înseamnă că produsul nu se ține pe stoc.',
    inputSchema: obj(),
    annotations: RO,
    run: async (x) => {
      const list = (await x.get('/products')) as Array<Record<string, unknown>>;
      return list.map((p) => ({ id: p.id, nume: p.name, stoc: p.stock, unitate: p.unit, pret: p.price, cost: p.cost, activ: p.active, deVanzare: p.forSale }));
    },
  },
  {
    name: 'cauta_client',
    title: 'Caută client',
    description: 'Caută clienți după nume, telefon sau e-mail. Întoarce id-ul clientului, pentru fisa_client.',
    inputSchema: obj({ text: { type: 'string', minLength: 2 } }, ['text']),
    annotations: RO,
    run: (x, a) => x.get(`/clients?q=${encodeURIComponent(str(a.text, 100))}`),
  },
  {
    name: 'fisa_client',
    title: 'Fișa clientului',
    description: 'Fișa unui client: date, programări, note, abonamente, carduri cadou, sold și datorii.',
    inputSchema: obj({ client_id: { type: 'string' } }, ['client_id']),
    annotations: RO,
    run: async (x, a) => {
      const id = encodeURIComponent(str(a.client_id, 100));
      const [fisa, portofel] = await Promise.all([x.get(`/clients/${id}`), x.get(`/clients/${id}/wallet`).catch(() => null)]);
      return { fisa, portofel };
    },
  },
  {
    name: 'frizeri_si_servicii',
    title: 'Frizeri și servicii',
    description: 'Lista frizerilor (cu id, program, servicii) și a serviciilor (preț, durată).',
    inputSchema: obj(),
    annotations: RO,
    run: async (x) => {
      const [frizeri, servicii] = await Promise.all([x.get('/barbers'), x.get('/services')]);
      return { frizeri, servicii };
    },
  },
  {
    name: 'campanii',
    title: 'Campanii',
    description: 'Campaniile făcute (ciorne, programate, trimise) și câți clienți pot primi oferte pe fiecare canal (push, e-mail, SMS).',
    inputSchema: obj(),
    annotations: RO,
    run: async (x) => {
      const [campanii, publicPosibil] = await Promise.all([x.get('/campaigns'), x.get('/campaigns/audience')]);
      return { campanii, publicPosibil };
    },
  },
  {
    name: 'citeste_panou',
    title: 'Citește din panou',
    description:
      'Citește orice altă pagină din panou (doar citire). Exemple: /orders?status=open (comenzi de produse), /subscriptions, /plans, /gift-cards, /waitlist, /bookings/requests (cereri de programare), /bookings/unclosed (tunsori neînchise), /birthdays, /referrals, /time-off, /blocks, /nir (recepții de marfă), /messages (ultimele mesaje trimise), /reports (lista rapoartelor), /campaigns/<id>/report, /automations, /season-campaign, /raffle, /custom-sub, /google-rating, /stats, /link-stats, /app-errors.',
    inputSchema: obj({ cale: { type: 'string', description: 'Calea din panou, începe cu /, poate avea ?parametri.' } }, ['cale']),
    annotations: RO,
    run: (x, a) => {
      const path = str(a.cale, 300);
      const base = path.split('?')[0];
      if (!path.startsWith('/') || base.includes('..') || /\.(csv|xlsx)$/.test(base) || !READ_PREFIXES.some((p) => base === p || base.startsWith(`${p}/`)))
        throw new HttpError(400, 'path_not_allowed');
      return x.get(path);
    },
  },
  {
    name: 'campanie_previzualizare',
    title: 'Cine ar primi campania',
    description: 'Arată câți (și care) clienți ar primi o campanie pe un canal, cu un filtru. Nu trimite nimic.',
    inputSchema: obj({ canal: { type: 'string', enum: ['push', 'email', 'sms'] }, filtru: FILTER, toti_cu_aplicatia: { type: 'boolean', description: 'Doar la push: anunț informativ către toți cei cu aplicația (nu ofertă).' } }, ['canal']),
    annotations: RO,
    run: (x, a) => x.send('POST', '/campaigns/preview', { channel: a.canal, filter: a.filtru ?? { kind: 'all' }, audience: a.toti_cu_aplicatia ? 'all' : 'marketing' }),
  },
  {
    name: 'campanie_creeaza_ciorna',
    title: 'Pregătește o campanie (ciornă)',
    description:
      'Creează o campanie ca CIORNĂ în panou (sau programată, dacă dai programata_la). Nu trimite nimic acum. Arată-i lui florin textul și publicul înainte. SMS: cel mult 320 de caractere. Scrie textul în română; panoul îl traduce singur pentru clienții cu altă limbă.',
    inputSchema: obj(
      {
        canal: { type: 'string', enum: ['push', 'email', 'sms'] },
        titlu: { type: 'string', maxLength: 120 },
        text: { type: 'string', maxLength: 5000 },
        filtru: FILTER,
        toti_cu_aplicatia: { type: 'boolean', description: 'Doar la push: anunț informativ către toți cei cu aplicația.' },
        programata_la: { type: 'string', description: 'Opțional: data și ora trimiterii, ISO 8601 cu fus orar (ex. 2027-01-10T10:00:00+02:00).' },
      },
      ['canal', 'titlu', 'text'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (x, a) =>
      x.send('POST', '/campaigns', {
        channel: a.canal,
        title: str(a.titlu, 120),
        body: str(a.text, 5000),
        filter: a.filtru ?? { kind: 'all' },
        audience: a.toti_cu_aplicatia ? 'all' : 'marketing',
        scheduledAt: str(a.programata_la, 40) || null,
        sendNow: false,
      }),
  },
  {
    name: 'campanie_trimite',
    title: 'Trimite campania ACUM',
    description: 'Trimite acum o campanie din panou (ciornă, programată sau eșuată). Folosește DOAR după ce florin a spus clar că vrea trimiterea acestei campanii. Mesajele pleacă la clienți și nu se pot retrage.',
    inputSchema: obj({ campanie_id: { type: 'string' } }, ['campanie_id']),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    run: (x, a) => x.send('POST', `/campaigns/${encodeURIComponent(str(a.campanie_id, 100))}/send`),
  },
  {
    name: 'iesire_stoc',
    title: 'Scade din stoc',
    description: 'Scade produse din stoc: „consum” (folosite în salon) sau „casare” (stricate, expirate). Folosește doar când florin cere.',
    inputSchema: obj(
      {
        produs_id: { type: 'string', description: 'Id-ul din unealta stocuri.' },
        cantitate: { type: 'integer', minimum: 1 },
        tip: { type: 'string', enum: ['consum', 'casare'] },
        nota: { type: 'string', maxLength: 200 },
      },
      ['produs_id', 'cantitate', 'tip'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: (x, a) => x.send('POST', '/stock/out', { productId: str(a.produs_id, 100), qty: a.cantitate, kind: a.tip, note: str(a.nota, 200) }),
  },
  {
    name: 'email_catre_client',
    title: 'Trimite un e-mail unui client',
    description:
      'Trimite un e-mail cu aspectul TAF Barbers către un client (de la programari@, răspunsurile vin la adresa de contact a salonului). Folosește DOAR după ce florin a aprobat textul. Nu pune niciodată telefonul personal al lui florin; telefonul salonului apare singur în subsol.',
    inputSchema: obj(
      {
        client_id: { type: 'string' },
        subiect: { type: 'string', maxLength: 150 },
        titlu: { type: 'string', maxLength: 120, description: 'Titlul mare din e-mail (implicit subiectul).' },
        text: { type: 'string', maxLength: 5000, description: 'Textul, pe paragrafe (rând gol între ele).' },
      },
      ['client_id', 'subiect', 'text'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    run: async (x, a) => {
      const c = await x.env.DB.prepare('SELECT id, name, email, lang FROM clients WHERE id = ? AND deleted_at IS NULL')
        .bind(str(a.client_id, 100))
        .first<{ id: string; name: string; email: string | null; lang: string | null }>();
      if (!c) throw new HttpError(404, 'client_not_found');
      if (!c.email) throw new HttpError(400, 'client_has_no_email');
      const subject = str(a.subiect, 150);
      const body = str(a.text, 5000);
      if (!subject || !body) throw new HttpError(400, 'subject_and_text_required');
      const ok = await sendBrandEmail(x.env, { kind: 'manual_claude', recipient: c.email }, subject, { title: str(a.titlu, 120) || subject, body, transactional: true, lang: c.lang });
      return { trimis: ok, catre: c.name, email: c.email };
    },
  },
];

const INSTRUCTIONS = `Ești asistentul de administrare al salonului TAF Barbers (Iași), pentru proprietar (florin). Răspunde în română, simplu, fără termeni tehnici.
Orele și zilele sunt în ora României; sumele sunt în lei (unde panoul dă „bani”, împarte la 100).
Reguli: (1) înainte de orice unealtă care trimite sau schimbă ceva (campanie_trimite, email_catre_client, iesire_stoc, campanie_creeaza_ciorna) arată-i lui florin exact ce vei face și așteaptă „Da”; (2) returnările de bani le face doar florin, din panou: nu există unealtă pentru ele; (3) e-mailurile și SMS-urile de ofertă merg doar la clienții care au acceptat (panoul verifică singur); (4) nu scrie niciodată telefonul personal al lui florin în mesaje către clienți; (5) nu copia date de clienți în alte locuri decât cere florin.`;

// ---------------------------------------------------------------- Rutele

export function mcpRoutes(inner: Inner) {
  const r = new Hono<AppEnv>();

  const protectedResource = (c: Context<AppEnv>) =>
    c.json({ resource: `${origin(c)}/mcp`, authorization_servers: [origin(c)], scopes_supported: ['panou'], bearer_methods_supported: ['header'], resource_name: 'TAF Barbers – panou' });
  r.get('/.well-known/oauth-protected-resource', protectedResource);
  r.get('/.well-known/oauth-protected-resource/mcp', protectedResource);
  const asMeta = (c: Context<AppEnv>) =>
    c.json({
      issuer: origin(c),
      authorization_endpoint: `${origin(c)}/oauth/authorize`,
      token_endpoint: `${origin(c)}/oauth/token`,
      registration_endpoint: `${origin(c)}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['panou'],
    });
  r.get('/.well-known/oauth-authorization-server', asMeta);
  r.get('/.well-known/oauth-authorization-server/mcp', asMeta);

  // Înregistrarea aplicației (Claude o face singur când adaugi conectorul).
  r.post('/oauth/register', async (c) => {
    const b = await c.req.json<{ redirect_uris?: unknown; client_name?: unknown }>().catch(() => ({}) as { redirect_uris?: unknown; client_name?: unknown });
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === 'string').slice(0, 10) : [];
    if (!uris.length || !uris.every(allowedRedirect)) return oauthError(c, 'invalid_redirect_uri', 'Doar Claude (claude.ai / claude.com) sau localhost pot primi accesul.');
    const id = `mcp_${randomToken(16)}`;
    const name = str(b.client_name, 80) || 'Claude';
    await c.env.DB.prepare('INSERT INTO oauth_clients (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)').bind(id, name, JSON.stringify(uris), iso(new Date())).run();
    return c.json(
      { client_id: id, client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', client_id_issued_at: Math.floor(Date.now() / 1000) },
      201,
      { 'Cache-Control': 'no-store' },
    );
  });

  r.get('/oauth/authorize', async (c) => {
    const q = c.req.query();
    const chk = await checkAuthorize(c.env, q);
    if ('error' in chk) return c.html(`<!doctype html><meta charset="utf-8"><body style="background:#000;color:#eee;font-family:sans-serif;padding:30px"><h2>Nu se poate conecta</h2><p>${esc(chk.error ?? '')}</p>`, 400, PAGE_HEADERS);
    return c.html(loginPage({ q, clientName: chk.client.name, redirectHost: new URL(q.redirect_uri).host }), 200, PAGE_HEADERS);
  });

  r.post('/oauth/authorize', async (c) => {
    const form = await c.req.parseBody();
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(form)) if (typeof v === 'string') q[k] = v;
    const chk = await checkAuthorize(c.env, q);
    if ('error' in chk) return c.html(`<!doctype html><meta charset="utf-8"><body style="background:#000;color:#eee;font-family:sans-serif;padding:30px"><h2>Nu se poate conecta</h2><p>${esc(chk.error ?? '')}</p>`, 400, PAGE_HEADERS);
    const email = str(q.email, 200).toLowerCase();
    const password = typeof q.password === 'string' ? q.password.slice(0, 200) : '';
    const again = (error: string) => c.html(loginPage({ q, clientName: chk.client.name, redirectHost: new URL(q.redirect_uri).host, error, email }), 400, PAGE_HEADERS);
    const a = email ? await c.env.DB.prepare('SELECT id, password_hash, role FROM admins WHERE email = ?').bind(email).first<{ id: string; password_hash: string; role: string }>() : null;
    // Aceeași blocare ca la intrarea în panou (5 greșeli pe cont, 20 pe IP, 15 minute).
    const keys = await loginKeys(c, email ? { kind: 'email', value: `staff:${email}` } : null, a ? [`staff:${a.id}`] : []);
    try {
      await throwIfLocked(c.env, keys);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'invalid_email');
      if (!password) throw new HttpError(400, 'password_required');
      if (!a) throw new HttpError(404, 'no_staff_account');
      if (!(await verifyPassword(password, a.password_hash))) await failWrongPassword(c.env, keys);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      if (e.code === 'no_staff_account') await recordFailure(c.env, keys);
      const left = e.extra?.attemptsLeft;
      return again((LOGIN_ERRORS[e.code] ?? 'Nu s-a putut intra.') + (typeof left === 'number' ? ` Mai ai ${left} încercări.` : ''));
    }
    await clearFailures(c.env, [keys.ident, ...keys.accounts].filter((x): x is string => !!x));
    if (a!.role !== 'org_admin') return again('Doar contul de proprietar poate conecta Claude la panou.');
    const code = randomToken();
    await c.env.DB.prepare('INSERT INTO oauth_codes (code_hash, client_id, admin_id, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256(code), chk.client.id, a!.id, q.redirect_uri, q.code_challenge, iso(new Date(Date.now() + CODE_TTL_MS)))
      .run();
    const to = new URL(q.redirect_uri);
    to.searchParams.set('code', code);
    if (q.state) to.searchParams.set('state', q.state);
    to.searchParams.set('iss', origin(c));
    return c.redirect(to.toString(), 302);
  });

  r.post('/oauth/token', async (c) => {
    const ct = c.req.header('Content-Type') ?? '';
    const raw = ct.includes('application/json') ? await c.req.json<Record<string, unknown>>().catch(() => ({})) : await c.req.parseBody().catch(() => ({}));
    const b: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') b[k] = v;
    const now = iso(new Date());
    if (b.grant_type === 'authorization_code') {
      const hash = await sha256(b.code ?? '');
      const row = await c.env.DB.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?').bind(hash).first<{ client_id: string; admin_id: string; redirect_uri: string; challenge: string; expires_at: string }>();
      // De o singură folosință: se șterge oricum, chiar dacă restul verificărilor nu trec.
      if (row) await c.env.DB.prepare('DELETE FROM oauth_codes WHERE code_hash = ?').bind(hash).run();
      if (!row || row.expires_at <= now) return oauthError(c, 'invalid_grant', 'Codul a expirat sau a fost deja folosit.');
      if (b.client_id && b.client_id !== row.client_id) return oauthError(c, 'invalid_grant', 'Aplicație greșită.');
      if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return oauthError(c, 'invalid_grant', 'Adresă de întoarcere greșită.');
      if (!b.code_verifier || (await s256(b.code_verifier)) !== row.challenge) return oauthError(c, 'invalid_grant', 'PKCE greșit.');
      return c.json(await issueTokens(c.env, row.client_id, row.admin_id), 200, { 'Cache-Control': 'no-store' });
    }
    if (b.grant_type === 'refresh_token') {
      const hash = await sha256(b.refresh_token ?? '');
      const row = await c.env.DB.prepare('SELECT * FROM oauth_refresh WHERE token_hash = ?').bind(hash).first<{ client_id: string; admin_id: string; access_hash: string; expires_at: string }>();
      if (!row || row.expires_at <= now) return oauthError(c, 'invalid_grant', 'Conectarea a expirat. Conectează din nou.');
      if (b.client_id && b.client_id !== row.client_id) return oauthError(c, 'invalid_grant', 'Aplicație greșită.');
      // Contul trebuie să fie tot de proprietar; altfel accesul se oprește.
      const a = await c.env.DB.prepare(`SELECT 1 FROM admins WHERE id = ? AND role = 'org_admin'`).bind(row.admin_id).first();
      // „Ieși de pe celelalte dispozitive” sau parola schimbată șterg sesiunea: atunci nici reînnoirea nu mai merge.
      const alive = await c.env.DB.prepare(`SELECT 1 FROM sessions WHERE token_hash = ? AND kind = 'admin'`).bind(row.access_hash).first();
      await c.env.DB.batch([
        c.env.DB.prepare('DELETE FROM oauth_refresh WHERE token_hash = ?').bind(hash),
        c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(row.access_hash),
      ]);
      if (!a || !alive) return oauthError(c, 'invalid_grant', 'Accesul a fost oprit din panou. Conectează din nou.');
      return c.json(await issueTokens(c.env, row.client_id, row.admin_id), 200, { 'Cache-Control': 'no-store' });
    }
    return oauthError(c, 'unsupported_grant_type', 'Doar authorization_code și refresh_token.');
  });

  // ------------------------------------------------------------ MCP
  const unauthorized = (c: Context<AppEnv>) =>
    c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Autentificare necesară' } }, 401, {
      'WWW-Authenticate': `Bearer realm="TAF Barbers", resource_metadata="${origin(c)}/.well-known/oauth-protected-resource"`,
    });

  r.get('/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));
  r.delete('/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));

  r.post('/mcp', async (c) => {
    const h = c.req.header('Authorization') ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    const admin = await ownerFor(c.env, token);
    if (!admin) return unauthorized(c);

    const call = async (method: string, path: string, body?: unknown) => {
      const res = await inner(
        new Request(`${origin(c)}/v1/admin${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }), 'CF-Connecting-IP': c.req.header('CF-Connecting-IP') ?? '' },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        c.env,
        c.executionCtx,
      );
      const j = await res.json().catch(() => null);
      if (!res.ok) throw new HttpError((res.status as 400) || 500, (j as { error?: string } | null)?.error ?? `http_${res.status}`);
      return j;
    };
    const x: ToolCtx = { env: c.env, adminId: admin.id, get: (p) => call('GET', p), send: call };

    let msg: unknown;
    try {
      msg = await c.req.json();
    } catch {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    const batch = Array.isArray(msg);
    const out = (await Promise.all((batch ? (msg as unknown[]) : [msg]).map((m) => handle(x, m)))).filter((v) => v !== null);
    if (!out.length) return c.body(null, 202);
    return c.json(batch ? out : out[0]);
  });

  return r;
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const MAX_TEXT = 90_000;

async function handle(x: ToolCtx, m: unknown) {
  const q = (m ?? {}) as Rpc;
  const isNote = q.id === undefined || q.id === null;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: q.id, result });
  const err = (code: number, message: string) => ({ jsonrpc: '2.0', id: q.id ?? null, error: { code, message } });
  if (typeof q.method !== 'string') return isNote ? null : err(-32600, 'Invalid request');
  if (q.method.startsWith('notifications/')) return null;
  switch (q.method) {
    case 'initialize': {
      const want = String(q.params?.protocolVersion ?? '');
      return ok({
        protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'tafbarbers-panou', title: 'TAF Barbers – panou', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case 'tools/call': {
      const name = String(q.params?.name ?? '');
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return err(-32602, `Unealta ${name} nu există`);
      const args = (q.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const res = await tool.run(x, args);
        let text = JSON.stringify(res);
        if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}… [tăiat: răspunsul era prea lung; cere o perioadă mai scurtă sau un filtru]`;
        return ok({ content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        const code = e instanceof HttpError ? e.code : 'server_error';
        if (!(e instanceof HttpError)) console.error('mcp tool', name, e);
        return ok({ content: [{ type: 'text', text: `Eroare: ${code}` }], isError: true });
      }
    }
    default:
      return isNote ? null : err(-32601, 'Method not found');
  }
}
