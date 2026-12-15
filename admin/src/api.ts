// Client pentru /v1/admin. Token-ul de sesiune stă în localStorage.

const TOKEN_KEY = 'taf.admin.token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
export function setToken(t: string | null) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // fără stocare: sesiunea ține până la reîncărcarea paginii
  }
}

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    /** Textul primit de la Apple / Google / Expo, când serverul îl trimite mai departe. */
    public detail?: string,
    /** Amănunte trimise de server lângă cod (ex. `minutes`, `attemptsLeft`, `seconds`), pentru un mesaj precis. */
    public data: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

let onUnauthorized: () => void = () => undefined;
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`/v1${path}`, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('network', 0);
  }
  const json = await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('/admin/login') && !path.startsWith('/admin/setup')) onUnauthorized();
  if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status, typeof json?.message === 'string' ? json.message : undefined, json ?? {});
  return json as T;
}

const MESSAGES: Record<string, string> = {
  network: 'Nu ne putem conecta la server.',
  barberly_key_rejected: 'Barberly nu acceptă cheia.',
  barberly_push_incomplete: 'Lipsește cheia, locația sau numărul salonului.',
  barberly_push_off: 'Trimiterea în Barberly e oprită.',
  barberly_account_failed: 'Barberly nu a acceptat contul.',
  invalid_key: 'Cheia nu pare corectă.',
  wrong_credentials: 'E-mail sau parolă greșită.',
  login_locked: 'Contul e blocat temporar, după prea multe parole greșite. Apasă „Am uitat parola” sau așteaptă.',
  password_incorrect: 'Parola este greșită.',
  password_required: 'Scrie parola.',
  no_staff_account: 'Nu există niciun cont de echipă cu acest e-mail. Verifică adresa sau cere-i proprietarului să-ți facă un cont.',
  no_account_email: 'Nu există niciun client cu acest e-mail.',
  no_account_phone: 'Nu există niciun client cu acest număr de telefon.',
  code_format: 'Codul are 6 cifre. Scrie doar cifrele din e-mail.',
  code_not_found: 'Acest cod a fost deja folosit sau n-a fost cerut. Cere un cod nou.',
  code_wait: 'Ți-am trimis deja un cod chiar acum. Verifică e-mailul (și Spam).',
  code_not_sent: 'Codul nu a putut fi trimis pe e-mail. Încearcă din nou peste puțin.',
  too_many_codes_today: 'Ai cerut prea multe coduri azi (maxim 10). Încearcă mâine.',
  unauthorized: 'Nu mai ești în cont (sesiunea a expirat). Intră din nou.',
  server_error: 'A apărut o problemă pe server. Încearcă din nou peste puțin; dacă se repetă, spune-ne ce ai apăsat.',
  invalid_json: 'Datele trimise nu s-au putut citi. Reîncarcă pagina și încearcă din nou.',
  account_blocked: 'Clientul e blocat din panou, deci nu poate intra în aplicație.',
  booking_not_active: 'Programarea nu mai e activă (e anulată sau încheiată).',
  booking_started: 'Programarea a început deja.',
  day_closed: 'Salonul (sau frizerul) nu lucrează în ziua aleasă.',
  too_far_ahead: 'Data e prea departe în viitor față de cât se poate programa (Setări).',
  too_late_to_cancel: 'E prea târziu pentru anulare, după regula din Setări.',
  extra_not_found: 'Serviciul adăugat nu mai e pe programare. Reîncarcă pagina.',
  invalid_start: 'Ora de început nu e corectă.',
  service_required: 'Alege serviciul.',
  debt_not_open: 'Restul de plată a fost deja achitat sau șters.',
  debt_settled: 'Restul de plată a fost deja achitat: nu se mai poate schimba plata.',
  invalid_debt: 'Restul de plată trebuie să fie între 0 și prețul programării.',
  invalid_payment: 'Alege cum s-a plătit.',
  not_repeatable: 'Se pot repeta doar programările confirmate sau încheiate.',
  invalid_interval: 'Alege o dată la câte săptămâni (1–4).',
  invalid_until: 'Data de sfârșit trebuie să fie după prima programare.',
  ids_required: 'Bifează cel puțin un client.',
  too_many_ids: 'Prea mulți clienți odată. Fă în mai multe tranșe.',
  invalid_query: 'Verifică perioada aleasă (sfârșitul după început).',
  invalid_number: 'Numărul nu e corect.',
  invalid_action: 'Alege ce se întâmplă la apăsarea bannerului.',
  invalid_channel: 'Alege canalul (notificare, e-mail sau SMS).',
  invalid_gift_service: 'Un serviciu cadou din abonament nu mai există. Alege-l din nou.',
  invalid_kind: 'Alege tipul.',
  invalid_target: 'Ținta aleasă nu mai există. Reîncarcă pagina.',
  invalid_active: 'Alege dacă e pornit sau oprit.',
  invalid_enabled: 'Alege dacă e pornit sau oprit.',
  out_of_stock: 'Nu mai e destul pe stoc.',
  product_unavailable: 'Un produs nu mai e disponibil.',
  order_paid: 'Comanda e deja plătită.',
  too_many_photos: 'Ai atins numărul maxim de poze. Șterge una ca să pui alta.',
  slots_available: 'Mai sunt ore libere în ziua aceea: lista de așteptare e doar pentru zile pline.',
  gift_cards_off: 'Cardurile cadou sunt oprite (Marketing → Automatizări → Card cadou).',
  invalid_minutes: 'Alege câte minute întârzie.',
  empty_message: 'Scrie un mesaj.',
  invalid_rating: 'Nota trebuie să fie între 1 și 5.',
  forbidden: 'Cheia de configurare nu e corectă.',
  already_set_up: 'Contul de administrator există deja. Intră cu e-mailul și parola.',
  password_too_short: 'Parola trebuie să aibă cel puțin 10 caractere.',
  invalid_email: 'Adresa de e-mail nu e corectă.',
  no_barber: 'Contul tău nu e legat de un frizer, deci nu are poză de profil.',
  client_exists: 'Există deja un client cu acest număr de telefon. Caută-l în listă.',
  client_deleted: 'Clientul cu acest număr și-a șters contul.',
  email_taken: 'Există deja un cont cu acest e-mail.',
  wrong_code: 'Codul este greșit. Verifică cifrele din e-mail.',
  code_expired: 'Codul a expirat (e valabil 10 minute). Cere un cod nou.',
  too_many_attempts: 'Ai greșit codul de prea multe ori.',
  too_many_requests: 'Prea multe cereri de pe această rețea. Așteaptă puțin și încearcă din nou.',
  slot_unavailable: 'Ora nu mai e liberă la frizerul ales.',
  walkin_pay_now: 'Clientul fără programare n-are cont: se încasează pe loc (numerar, card sau card cadou), fără abonament, bonus sau rest de plată.',
  criteria_required: 'Alege cel puțin un criteriu.',
  invalid_criteria: 'Criteriu greșit (verifică numerele).',
  confirm_required: 'Scrie STERGE ca să confirmi.',
  no_time_for_extra: 'Nu mai e timp liber după programare pentru acest serviciu (urmează altă programare sau se termină programul).',
  service_already_added: 'Serviciul e deja pe programare.',
  too_many_extras: 'Se pot adăuga cel mult 3 servicii cu timp și 5 extra fără timp la o programare.',
  addon_not_bookable: 'Un extra fără timp nu se programează singur: adaugă-l pe o programare.',
  barber_no_service: 'Frizerul nu face acest serviciu (Frizeri → servicii).',
  booking_changed: 'Programarea s-a schimbat între timp. Redeschide-o și încearcă din nou.',
  booking_not_editable: 'Programarea nu se mai poate modifica: doar cele confirmate se mută sau se schimbă.',
  invalid_phone: 'Numărul de telefon nu e corect.',
  recipient_phone_required: 'Pentru pachet, scrie telefonul celui care îl primește: cu el intră în aplicație și se programează.',
  owner_only: 'Doar proprietarul poate face asta.',
  invalid_site_key: 'Cheia de site nu pare corectă. Copiaz-o din nou din Cloudflare (Site Key).',
  invalid_secret: 'Cheia secretă nu pare corectă. Copiaz-o din nou din Cloudflare (Secret Key).',
  captcha_secret_rejected: 'Cloudflare spune că cheia secretă e greșită. Copiaz-o din nou (Secret Key, nu Site Key).',
  captcha_incomplete: 'Pune întâi ambele chei (de site și secretă), apoi pornește verificarea.',
  captcha_required: 'Bifează verificarea „nu sunt robot”.',
  captcha_failed: 'Verificarea „nu sunt robot” a expirat. Încearcă din nou.',
  name_required: 'Completează numele.',
  last_location: 'Trebuie să rămână cel puțin o locație activă, ca clienții să se poată programa.',
  location_not_found: 'Locația nu mai există. Reîncarcă pagina.',
  location_required: 'Alege locația.',
  invalid_duration: 'Durata trebuie să fie între 5 și 480 de minute.',
  invalid_price: 'Prețul nu e corect.',
  no_credit: 'Plata nu mai are sold de returnat. Reîncarcă pagina.',
  refund_failed: 'Stripe n-a acceptat returnarea. Încearcă din nou peste câteva minute sau returnează din contul Stripe.',
  package_value_required: 'Scrie valoarea pachetului (prețul normal, ex. 180).',
  package_price_too_high: 'Prețul de ofertă trebuie să fie mai mic decât valoarea pachetului.',
  package_name_required: 'Scrie numele pachetului.',
  voucher_from_required: 'Alege ziua de la care e valabil voucherul.',
  invalid_days: 'Numărul de zile de valabilitate nu e corect (1–730).',
  gift_card_not_yet: 'Voucherul pachetului se poate folosi abia de la ziua lui de început.',
  invalid_hours: 'Verifică intervalele de program (sfârșitul după început).',
  invalid_range: 'Verifică datele (sfârșitul după început).',
  not_sendable: 'Campania a fost deja trimisă.',
  title_and_body_required: 'Completează titlul și mesajul.',
  sms_too_long: 'SMS-ul e prea lung: cel mult 320 de caractere.',
  use_checkout: 'O programare se încheie din „✓ Încheiată”, cu plata.',
  booking_completed: 'Programarea e încheiată. Pentru a o redeschide, anulează întâi confirmarea plății.',
  timeoff_no_barber: 'Contul tău nu e legat de un frizer: cere proprietarului să pună pauza sau concediul.',
  review_in_progress: 'Cererea de recenzie se trimite chiar acum.',
  wrong_password: 'Parola actuală nu e corectă.',
  cannot_delete_self: 'Nu îți poți șterge propriul cont.',
  range_too_long: 'Perioada e prea lungă. Alege cel mult un an.',
  invalid_tip: 'Bacșișul nu e valid.',
  no_permission: 'Nu ai drept pentru asta. Cere-i proprietarului.',
  not_found: 'Nu mai există (poate a fost șters sau mutat). Reîncarcă pagina.',
  booking_not_found: 'Programarea nu mai există. Reîncarcă pagina.',
  client_not_found: 'Clientul nu mai există.',
  service_not_found: 'Serviciul nu mai există.',
  invalid_status: 'Starea nu se poate schimba așa. Reîncarcă pagina.',
  cannot_demote_self: 'Nu îți poți lua singur drepturile de proprietar.',
  ro_required: 'Completează titlul și textul în română.',
  not_cancellable: 'Nu mai poate fi anulat.',
  request_expired: 'Cererea a expirat: ora programării a trecut fără răspuns.',
  invalid_block_kind: 'Alege tipul blocului.',
  block_label_required: 'Pentru „Altceva” scrie și un nume (ex.: ședință foto).',
  weekdays_required: 'Bifează cel puțin o zi a săptămânii.',
  day_passed: 'Ziua a trecut deja. Alege azi sau o zi viitoare.',
  barber_not_found: 'Frizerul nu mai există.',
  request_already_answered: 'Cineva a răspuns deja la această cerere. Reîncarcă lista.',
  booking_requested: 'E o cerere încă neconfirmată: întâi o accepți sau o refuzi.',
  waitlist_closed: 'Înscrierea nu mai e pe listă (s-a programat, a expirat sau a fost scoasă). Reîncarcă pagina.',
  barber_required: 'Alege frizerul.',
  invalid_service: 'Serviciul nu mai există.',
  unsupported_image: 'Poza trebuie să fie JPG, PNG sau WebP.',
  image_too_large: 'Poza e prea mare.',
  album_full: 'Albumul e plin (maxim 60 de poze). Șterge din cele vechi.',
  invalid_url: 'Linkul nu e corect (trebuie să înceapă cu https://).',
  invalid_color: 'Culoarea nu e corectă.',
  invalid_stock: 'Stocul trebuie să fie un număr întreg (sau gol, fără limită).',
  invalid_transition: 'Comanda și-a schimbat deja starea. Reîncarcă pagina.',
  payments_off: 'Plata online nu e pornită: lipsesc cheile Stripe (vezi Setări → Plăți online).',
  booking_paid: 'Programarea e deja plătită online.',
  already_paid: 'Programarea a fost deja încasată la salon (sau pe abonament).',
  not_payable: 'Programarea nu se poate plăti acum (e anulată, neconfirmată sau încheiată fără plată).',
  amount_too_small: 'Suma e prea mică pentru plata cu cardul (cel puțin 2 lei).',
  no_pay_request: 'Programarea nu are o cerere de plată.',
  pay_request_recent: 'Cererea de plată tocmai a plecat. Mai încearcă peste un minut.',
  not_to_refund: 'Plata nu mai e „de returnat” (a fost deja returnată). Reîncarcă pagina.',
  no_active_subscription: 'Clientul nu are un abonament activ (cu tunsori rămase) pentru acest serviciu.',
  too_few_visits: 'Abonamentul personalizat are prea puține vizite (vezi minimul din Abonamente → Abonament personalizat).',
  too_many_visits: 'Abonamentul personalizat are prea multe vizite (maxim pe lună, din Abonamente → Abonament personalizat).',
  service_not_allowed: 'Un serviciu ales nu poate intra în abonamentul personalizat.',
  service_not_offered: 'Frizerul ales nu face unul dintre serviciile alese.',
  custom_sub_off: 'Abonamentul personalizat e oprit (Abonamente → Abonament personalizat).',
  invalid_min_visits: 'Minimul de vizite nu e corect.',
  invalid_max_visits: 'Maximul de vizite trebuie să fie cel puțin cât minimul.',
  invalid_discount: 'Reducerile trebuie să fie între 0 și 90%.',
  already_completed: 'Tunsoarea a fost deja confirmată.',
  booking_cancelled: 'Programarea e anulată și nu se mai poate confirma (ora poate fi deja luată). Fă o programare nouă.',
  plan_not_found: 'Abonamentul nu mai există sau e ascuns.',
  not_recurring: 'Abonamentul nu are plată automată cu cardul.',
  renewal_needs_client: 'Reînnoirea s-a încheiat în Stripe: o poate porni din nou doar clientul, din aplicație (pune el cardul).',
  subscription_cancelled: 'Abonamentul e anulat.',
  already_recurring: 'Clientul are deja reînnoirea automată pornită pe acest abonament.',
  card_change_off: 'Portalul Stripe pentru schimbarea cardului nu e pornit (vezi Setări → Plăți online).',
  renewal_unavailable: 'Abonamentul nu se poate reînnoi automat (perioadă de peste un an).',
  invalid_amount: 'Suma nu e corectă (cardurile cadou: între 10 și 5000 de lei, maxim 6 sume propuse).',
  bonus_not_active: 'Bonusul nu mai e activ.',
  invalid_role: 'Rolul nu e corect.',
  invalid_hour: 'Ora nu e corectă (la orele libere: între una și patru ore, 07:00–20:00).',
  invalid_period: 'Perioada trebuie să fie între 1 și 3650 de zile.',
  invalid_cuts: 'Numărul de tunsori trebuie să fie între 1 și 1000 (sau bifează Nelimitat).',
  not_completed: 'Programarea nu e confirmată ca plătită.',
  title_required: 'Completează ce vede clientul.',
  invalid_value: 'Verifică valoarea și valabilitatea.',
  invalid_weeks: 'Numărul de săptămâni trebuie să fie între 2 și 52.',
  invalid_window: 'Intervalul trebuie să fie între 1 și 10 ore.',
  invalid_max: 'Maxim de câte ori pe săptămână: între 1 și 7.',
  invalid_radius: 'Raza trebuie să fie între 100 și 1000 de metri.',
  invalid_coords: 'Coordonatele nu sunt corecte. Copiază-le din Google Maps, de forma 47.1585, 27.6014.',
  invalid_months: 'Valabilitatea trebuie să fie între 1 și 36 de luni.',
  not_pending: 'Cardul a fost deja încasat sau anulat.',
  supplier_required: 'Scrie furnizorul.',
  lines_required: 'Adaugă cel puțin un produs.',
  invalid_qty: 'Cantitatea nu e corectă.',
  invalid_vat: 'Cota de TVA nu e corectă.',
  invalid_day: 'Data nu e corectă.',
  invalid_barber: 'Frizerul ales nu mai există.',
  import_empty: 'Fișierul nu are niciun rând cu clienți.',
  import_too_big: 'Prea multe rânduri trimise o dată. Reîncarcă panoul și încearcă din nou.',
  review_not_completed: 'Cererea de recenzie se trimite după ce tunsoarea e încheiată.',
  review_off: 'Cererea de recenzie e oprită (Tablou de bord → Mesaje automate) sau nu are niciun canal bifat la Notificări → Ce se trimite și pe unde.',
  invalid_message: 'Mesaj necunoscut.',
  unknown_wildcard: 'Textul are o variabilă pe care mesajul ăsta nu o cunoaște. Folosește doar butoanele de sub text.',
  text_too_long: 'Textul e prea lung.',
  review_link_missing: 'Pune întâi linkul de recenzie Google în Aplicații → Linkuri.',
  review_already_sent: 'Clientul a primit deja cererea de recenzie pentru tunsoarea asta.',
  send_failed: 'Mesajul nu a putut fi trimis.',
  product_not_found: 'Produsul nu mai există.',
  stock_too_low: 'Nu e destul stoc (produsele s-au vândut sau folosit între timp).',
  stock_not_tracked: 'Produsul nu are stoc urmărit.',
  already_cancelled: 'E deja anulat.',
  gift_card_not_found: 'Nu există un card cadou activ cu acest cod.',
  gift_card_expired: 'Cardul cadou a expirat.',
  gift_card_empty: 'Pe cardul cadou nu mai sunt bani.',
  unsupported_media: 'Merg doar poze și clipuri MP4 sau MOV.',
  video_too_large: 'Clipul e prea mare (cel mult 95 MB).',
  video_needs_storage: 'Pentru clipuri trebuie pornit spațiul de fișiere (Cloudflare R2).',
  one_video_only: 'Un clip se postează singur, fără alte poze.',
  tiktok_video_only: 'Pe TikTok se pot posta doar clipuri.',
  media_required: 'Adaugă cel puțin o poză sau un clip.',
  targets_required: 'Bifează unde să plece postarea.',
  media_missing: 'O poză sau un clip nu mai există. Încarcă-l din nou.',
  account_missing: 'Unul dintre conturi a fost deconectat.',
  public_url_missing: 'Lipsește adresa publică a serverului (PUBLIC_URL).',
  post_already_sent: 'Postarea a plecat deja și nu se mai poate schimba.',
  post_in_progress: 'Postarea se trimite acum. Încearcă puțin mai târziu.',
  meta_not_configured: 'Lipsește aplicația Meta pe server.',
  tiktok_not_configured: 'Lipsește aplicația TikTok pe server.',
  social_key_missing: 'Lipsește cheia de criptare pe server.',
  invalid_date: 'Alege data și ora.',
  invalid_dates: 'Ziua de sfârșit e înaintea zilei de început.',
  empty_file: 'Fișierul e gol.',
  expo_not_connected: 'Conectează mai întâi Expo (pasul 1 de mai jos).',
  invalid_expo_token: 'Tokenul Expo nu pare corect. Copiază-l din nou, întreg.',
  invalid_key_id: 'Key ID are 10 caractere (litere mari și cifre).',
  invalid_issuer_id: 'Issuer ID nu pare corect. Îl găsești deasupra listei de chei, în App Store Connect.',
  invalid_p8: 'Fișierul cheii Apple nu pare corect. Alege fișierul .p8 descărcat de la Apple.',
  invalid_google_json: 'Fișierul Google nu pare corect. Alege fișierul .json al contului de serviciu.',
  invalid_version: 'Versiunea se scrie ca 1.0.1.',
  version_too_low: 'Versiunea trebuie să fie mai mare decât cea publicată acum.',
  ios_in_review: 'Apple verifică acum o versiune. Poți trimite una nouă după ce e aprobată.',
  release_running: 'O actualizare e deja în curs. Așteaptă să se termine.',
  invalid_version_ios: 'Versiunea iPhone se scrie ca 1.0.2 (sau lasă gol).',
  invalid_version_android: 'Versiunea Android se scrie ca 1.0.2 (sau lasă gol).',
  latest_below_min_ios: 'La iPhone, versiunea recomandată nu poate fi mai mică decât cea obligatorie.',
  latest_below_min_android: 'La Android, versiunea recomandată nu poate fi mai mică decât cea obligatorie.',
  invalid_domain: 'Adresa nu pare corectă. Scrie-o ca programari.tafbarbers.ro.',
  invalid_ga_id: 'Codul Google Analytics începe cu G- (de exemplu G-AB12CD34EF).',
  invalid_pixel_id: 'Meta Pixel ID are doar cifre.',
  invalid_ads_id: 'Codul Google Ads începe cu AW- și are cifre (de exemplu AW-123456789).',
  invalid_ads_label: 'Eticheta conversiei Google Ads are doar litere, cifre, - și _.',
  invalid_tiktok_id: 'TikTok Pixel ID are doar litere mari și cifre.',
  invalid_clarity_id: 'Codul Microsoft Clarity are doar litere și cifre (de exemplu abcd1234ef), îl găsiți în Clarity → Settings → Overview.',
  invalid_ga_secret: 'Cheia API secret din Google Analytics are doar litere, cifre, - și _ (o copiați din Google Analytics → Fluxuri de date → Measurement Protocol API secrets).',
  invalid_verification: 'Codul de verificare nu pare corect. Lipiți doar codul sau tot rândul <meta …>.',
  invalid_link: 'Fiecare link are nevoie de un nume și de o adresă corectă.',
  no_language: 'Alege cel puțin o limbă.',
  raffle_off: 'Pornește întâi tombola (bifează „Tombola pornită” și salvează).',
  raffle_no_prizes: 'Scrie cel puțin un premiu.',
  raffle_bad_prize: 'Premiul ales nu mai e în listă. Reîncarcă pagina.',
  raffle_future_week: 'Nu poți extrage pentru o săptămână care n-a început.',
  raffle_week_done: 'Săptămâna asta are deja toți câștigătorii. Poți anula o extragere ca să tragi din nou.',
  raffle_no_entries: 'Nu e niciun participant: niciun client programat în săptămâna aleasă care să aibă telefon și e-mail în fișă.',
  raffle_busy: 'Se face deja o extragere. Așteaptă câteva secunde.',
  raffle_prize_used: 'Premiul a fost deja dat la salon, extragerea nu se mai poate anula.',
  promo_invalid: 'Codul de reducere nu există sau e oprit.',
  promo_expired: 'Codul de reducere a expirat.',
  promo_used_up: 'Codul de reducere a fost folosit de câte ori era voie.',
  code_taken: 'Există deja un cod cu acest nume.',
  invalid_code: 'Codul poate avea 3–20 de litere, cifre sau cratimă.',
  invalid_count: 'Poți genera între 1 și 500 de coduri odată.',
  invalid_uses: 'Folosiri pe cod: un număr de la 1 în sus, sau gol pentru nelimitat.',
};
const pos = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null);

/** Propozițiile în plus din amănuntele erorii: câte încercări mai sunt, peste câte minute / secunde se poate încerca. */
function errorDetails(d: Record<string, unknown>): string {
  const out: string[] = [];
  const left = pos(d.attemptsLeft);
  if (left) out.push(left === 1 ? 'Mai ai o singură încercare.' : `Mai ai ${left} încercări.`);
  const min = pos(d.minutes);
  if (min) out.push(min === 1 ? 'Poți încerca din nou peste un minut.' : `Poți încerca din nou peste ${min} minute.`);
  const sec = pos(d.seconds);
  if (sec) out.push(`Poți cere alt cod peste ${sec} secunde.`);
  return out.join(' ');
}

/** Mesajul exact pentru o eroare: textul de la Apple / Google / Expo, ori mesajul codului + amănuntele (minute, încercări). */
export const errorText = (e: unknown) => {
  if (!(e instanceof ApiError)) return 'A apărut o problemă.';
  if (e.detail) return e.detail;
  const base = MESSAGES[e.code] ?? `A apărut o problemă (cod: ${e.code}). Dacă se repetă, trimite-ne codul.`;
  return [base, errorDetails(e.data)].filter(Boolean).join(' ');
};

/** Micșorează poza în browser (max `maxPx` pe latura mare) și o urcă. Întoarce adresa ei. */
export async function uploadImage(file: File, opts: { maxPx?: number; keepAlpha?: boolean; path?: string } = {}): Promise<string> {
  return ((await uploadImageTo(opts.path ?? '/v1/admin/media', file, opts)) as { url: string }).url;
}

/** Ca `uploadImage`, dar spre altă adresă; întoarce răspunsul serverului. */
export async function uploadImageTo(path: string, file: File, opts: { maxPx?: number; keepAlpha?: boolean } = {}): Promise<unknown> {
  const maxPx = opts.maxPx ?? 1000;
  const bmp = await createImageBitmap(file).catch(() => {
    throw new ApiError('unsupported_image', 400);
  });
  const k = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * k);
  canvas.height = Math.round(bmp.height * k);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const type = opts.keepAlpha ? 'image/png' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.85));
  if (!blob) throw new ApiError('unsupported_image', 400);
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': type, Authorization: `Bearer ${getToken()}` }, body: blob });
  } catch {
    throw new ApiError('network', 0);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(json?.error ?? 'server_error', res.status);
  return json;
}

/** Engleza, franceza și araba textelor (traduse automat la salvare; corectabile de mână): { en: { câmp: text }, fr: {…}, ar: {…} }. */
export type Translations = { en: Record<string, string>; fr: Record<string, string>; ar?: Record<string, string> };

export type Product = {
  translations?: Translations;
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string | null;
  stock: number | null;
  sort: number;
  active: boolean;
  forSale: boolean;
  unit: string;
  cost: number | null;
};
export type OrderStatus = 'new' | 'ready' | 'picked_up' | 'cancelled';
export type Order = {
  id: string;
  code: string;
  status: OrderStatus;
  total: number;
  note: string;
  paidAt?: string | null;
  payMethod?: string | null; // cash | card | transfer | online
  onlineStatus?: 'paid' | 'refunded' | 'to_refund' | null; // plata online după anulare: returnată singură sau de returnat
  createdAt: string;
  clientName: string;
  clientPhone: string;
  items: Array<{ productId: string; name: string; price: number; qty: number }>;
};

export type Appearance = {
  accent: string;
  background: string;
  logoUrl: string | null;
  title: string;
  welcome: { ro: string; en: string; fr: string; ar?: string };
  buttonText: string | null;
  text: string;
  muted: string;
  card: string | null;
  backgroundImage: string | null;
  backgroundDim: number;
};

// --- Tipuri (la fel ca răspunsurile serverului) ---

export type Service = {
  translations?: Translations;
  id: string;
  name: string;
  description: string;
  durationMin: number;
  price: number;
  color: string;
  imageUrl: string | null;
  sort: number;
  active: boolean;
  /** Îl văd doar membrii TAF Club (sau cei cu abonament activ). */
  membersOnly?: boolean;
  giftPackage?: boolean;
  /** „Extra fără timp” (ex. Spălat, Ceară pe față): se pune pe o programare, are preț, nu are durată. */
  addon?: boolean;
};
export type Hours = { weekday: number; start: number; end: number };
export type Barber = {
  translations?: Translations;
  id: string;
  name: string;
  role: string;
  bio: string;
  /** Porecla, apare lângă nume în aplicație. */
  nickname?: string;
  photoUrl: string | null;
  /** Culoarea frizerului în calendar (#RRGGBB); null = una din paleta implicită. */
  color: string | null;
  initials: string;
  sort: number;
  active: boolean;
  serviceIds: string[];
  /** Prețuri proprii în lei, doar unde diferă de prețul standard. */
  prices: Record<string, number>;
  durations?: Record<string, number>;
  hours: Hours[];
  /** Zilele cu program special (înlocuiesc programul săptămânal doar în ziua aceea); hours gol = zi liberă. */
  dayHours?: Array<{ day: string; hours: Array<{ start: number; end: number }> }>;
  /** Locația în care lucrează. */
  locationId: string | null;
  /** Albumul cu lucrări (tunsorile făcute), cele mai noi întâi; îl văd clienții la profilul frizerului. */
  album?: Array<{ id: string; url: string }>;
};
/** O locație a salonului (Setări → Locații). */
export type Location = {
  id: string;
  name: string;
  address: string;
  phone: string;
  photoUrl: string | null;
  active: boolean;
  sort: number;
  /** Coordonatele salonului, pentru notificarea „ești lângă salon”. */
  lat: number | null;
  lng: number | null;
  /** Câți frizeri activi lucrează aici. */
  barbers?: number;
  /** Câte programări viitoare (confirmate sau cereri) are (pentru avertismentul la dezactivare). */
  futureBookings?: number;
};
export type BookingExtra = { id: string; serviceId: string; name: string; durationMin: number; price: number; addon?: boolean };
export type Booking = {
  id: string;
  /** Clientul are poze sau descriere în TAF Identity (doar în lista din calendar). */
  identity?: boolean;
  clientId: string;
  barberId: string;
  serviceId: string;
  /** Servicii adăugate la aceeași programare (ex. Vopsit barbă); durata și prețul lor sunt incluse în end și price. */
  extras?: BookingExtra[];
  start: string;
  end: string;
  price: number;
  status: 'requested' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';
  source: string;
  note: string;
  clientName: string;
  clientPhone: string;
  /** „Client fără programare” (walk-in): fără cont și fără fișă; `clientName` e numele scris de echipă (sau „Client fără programare”). */
  walkIn?: boolean;
  serviceName: string;
  barberName: string;
  payment?: 'paid' | 'subscription' | null;
  paidAmount?: number | null;
  /** Servicii oferite cadou la închidere (0 lei), cu cât ar fi costat. */
  gifts?: Array<{ serviceId: string; name: string; value: number }>;
  /** Rest de plată lăsat aici și încă neîncasat (lei). */
  debtLeft?: number | null;
  onlinePaid?: number | null; // plătită cu cardul din aplicație, înainte de vizită
  onlineRefunded?: boolean;
  onlineCredited?: boolean; // anulată: plata a rămas sold în contul clientului
  payMethod?: string | null; // cash | card | transfer | online | app (= plata cerută în aplicație, încă neplătită)
  payRequest?: number | null; // suma cerută clientului în aplicație
  payDue?: number | null; // cât mai are clientul de plătit din aplicație
  tip?: number | null;
  cancelledBy?: 'client' | 'staff' | null;
  requestOutcome?: 'accepted' | 'refused' | 'expired' | null; // cererile cu aprobare: cum s-au încheiat
  refuseReason?: string | null;
  bonusId?: string | null;
  clientBirthday?: boolean;
  /** „Întârzii”: clientul a anunțat din aplicație cu câte minute întârzie, notița lui și când a anunțat. */
  lateMin?: number | null;
  lateNote?: string | null;
  lateAt?: string | null;
  /** Locația programării (a frizerului când s-a făcut). */
  locationId?: string | null;
  locationName?: string;
  /** Face parte dintr-o serie de programări repetate (id-ul primei programări). */
  seriesId?: string | null;
};
/** Istoricul unei programări: jurnalul, plățile și mesajele trimise clientului (panoul programării). */
export type BookingActivity = {
  /** Linkul programării pentru client (pagina cu ce, când, cu cine și unde). */
  link: string;
  log: Array<{ at: string; kind: string; by: string | null; detail?: Record<string, unknown> }>;
  payments: Array<{ at: string; kind: 'salon' | 'subscription' | 'request' | 'online' | 'refund'; amount: number | null; method?: string | null; tip?: number | null; gift?: number | null; status?: string; note?: string }>;
  messages: Array<{ at: string; kind: string; channel: string; status: string; error: string | null }>;
};
export type Plan = {
  translations?: Translations;
  id: string;
  name: string;
  description: string;
  price: number;
  periodDays: number;
  cuts: number | null;
  serviceIds: string[];
  sort: number;
  active: boolean;
  /** Poza arătată clientului în aplicație; null = fără. */
  photoUrl?: string | null;
  /** Câți clienți au reînnoirea automată cu cardul pornită pe acest plan. */
  renewing?: number;
};
export type Subscription = {
  id: string;
  planId: string | null;
  name: string;
  price: number;
  cutsTotal: number | null;
  cutsUsed: number;
  cutsLeft: number | null;
  serviceIds: string[];
  startsAt: string;
  endsAt: string;
  state: 'active' | 'upcoming' | 'expired' | 'used_up' | 'cancelled';
  note: string;
  createdAt: string;
  cancelledAt: string | null;
  createdByName?: string | null;
  client?: { id: string; name: string; phone: string };
  /** Abonament personalizat: serviciile alese, de câte ori și câte s-au folosit. null = abonament obișnuit. */
  items?: Array<{ serviceId: string; qty: number; used: number }> | null;
  /** Plata automată cu cardul (Stripe): null = plătit la salon sau o singură dată. `at` = următoarea plată; `ended` = abonamentul Stripe s-a încheiat. */
  renewal?: { on: boolean; at: string | null; price: number; failed: boolean; ended: boolean } | null;
};
/** Abonamentul personalizat: reducerea (%) după numărul de vizite, limitele, durata și serviciile care pot intra (gol = toate). */
export type CustomSubSettings = { enabled: boolean; discounts: Record<string, number>; minVisits: number; maxVisits: number; periodDays: number; serviceIds: string[] };
export type CustomQuote = { items: Array<{ serviceId: string; name: string; qty: number; price: number }>; visits: number; discount: number; fullPrice: number; price: number; periodDays: number; name: string };
export type Checkout = { booking: Booking; subscription: Subscription | null; bonuses: Bonus[] };
export type BonusKind = 'percent' | 'amount' | 'free' | 'other';
export type Reward = { title: string; kind: BonusKind; value: number | null; validDays: number | null };
export type ReferralSettings = { enabled: boolean; auto: boolean; toReferrer: boolean; toNew: boolean; standard: Reward; welcome: Reward };
export type Bonus = {
  id: string;
  title: string;
  kind: BonusKind;
  value: number | null;
  source: 'manual' | 'referral';
  status: 'active' | 'used' | 'expired';
  expiresAt: string | null;
  createdAt: string;
  usedAt: string | null;
  referralName?: string | null;
};
export type Referral = {
  newClient: { id: string; name: string; phone: string };
  referrer: { id: string; name: string; phone: string };
  createdAt: string;
  bonusTitle: string | null;
  /** Bonusul celui care a recomandat și al clientului nou, pentru această recomandare (null = nedat sau șters). */
  referrerBonus: ReferralBonus | null;
  newBonus: ReferralBonus | null;
};
export type ReferralBonus = { id: string; used: boolean; title: string };
export type ClientPhoto = { id: string; url: string; caption: string; createdAt?: string; addedBy?: string | null };
export type Client = {
  id: string;
  phone: string;
  name: string;
  email: string | null;
  lang: string;
  marketing: { sms: boolean; email: boolean; push: boolean };
  notes: string;
  createdAt: string;
  birthDate?: string | null;
  photoUrl?: string | null;
  identity?: { note: string; photos: ClientPhoto[]; staffPhotos?: ClientPhoto[] };
  beforeAfter?: Array<{ id: string; before: string; after: string; barberName: string | null; createdAt: string; serviceId?: string | null; showExample?: boolean; exampleConsentAt?: string | null; exampleConsentBy?: string | null; exampleWithdrawnAt?: string | null }>;
  bonuses?: Bonus[];
  subscriptions?: Subscription[];
  /** Cardurile cadou cumpărate de client sau primite pe numărul lui (fără cele anulate). */
  giftCards?: import('./pages/ClientWallet').ClientGiftCard[];
  /** Resturile de plată (neîncasate întâi, apoi istoricul). */
  debts?: import('./pages/ClientWallet').Debt[];
  /** Serviciile primite gratuit. */
  freeServices?: import('./pages/ClientWallet').FreeService[];
  referredBy?: { id: string; name: string } | null;
  referredCount?: number;
  /** Membru TAF Club acum (abonament activ sau bifat de mână) și bifa manuală. */
  clubMember?: boolean;
  clubManual?: boolean;
  /** Blocat din panou: nu intră în cont și nu se programează din aplicație sau de pe site. */
  blocked?: { at: string; reason: string } | boolean | null;
  visits?: number;
  lastVisit?: string | null;
  bookings?: Booking[];
};
export type Promo = {
  id: string;
  kicker: string;
  title: string;
  text: string;
  cta: string;
  icon: string;
  imageUrl: string | null;
  color: string | null;
  action: { type: 'service'; serviceId: string } | { type: 'url'; url: string } | { type: 'shop'; productId: string | null } | { type: 'book' } | { type: 'custom_sub' };
  translations: Record<string, Partial<Record<'kicker' | 'title' | 'text' | 'cta', string>>>;
  startsAt: string | null;
  endsAt: string | null;
  sort: number;
  active: boolean;
  /** Reducerea la serviciul din banner, cât e afișat; null = doar anunț. */
  discountPercent?: number | null;
};
export type Business = {
  translations?: Translations;
  name: string;
  /** Datele firmei, pentru regulamente: denumire, CUI, Registrul Comerțului, sediu, e-mail. */
  legalName?: string;
  cui?: string;
  regCom?: string;
  legalAddress?: string;
  legalEmail?: string;
  tagline: string;
  description?: string;
  address: string;
  phone: string;
  website: string;
  instagram: string;
  facebook?: string;
  tiktok?: string;
  youtube?: string;
  snapchat?: string;
  x?: string;
  googleRating?: number | string | null;
  googleReviews?: number | string | null;
  slotStepMin: number;
  cancelHours: number;
  /** Mutarea din aplicație de către client: până cu atâtea ore înainte. */
  moveHours?: number;
  minLeadMin?: number;
  maxDaysAhead?: number;
  cancellationPolicy?: string;
  /** Programările din aplicație cer aprobare (doar pentru frizerii din listă; listă goală = toți). */
  requireApproval?: boolean;
  approvalBarberIds?: string[];
};
export type Perm = 'bookings_all' | 'bookings_create' | 'bookings_manage' | 'clients' | 'contacts' | 'timeoff' | 'stats' | 'reports' | 'shop';
export type Role = 'org_admin' | 'location_admin' | 'barber';
export const ROLE_LABELS: Record<Role, string> = {
  org_admin: 'Administrator de organizație',
  location_admin: 'Administrator de locație',
  barber: 'Frizer',
};
export const ROLE_HELP: Record<Role, string> = {
  org_admin: 'Vede și schimbă tot, inclusiv setările, serviciile și echipa.',
  location_admin: 'Vede programările, concediile, statisticile și rapoartele locației lui, cu datele de contact ale clienților. Nu importă și nu exportă clienții și nu schimbă setările afacerii.',
  barber: 'Își vede programările, caută clienți și le completează fișa. Fără telefon și e-mail, dacă nu bifezi.',
};
// `onlinePayments`: plata cu cardul în aplicație (Stripe) e pornită; altfel „Cere plata în aplicație” nu apare.
// `locationId`: locația administratorului de locație (null = toate).
export type Me = { id: string; email: string; name: string; barberId: string | null; barberPhotoUrl?: string | null; barberProfile?: { bio: string; nickname: string; rank: string } | null; role?: Role; owner: boolean; permissions: Record<Perm, boolean>; locationId?: string | null; onlinePayments?: boolean };
/** Rangurile propuse pentru frizeri (se poate scrie și altul). */
export const RANKS = ['Ucenic', 'Junior Barber', 'Barber', 'Senior Barber', 'Master Barber', 'Top Barber', 'Art Director'];
export const PERM_LABELS: Record<Perm, string> = {
  bookings_all: 'Vede programările tuturor frizerilor',
  bookings_create: 'Adaugă programări',
  bookings_manage: 'Anulează și marchează programări (finalizată, neprezentare)',
  clients: 'Caută clienți, le vede fișa și istoricul',
  contacts: 'Vede telefonul și e-mailul clienților',
  timeoff: 'Își pune singur concedii și pauze',
  stats: 'Vede încasările',
  reports: 'Vede tabloul de bord și rapoartele (și le descarcă în Excel)',
  shop: 'Vede și pregătește comenzile din magazin',
};
export type TimeOff = { id: number; barberId: string | null; start: string; end: string; reason: string };
export type Campaign = {
  translations?: Translations;
  id: string;
  channel: 'push' | 'email' | 'sms';
  audience?: 'marketing' | 'all';
  title: string;
  body: string;
  status: string;
  scheduled_at: string | null;
  sent_at: string | null;
  recipients: number;
  created_at: string;
};
/** `membersOnly`: ora e în intervalul „Doar membri TAF Club”. */
export type Slot = { start: string; end: string; barberId: string; membersOnly?: boolean };
export type BlockKind = 'lunch' | 'off' | 'education' | 'other' | 'members';
export const BLOCK_KINDS: Array<{ kind: BlockKind; label: string; help: string; color: string }> = [
  { kind: 'lunch', color: '#F2A541', label: 'Pauză de masă', help: 'Orele dispar din programările online.' },
  { kind: 'off', color: '#8B8B94', label: 'Liber', help: 'Orele dispar din programările online.' },
  { kind: 'education', color: '#3E7BFA', label: 'Educațional', help: 'Curs, training. Orele dispar din programările online.' },
  { kind: 'other', color: '#8E4EC6', label: 'Altceva', help: 'Cu un nume ales de tine. Orele dispar din programările online.' },
  { kind: 'members', color: '#D4AF37', label: 'Doar membri TAF Club', help: 'Orele rămân libere doar pentru clienții cu abonament activ sau marcați ca membri.' },
];
export const blockKind = (k: BlockKind) => BLOCK_KINDS.find((x) => x.kind === k) ?? BLOCK_KINDS[3];
export type Block = {
  id: string;
  barberId: string | null;
  kind: BlockKind;
  label: string;
  customLabel: string;
  repeat: boolean;
  day: string | null;
  weekdays: number[];
  start: string;
  end: string;
  fromDay: string | null;
  untilDay: string | null;
  skipDays?: string[];
};
export type BlockOccurrence = { blockId: string; barberId: string | null; kind: BlockKind; label: string; repeat: boolean; day: string; start: string; end: string };

/** Programul frizerului într-o zi: cel special pus pe data asta, dacă există, altfel cel săptămânal. */
export function hoursOn(b: Pick<Barber, 'hours' | 'dayHours'>, day: string): Hours[] {
  const [y, m, d] = day.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const own = b.dayHours?.find((x) => x.day === day);
  return own ? own.hours.map((h) => ({ weekday, start: h.start, end: h.end })) : b.hours.filter((h) => h.weekday === weekday);
}
