import { notifyBooking, BOOKING_SELECT, expireRequests } from './bookings';
import { booking, type BookingRow } from './db';
import type { Env } from './env';
import { runCampaign } from './campaigns';
import { runAnnounce } from './announce';
import { greetBirthdays } from './birthday';
import { channelsFor, sendLastMinute, sendWinback } from './growth';
import { formatLocal, iso } from './time';
import { runSocial } from './social';
import { checkWaitlist } from './waitlist';
import { translateAllOnce } from './translateAll';
import { advanceReleases } from './stores';
import { alertServerErrors, markCronRun, recordServerError } from './serverErrors';
import { applyRetention, retentionDue } from './retention';
import { cleanInactive } from './inactive';
import { sendTaskReminders } from './taskReminders';
import { runBarberlyPush } from './barberlyPush';
import { autoFixAppAccountsHourly } from './appAccountsCheck';

/**
 * Rulează la fiecare 5 minute: reminder-e (24h și 2h înainte), cererile de programare expirate, lista de așteptare, campanii programate, urări de ziua clientului,
 * „Ne e dor de tine”, ore libere de ultim moment, traducerea conținutului care nu e încă tradus,
 * curățenie (sesiuni și coduri expirate; o dată pe zi, datele vechi după termenele de păstrare). Fiecare reminder se marchează înainte de trimitere,
 * ca o rulare suprapusă să nu-l trimită de două ori.
 */
import { autoReviewRequests, syncGoogleRating } from './googleReviews';

export async function scheduled(env: Env) {
  const now = Date.now();
  try {
    await expireRequests(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: expire requests failed', e);
  }
  // Lista de așteptare: după cererile expirate (care eliberează ore); prinde și orele eliberate de schimbări de program.
  try {
    await checkWaitlist(env, { now: new Date(now) });
  } catch (e) {
    await recordServerError(env, 'cron: waitlist failed', e);
  }
  // O eroare la reminder-e nu oprește restul pașilor (campanii, urări, curățenie).
  try {
    await reminders(env, 'reminder_24h', 'reminder_24h_at', now + 23.5 * 3_600_000, now + 24 * 3_600_000);
  } catch (e) {
    await recordServerError(env, 'cron: reminders 24h failed', e);
  }
  try {
    await reminders(env, 'reminder_2h', 'reminder_2h_at', now, now + 2 * 3_600_000);
  } catch (e) {
    await recordServerError(env, 'cron: reminders 2h failed', e);
  }

  try {
    await env.DB.prepare(`UPDATE campaigns SET status = 'sending' WHERE status = 'scheduled' AND scheduled_at <= ?`).bind(iso(new Date(now))).run();
    // Campaniile care se trimit (pornite acum sau rămase la jumătate): următoarea bucată de destinatari.
    const sending = await env.DB.prepare(`SELECT id FROM campaigns WHERE status = 'sending' ORDER BY created_at LIMIT 5`).all<{ id: string }>();
    for (const c of sending.results) await runCampaign(env, c.id);
  } catch (e) {
    await recordServerError(env, 'cron: campaigns failed', e);
  }

  // Recenzii Google: nota citită din Google (de două ori pe zi) și cererile automate după tunsoare.
  try {
    await syncGoogleRating(env);
  } catch (e) {
    await recordServerError(env, 'cron: google rating failed', e);
  }
  try {
    await autoReviewRequests(env, now);
  } catch (e) {
    await recordServerError(env, 'cron: review requests failed', e);
  }

  // Conturile din aplicație: fișele aceluiași om cu numărul scris diferit (ex. din Barberly) se îmbină în cont, o dată pe oră,
  // ca programările de pe ele să apară în aplicație.
  try {
    await autoFixAppAccountsHourly(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: app accounts check failed', e);
  }

  // Anunțul despre trecerea din Barberly: tranșa zilei pe e-mail (oprit până îl pornește proprietarul).
  try {
    await runAnnounce(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: announce failed', e);
  }

  // Calendarul invers: programările noastre noi, mutate sau anulate ajung și în Barberly (cât timp se lucrează pe ambele).
  try {
    await runBarberlyPush(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: barberly push failed', e);
  }

  // Taskurile frizerilor pe telefon, la începutul și la sfârșitul programului (pentru personal: nu intră sub pauza mesajelor către clienți).
  try {
    await sendTaskReminders(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: task reminders failed', e);
  }

  try {
    await greetBirthdays(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: birthday greetings failed', e);
  }
  try {
    await sendWinback(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: winback failed', e);
  }
  try {
    await sendLastMinute(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: last minute failed', e);
  }
  try {
    await runSocial(env, new Date(now));
  } catch (e) {
    await recordServerError(env, 'cron: social posts failed', e);
  }

  // Textele din panou netraduse încă în engleză, franceză și arabă (o dată, pe bucăți, până nu mai lipsește nimic).
  try {
    await translateAllOnce(env);
  } catch (e) {
    await recordServerError(env, 'cron: translations failed', e);
  }

  // Actualizările aplicației pornite din panou: starea construirii și, la iOS, trimiterea la verificare la Apple.
  try {
    await advanceReleases(env);
  } catch (e) {
    await recordServerError(env, 'cron: app releases failed', e);
  }

  // Erorile de mai sus (și cele din cererile ultimei ore): proprietarul primește anunț, cel mult o dată pe oră.
  try {
    await alertServerErrors(env, new Date(now));
  } catch (e) {
    console.error('error alert failed', e);
  }
  await markCronRun(env, new Date(now));

  // Datele vechi se șterg după termenele din politica de confidențialitate (o dată pe zi).
  if (retentionDue(now)) {
    try {
      await applyRetention(env, now);
    } catch (e) {
      await recordServerError(env, 'cron: retention failed', e);
    }
    try {
      await cleanInactive(env, now);
    } catch (e) {
      await recordServerError(env, 'cron: inactive accounts failed', e);
    }
  }

  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(iso(new Date(now))),
    env.DB.prepare('DELETE FROM otp_codes WHERE expires_at < ?').bind(iso(new Date(now - 3_600_000))),
    // Greșelile de parolă vechi (fereastra și blocarea țin 15 minute).
    env.DB.prepare('DELETE FROM login_failures WHERE first_at < ? AND (locked_until IS NULL OR locked_until < ?)').bind(iso(new Date(now - 3_600_000)), iso(new Date(now))),
  ]);
  // Conectorul Claude (mcp.ts): codurile și cheile de reînnoire expirate. Separat: nu oprește curățenia de mai sus înainte de migrarea 0083.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').bind(iso(new Date(now))),
    env.DB.prepare('DELETE FROM oauth_refresh WHERE expires_at < ?').bind(iso(new Date(now))),
  ]).catch(() => undefined);
}

async function reminders(
  env: Env,
  kind: 'reminder_24h' | 'reminder_2h',
  col: 'reminder_24h_at' | 'reminder_2h_at',
  from: number,
  to: number,
) {
  // Reminder-ul oprit (Tablou de bord → Mesaje automate): nu pleacă nici pentru programările făcute deja.
  // Programările nu se marchează, așa că dacă îl repornește, cele încă în fereastră îl primesc.
  if (!(await channelsFor(env, kind))) return;
  // Programările făcute deja în fereastra de 24h primesc doar reminder-ul de 2h (dacă au fost făcute cu cel puțin 2 ore
  // înainte); cele create cu mai puțin de 30 de minute înainte nu mai primesc nimic (au primit confirmarea).
  // La o cerere acceptată contează momentul acceptării (atunci a plecat confirmarea), nu cel al cererii.
  // Cel de 2h pleacă doar dacă programarea exista deja cu 2 ore înainte: una făcută mai târziu (ex. la 10:20 pentru 12:00)
  // are confirmarea proaspătă, iar un reminder la o oră după ea ar fi un SMS în plus.
  const lead = kind === 'reminder_2h' ? `AND coalesce(b.request_answered_at, b.created_at) <= strftime('%Y-%m-%dT%H:%M:%SZ', b.starts_at, '-2 hours')` : '';
  const rows = await env.DB.prepare(
    `${BOOKING_SELECT} WHERE b.status = 'confirmed' AND b.${col} IS NULL AND b.starts_at > ? AND b.starts_at <= ?
     AND coalesce(b.request_answered_at, b.created_at) <= ? ${lead}`,
  )
    .bind(iso(new Date(from)), iso(new Date(to)), iso(new Date(Date.now() - 30 * 60_000)))
    .all<BookingRow>();
  for (const r of rows.results) {
    const at = iso(new Date());
    const claimed = await env.DB.prepare(`UPDATE bookings SET ${col} = ? WHERE id = ? AND ${col} IS NULL`)
      .bind(at, r.id)
      .run();
    if (!claimed.meta.changes) continue;
    const b = booking(r);
    let sent = null;
    try {
      sent = await notifyBooking(env, b, kind);
    } catch (e) {
      await recordServerError(env, `cron: reminder ${r.id}`, e);
    }
    // N-a plecat pe niciun canal (ex. SMS-ul a dat eroare): se reîncearcă la următoarea rulare, cât timp e în fereastră,
    // de cel mult 3 ori (după încercările eșuate din jurnal), ca o eroare care ține să nu trimită la nesfârșit.
    if (sent && !sent.off && !sent.sms && !sent.push && !sent.email) {
      const failed = await env.DB.prepare(`SELECT count(*) AS n FROM message_log WHERE booking_id = ? AND kind = ? AND status = 'failed'`)
        .bind(r.id, kind)
        .first<{ n: number }>();
      if ((failed?.n ?? 0) < 3) await env.DB.prepare(`UPDATE bookings SET ${col} = NULL WHERE id = ? AND ${col} = ?`).bind(r.id, at).run();
    }
  }
}
