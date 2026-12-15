import type { Env } from './env';
import { tryLock, unlock } from './db';
import { EMAIL_WORDS, langKey, publicBase, sendBrandEmail } from './emailLayout';
import { sendPush, sendSms } from './notify';
import { iso } from './time';
import { LANGS, langOf, lookupAll } from './contentI18n';
import { channelSql, cleanFilter, filterSql, personalize } from './campaignAudience';

/** Câți destinatari se trimit dintr-o rulare; restul îi ia cron-ul la următoarele rulări (limita de cereri a unui Worker). */
const BATCH = 100;

/**
 * Trimite (sau continuă) o campanie către clienții care au acceptat canalul. Merge pe bucăți: fiecare destinatar e trecut
 * în jurnal, iar o rulare nouă (cron-ul, la 5 minute, sau „Reia trimiterea”) sare peste cei care au primit-o deja,
 * așa că o trimitere întreruptă se continuă fără ca cineva să primească mesajul de două ori.
 */
export async function runCampaign(env: Env, id: string) {
  // O singură rulare odată pe campanie (trimiterea din panou și cron-ul se pot suprapune).
  if (!(await tryLock(env, `campaign:${id}`, 5 * 60_000))) return;
  try {
    const cmp = await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(id).first<{
      id: string;
      channel: 'push' | 'email' | 'sms';
      title: string;
      body: string;
      status: string;
      audience: string | null;
      filter: string | null;
    }>();
    if (!cmp || cmp.status !== 'sending') return;
    // Fiecare client primește campania în limba aplicației lui (traducerea făcută la salvare; altfel româna).
    const tr = await lookupAll(env, [cmp.title, cmp.body]);
    const text = (lang: string | null | undefined) => {
      const l = langOf(lang);
      const m = l === 'ro' ? null : tr[l];
      // Araba, cât timp nu e tradusă încă, se arată în engleză.
      const alt = l === 'ar' ? tr.en : null;
      const pick = (s: string) => m?.get(s) || alt?.get(s) || s;
      return { title: pick(cmp.title), body: pick(cmp.body) };
    };
    // Cui se trimite: filtrul ales în panou (toți / un client / condiții) + cine poate primi pe canal.
    const { sql: fSql, args } = filterSql(cleanFilter(cmp.filter ? JSON.parse(cmp.filter) : null), iso(new Date()));
    const who = `${fSql} AND ${channelSql(cmp.channel, cmp.audience !== 'all')}`;
    const idArg = `?${args.length + 1}`;
    const notYet = `NOT EXISTS (SELECT 1 FROM message_log m WHERE m.campaign_id = ${idArg} AND m.recipient = %s)`;
    // „{nume}” în text: fiecare client își primește prenumele.
    const named = /\{nume\}/i.test(cmp.title + cmp.body);
    const forClient = (lang: string | null, name: string | null) => {
      const m = text(lang);
      return named ? { title: personalize(m.title, name), body: personalize(m.body, name) } : m;
    };
    let left = 0;
    if (cmp.channel === 'push') {
      const t = await env.DB.prepare(
        `SELECT p.token, c.lang, c.name FROM push_tokens p JOIN clients c ON c.id = p.client_id WHERE ${who} AND ${notYet.replace('%s', 'p.token')} LIMIT ${BATCH * 3}`,
      )
        .bind(...args, id)
        .all<{ token: string; lang: string; name: string | null }>();
      if (named) {
        for (const x of t.results) {
          const m = forClient(x.lang, x.name);
          await sendPush(env, { kind: 'campaign', campaignId: id }, [x.token], m.title, m.body, { campaignId: id });
        }
      } else {
        for (const l of LANGS) {
          const tokens = t.results.filter((x) => langOf(x.lang) === l).map((x) => x.token);
          if (tokens.length) await sendPush(env, { kind: 'campaign', campaignId: id }, tokens, text(l).title, text(l).body, { campaignId: id });
        }
      }
      left = t.results.length >= BATCH * 3 ? 1 : 0;
    } else if (cmp.channel === 'email') {
      const r = await env.DB.prepare(
        `SELECT c.email, max(c.lang) AS lang, max(c.name) AS name FROM clients c WHERE ${who} AND ${notYet.replace('%s', 'c.email')} GROUP BY c.email LIMIT ${BATCH}`,
      )
        .bind(...args, id)
        .all<{ email: string; lang: string; name: string | null }>();
      for (const x of r.results) {
        const m = forClient(x.lang, x.name);
        await sendBrandEmail(env, { kind: 'campaign', recipient: x.email, campaignId: id }, m.title, {
          lang: x.lang,
          title: m.title,
          body: m.body,
          transactional: false,
          button: publicBase(env) ? { label: EMAIL_WORDS[langKey(x.lang)].book, url: publicBase(env) } : undefined,
        });
      }
      left = r.results.length >= BATCH ? 1 : 0;
    } else {
      const r = await env.DB.prepare(`SELECT c.phone, c.lang, c.name FROM clients c WHERE ${who} AND ${notYet.replace('%s', 'c.phone')} LIMIT ${BATCH}`)
        .bind(...args, id)
        .all<{ phone: string; lang: string; name: string | null }>();
      for (const x of r.results) await sendSms(env, { kind: 'campaign', recipient: x.phone, campaignId: id }, forClient(x.lang, x.name).body);
      left = r.results.length >= BATCH ? 1 : 0;
    }
    // Câți au primit-o până acum; „Trimisă” abia când nu mai e nimeni de trimis.
    const n = await env.DB.prepare(`SELECT count(DISTINCT recipient) AS n FROM message_log WHERE campaign_id = ? AND status = 'sent'`).bind(id).first<{ n: number }>();
    await env.DB.prepare(`UPDATE campaigns SET status = ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END, recipients = ? WHERE id = ? AND status = 'sending'`)
      .bind(left ? 'sending' : 'sent', left ? 'sending' : 'sent', iso(new Date()), n?.n ?? 0, id)
      .run();
  } catch (e) {
    console.error('campaign failed', id, e);
    await env.DB.prepare(`UPDATE campaigns SET status = 'failed' WHERE id = ?`).bind(id).run();
  } finally {
    await unlock(env, `campaign:${id}`);
  }
}
