import { normalizePhone } from './auth';
import { getBooking } from './bookings';
import { getSetting, setSetting } from './db';
import { sendBrandEmail } from './emailLayout';
import type { Env } from './env';
import { sendPush, sendSms } from './notify';
import { formatLocal, localDay } from './time';

// Anunțul pentru proprietar la fiecare plată cu cardul primită (programare, card cadou, comandă, abonament):
// notificare în aplicația echipei, e-mail și SMS. Se pornește/oprește din panou: Setări → Plăți online → „Anunță-mă la fiecare plată”.
// E un mesaj către echipă, nu către client: merge și cât timp mesajele automate către clienți sunt oprite.
// Numărul pentru SMS e al proprietarului și nu apare nicăieri la clienți.

export type PaymentAlertSettings = { push: boolean; email: boolean; sms: boolean; phone: string; extraEmail: string };
export const PAYMENT_ALERT_DEFAULT: PaymentAlertSettings = { push: true, email: true, sms: true, phone: '', extraEmail: '' };

export const getPaymentAlert = (env: Env) => getSetting<PaymentAlertSettings>(env, 'payment_alert', PAYMENT_ALERT_DEFAULT);

/** Din panou. Telefonul se scrie în forma +40…; e-mailul în plus e opțional. */
export async function savePaymentAlert(env: Env, body: Partial<PaymentAlertSettings>) {
  const cur = await getPaymentAlert(env);
  const phoneRaw = typeof body.phone === 'string' ? body.phone.trim() : cur.phone;
  const extra = typeof body.extraEmail === 'string' ? body.extraEmail.trim().toLowerCase() : cur.extraEmail;
  const next: PaymentAlertSettings = {
    push: typeof body.push === 'boolean' ? body.push : cur.push,
    email: typeof body.email === 'boolean' ? body.email : cur.email,
    sms: typeof body.sms === 'boolean' ? body.sms : cur.sms,
    phone: phoneRaw ? normalizePhone(phoneRaw) : '',
    extraEmail: extra && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(extra) ? extra.slice(0, 200) : '',
  };
  await setSetting(env, 'payment_alert', next);
  return next;
}

export type PaidItem = { kind: 'booking' | 'order' | 'gift' | 'sub'; ref: string; clientId: string | null; amount: number; renewal?: boolean; credit?: boolean; flagged?: boolean };

const lei = (bani: number) => `${(bani / 100).toFixed(2).replace(/\.00$/, '').replace('.', ',')} lei`;

/** Ce s-a plătit, în cuvinte: titlul scurt, rândurile de detalii și programarea (dacă e una). */
async function describe(env: Env, p: PaidItem) {
  const tz = env.TIMEZONE || 'Europe/Bucharest';
  const client = p.clientId
    ? await env.DB.prepare('SELECT name FROM clients WHERE id = ?').bind(p.clientId).first<{ name: string | null }>()
    : null;
  let clientName = client?.name?.trim() || 'Client';
  const details: Array<[string, string]> = [];
  let what = '';
  let booking: Awaited<ReturnType<typeof getBooking>> = null;
  if (p.kind === 'booking') {
    booking = await getBooking(env, p.ref);
    if (booking) {
      clientName = booking.clientName?.trim() || clientName;
      const svc = [booking.serviceName ?? '', ...(booking.extras ?? []).map((e) => e.name)].filter(Boolean).join(' + ');
      what = `Programare: ${svc || 'serviciu'}`;
      details.push(['Serviciu', svc || '—'], ['Frizer', booking.barberName ?? '—'], ['Când', formatLocal(tz, booking.start, 'ro')]);
    } else what = 'Programare';
  } else if (p.kind === 'gift') {
    // Card cadou, pachetul de sezon (ex. Experiența TAF) sau voucher cumpărat de pe site (cumpărătorul poate fi fără cont).
    const g = await env.DB.prepare('SELECT code, recipient_name, package_name, web_buyer_name FROM gift_cards WHERE id = ?')
      .bind(p.ref)
      .first<{ code: string | null; recipient_name: string | null; package_name: string | null; web_buyer_name: string | null }>();
    if (!p.clientId && g?.web_buyer_name) clientName = g.web_buyer_name;
    what = g?.package_name ? `Pachet cadou „${g.package_name}”` : `Card cadou${g?.code ? ` ${g.code}` : ''}`;
    if (g?.recipient_name) details.push(['Pentru', g.recipient_name]);
  } else if (p.kind === 'order') {
    what = `Comandă magazin ${p.ref.slice(-5).toUpperCase()}`;
  } else {
    const s = await env.DB.prepare('SELECT name FROM subscriptions WHERE id = ?').bind(p.ref).first<{ name: string | null }>();
    what = `Abonament${s?.name ? `: ${s.name}` : ''}${p.renewal ? ' (reînnoire automată)' : ''}`;
  }
  details.unshift(['Client', clientName], ['Sumă', lei(p.amount)]);
  return { clientName, what, details, booking, day: booking ? localDay(tz, new Date(booking.start)) : null };
}

/**
 * Anunță proprietarul (și frizerul programării, în aplicația echipei) că a intrat o plată cu cardul.
 * Nu aruncă niciodată: plata e deja înregistrată, anunțul e doar în plus.
 */
export async function alertPayment(env: Env, p: PaidItem): Promise<void> {
  try {
    const st = await getPaymentAlert(env);
    if (!st.push && !st.email && !st.sms) return;
    const d = await describe(env, p);
    const title = `💳 Plată cu cardul: ${lei(p.amount)}${p.credit ? ' (trecută în sold)' : p.flagged ? ' (de returnat de tine)' : ''}`;
    const line = `${d.clientName} · ${d.what}${d.booking ? ` · ${d.details.find(([k]) => k === 'Când')?.[1] ?? ''}` : ''}`;
    const jobs: Promise<unknown>[] = [];

    if (st.push) {
      // Proprietarii, plus frizerul programării (să știe că clientul a plătit deja).
      const rows = await env.DB.prepare(
        `SELECT DISTINCT t.token FROM staff_push_tokens t JOIN admins a ON a.id = t.admin_id WHERE a.role = 'org_admin' OR (? != '' AND a.barber_id = ?)`,
      )
        .bind(d.booking?.barberId ?? '', d.booking?.barberId ?? '')
        .all<{ token: string }>();
      const tokens = rows.results.map((r) => r.token);
      if (tokens.length) {
        jobs.push(
          sendPush(env, { kind: 'staff_paid' }, tokens, title, line, {
            staff: '1',
            ...(d.booking && { bookingId: d.booking.id }),
            ...(d.day && { day: d.day }),
          }),
        );
      }
    }

    if (st.email) {
      const owners = await env.DB.prepare(`SELECT email FROM admins WHERE role = 'org_admin' AND email != ''`).all<{ email: string }>();
      const to = [...new Set([...owners.results.map((o) => o.email.toLowerCase()), st.extraEmail].filter(Boolean))];
      const body = p.credit
        ? 'Plata a venit pentru ceva care nu mai putea fi plătit (anulat, plătit deja sau altă sumă). Banii NU s-au returnat: au rămas sold în contul clientului și se folosesc singuri la următoarea lui programare.\n\nDacă vrei să-i returnezi pe card: panou → Plăți online → „Returnează pe card”.'
        : p.flagged
          ? 'Plata a venit pentru ceva care nu mai putea fi plătit, iar cumpărătorul nu are cont în aplicație. Banii NU s-au returnat: plata apare „De returnat” în panou → Plăți online. O returnezi din contul Stripe și apeși „Am returnat-o”.'
          : d.booking
          ? 'Clientul a plătit cu cardul înainte de vizită. În calendar programarea are eticheta „💳 Plătit”, deci la salon nu mai trebuie încasată.\n\nDacă programarea se anulează, banii nu se returnează singuri: rămân sold în contul clientului pentru următoarea programare. Doar tu îi poți returna pe card, din panou → Plăți online.'
          : 'Plata a intrat în contul Stripe. Toate plățile online sunt în panou: Plăți online. Dacă se anulează, banii nu se returnează singuri: rămân sold în contul clientului.';
      for (const r of to) {
        jobs.push(sendBrandEmail(env, { kind: 'staff_paid', recipient: r }, title, { lang: 'ro', title, body, details: d.details, transactional: true, button: { label: 'Deschide panoul', url: 'https://panou.tafbarbers.ro/#/payments' } }));
      }
    }

    if (st.sms && st.phone) {
      jobs.push(sendSms(env, { kind: 'staff_paid', recipient: st.phone }, `TAF Barbers: plata cu cardul ${lei(p.amount)}. ${line}`));
    }

    await Promise.allSettled(jobs);
  } catch (e) {
    console.error('alertPayment', p.kind, p.ref, e);
  }
}
