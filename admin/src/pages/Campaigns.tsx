import { useEffect, useRef, useState } from 'react';
import { api, type Barber, type Campaign, type Client, type Me, type Translations } from '../api';
import { emptyTr, Loading, Modal, TranslationFields, useAction, useLoad } from '../ui';
import { date, time } from '../util';

type Channel = 'push' | 'email' | 'sms';
type Cond = { notSinceDays: string; withinDays: string; minVisits: string; barberId: string; noUpcoming: boolean; neverVisited: boolean };
type Preview = { total: number; recipients: number; omitted: number; noContact: number; noConsent: number; blocked: number };
type Template = { name: string; title: string; body: string };
type Report = {
  campaign: Campaign & { filter: string | null };
  rows: Array<{ recipient: string; status: string; error: string | null; created_at: string; name: string | null; phone: string | null }>;
};

const CHANNELS: Record<Channel, { label: string; text: string; max: number; hint: string }> = {
  push: { label: 'Notificare push', text: 'Text push', max: 300, hint: 'Afișat sub numele aplicației. Majoritatea telefoanelor afișează primele două rânduri, circa 110 caractere; restul se vede când clientul deschide notificarea.' },
  email: { label: 'E-mail', text: 'Text e-mail', max: 5000, hint: 'Merge doar la clienții care și-au pus e-mailul și au acceptat ofertele pe e-mail.' },
  sms: { label: 'SMS', text: 'Text SMS', max: 320, hint: 'Se plătește per mesaj la SMS Advert (160 de caractere = 1 SMS). Merge doar la cei care au acceptat ofertele prin SMS.' },
};
const STATUS: Record<string, string> = { draft: 'Ciornă', scheduled: 'Programată', sending: 'Se trimite', sent: 'Trimisă', failed: 'Eșuată' };
const noCond = (): Cond => ({ notSinceDays: '', withinDays: '', minVisits: '', barberId: '', noUpcoming: false, neverVisited: false });

/** Texte gata făcute („Alegeți un șablon”); șabloanele salvate de tine apar deasupra lor. */
const BUILT_IN: Template[] = [
  {
    name: 'Sărbători: programează-te din timp',
    title: 'Nu lăsa tunsoarea pe ultima zi! 🎄',
    body: 'Decembrie e cea mai aglomerată lună la TAF Barbers și locurile bune dispar repede. Nu lăsa tunsoarea pe ultima zi! Alege acum ora care îți convine, la Florin sau Andrei, și intră în sărbători arătând impecabil. Durează 30 de secunde din aplicație. ✂️',
  },
  {
    name: 'Sărbători: programul salonului',
    title: 'Programul nostru de sărbători 📅',
    body: 'Ca să nu rămâi fără loc, ține minte programul: 24 decembrie lucrăm până la 13:00, 25-27 decembrie suntem închiși, 31 decembrie până la 17:00, iar 1-3 ianuarie închis. Zilele dinainte de Crăciun se umplu primele, așa că rezervă-ți acum locul din aplicație. 🎄',
  },
  {
    name: 'Crăciun fericit',
    title: 'Crăciun fericit de la TAF Barbers! 🎄',
    body: 'Îți dorim un Crăciun liniștit, cu masa plină, cu oameni dragi în jur și cu clipe care rămân în suflet. Îți mulțumim că ne-ai trecut pragul anul acesta și că ai avut încredere în noi. Ne revedem din 28 decembrie, cu foarfecele pregătite! 🎅',
  },
  {
    name: 'Ultimele locuri din an',
    title: 'Intră proaspăt tuns în 2027! ✨',
    body: 'Ultimele zile din 2026 și ultimele locuri libere! Mai lucrăm pe 29 și 30 decembrie, iar pe 31 până la 17:00. Fă-ți o ultimă tunsoare în anul acesta și intră în 2027 proaspăt, încrezător și gata de tot ce urmează. Rezervă acum din aplicație! ✨',
  },
  {
    name: 'La mulți ani',
    title: 'La mulți ani! 🥂',
    body: 'La mulți ani! Îți mulțumim că ai ales TAF Barbers în 2026. Fiecare vizită, fiecare recomandare și fiecare zâmbet au contat enorm pentru noi. Îți dorim un 2027 cu sănătate, succes și motive de bucurie. Ne revedem din 4 ianuarie, cu forțe noi! 🥂',
  },
  {
    name: 'Ne e dor de tine',
    title: '{nume}, ne e dor de tine! ✂️',
    body: 'A trecut ceva vreme de la ultima tunsoare. Hai să te aranjăm din nou: alege ora care îți convine direct din aplicație, durează 30 de secunde.',
  },
  {
    name: 'Locuri libere azi',
    title: 'Avem locuri libere azi 💈',
    body: 'Ți-ai dorit o tunsoare fără să aștepți? Azi mai avem câteva locuri libere. Intră în aplicație și rezervă-ți ora acum, până nu le ia altcineva.',
  },
];

export function CampaignsPage(_: { me: Me }) {
  const [view, setView] = useState<{ k: 'list' } | { k: 'new' } | { k: 'done'; n: number; scheduledAt: string | null; id: string } | { k: 'report'; id: string }>({ k: 'list' });
  if (view.k === 'new') return <NewCampaign onBack={() => setView({ k: 'list' })} onDone={(id, n, scheduledAt) => setView({ k: 'done', id, n, scheduledAt })} />;
  if (view.k === 'done')
    return (
      <>
        <button className="link" onClick={() => setView({ k: 'list' })}>
          ‹ Campanii
        </button>
        <h1 style={{ margin: '6px 0 16px' }}>Campanie nouă</h1>
        <div className="card cmp-done">
          <div className="cmp-check">✓</div>
          <h2>{view.scheduledAt ? 'Campania dumneavoastră a fost programată' : 'Campania dumneavoastră este în curs de trimitere'}</h2>
          <p className="muted">
            {view.scheduledAt
              ? `Pleacă singură pe ${date(view.scheduledAt)}, la ${time(view.scheduledAt)}, către clienții care îndeplinesc atunci condițiile (acum: ${view.n}). Până atunci o puteți șterge din listă.`
              : `${view.n} ${view.n === 1 ? 'mesaj se trimite' : 'mesaje se trimit'} acum. Poate dura câteva minute. Raportul de livrare arată cine l-a primit.`}
          </p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="ghost" onClick={() => setView({ k: 'report', id: view.id })}>
              Deschideți raportul de livrare
            </button>
            <button className="cmp-go" onClick={() => setView({ k: 'list' })}>
              Înapoi la campanii
            </button>
          </div>
        </div>
      </>
    );
  if (view.k === 'report') return <DeliveryReport id={view.id} onBack={() => setView({ k: 'list' })} />;
  return <CampaignList onNew={() => setView({ k: 'new' })} onReport={(id) => setView({ k: 'report', id })} />;
}

function CampaignList({ onNew, onReport }: { onNew: () => void; onReport: (id: string) => void }) {
  const list = useLoad(() => api<Campaign[]>('GET', '/admin/campaigns'));
  const { busy, error, run } = useAction();
  useEffect(() => {
    // Cât se trimite ceva, lista se reîmprospătează singură.
    if (!list.data?.some((c) => c.status === 'sending')) return;
    const t = setTimeout(list.reload, 15_000);
    return () => clearTimeout(t);
  }, [list.data]);
  const remove = (c: Campaign) =>
    run(async () => {
      if (!confirm(`Ștergeți campania „${c.title}”? Nu se mai trimite.`)) return;
      await api('DELETE', `/admin/campaigns/${c.id}`);
      list.reload();
    });
  const resume = (id: string) =>
    run(async () => {
      await api('POST', `/admin/campaigns/${id}/send`);
      setTimeout(list.reload, 1200);
    });
  return (
    <>
      <div className="head">
        <h1>Campanii</h1>
        <button className="cmp-go" onClick={onNew}>
          + Campanie nouă
        </button>
      </div>
      {error ? <div className="err">{error}</div> : null}
      {!list.data ? (
        <Loading error={list.error} />
      ) : list.data.length === 0 ? (
        <p className="muted">Nicio campanie încă. Apăsați „Campanie nouă”.</p>
      ) : (
        <div className="card table-wrap" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Campanie</th>
                <th>Canal</th>
                <th>Stare</th>
                <th>Primit</th>
                <th>Data</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((c) => (
                <tr key={c.id}>
                  <td>
                    {c.title}
                    <div className="muted small">{c.body.slice(0, 90)}</div>
                  </td>
                  <td>{CHANNELS[c.channel].label}</td>
                  <td>
                    {STATUS[c.status] ?? c.status}
                    {c.status === 'scheduled' && c.scheduled_at ? (
                      <div className="muted small">
                        {date(c.scheduled_at)}, {time(c.scheduled_at)}
                      </div>
                    ) : null}
                    {c.status === 'sending' ? <div className="muted small">Se trimite pe rând.</div> : null}
                  </td>
                  <td>{c.status === 'sent' || c.status === 'sending' || c.status === 'failed' ? c.recipients : '–'}</td>
                  <td className="small">{date(c.sent_at ?? c.scheduled_at ?? c.created_at)}</td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      {c.status === 'scheduled' || c.status === 'draft' ? (
                        <button className="danger sm" disabled={busy} onClick={() => remove(c)}>
                          Șterge
                        </button>
                      ) : (
                        <button className="ghost sm" onClick={() => onReport(c.id)}>
                          Raport
                        </button>
                      )}
                      {c.status === 'failed' ? (
                        <button className="ghost sm" disabled={busy} onClick={() => resume(c.id)}>
                          Reia trimiterea
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function NewCampaign({ onBack, onDone }: { onBack: () => void; onDone: (id: string, n: number, scheduledAt: string | null) => void }) {
  const [channel, setChannel] = useState<Channel>('push');
  const [who, setWho] = useState<'all' | 'one' | 'cond'>('all');
  const [one, setOne] = useState<Client | null>(null);
  const [cond, setCond] = useState<Cond>(noCond());
  const [offersOnly, setOffersOnly] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tr, setTr] = useState<Translations>(emptyTr());
  const [more, setMore] = useState(false);
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [picking, setPicking] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const barbers = useLoad(() => api<Barber[]>('GET', '/admin/barbers'));
  const saved = useLoad(() => api<Template[]>('GET', '/admin/campaign-templates'));
  const { busy, error, run } = useAction();

  const filter =
    who === 'one'
      ? { kind: 'one', clientId: one?.id ?? '' }
      : who === 'cond'
        ? {
            kind: 'cond',
            notSinceDays: Number(cond.notSinceDays) || null,
            withinDays: Number(cond.withinDays) || null,
            minVisits: Number(cond.minVisits) || null,
            barberId: cond.barberId || null,
            noUpcoming: cond.noUpcoming,
            neverVisited: cond.neverVisited,
          }
        : { kind: 'all' };
  const audience = channel === 'push' && !offersOnly ? 'all' : 'marketing';
  const key = JSON.stringify({ channel, audience, filter });
  useEffect(() => {
    if (who === 'one' && !one) return setPreview({ total: 0, recipients: 0, omitted: 0, noContact: 0, noConsent: 0, blocked: 0 });
    setPreview(null);
    const t = setTimeout(() => {
      api<Preview>('POST', '/admin/campaigns/preview', { channel, audience, filter }).then(setPreview, () => setPreview(null));
    }, 350);
    return () => clearTimeout(t);
  }, [key]);

  const n = preview?.recipients ?? 0;
  const cfg = CHANNELS[channel];
  const whenIso = later && when ? new Date(when).toISOString() : null;
  const smsParts = Math.max(1, Math.ceil(body.length / 160));
  const ready = !!body.trim() && (channel === 'sms' || !!title.trim()) && n > 0 && (!later || !!whenIso) && (who !== 'one' || !!one);

  const omittedText = (p: Preview) => {
    const bits: string[] = [];
    if (p.noContact)
      bits.push(
        `${p.noContact} ${channel === 'push' ? 'nu au aplicația dumneavoastră sau i-au dezactivat notificările' : channel === 'email' ? 'nu au e-mail' : 'nu au număr'}`,
      );
    if (p.noConsent) bits.push(`${p.noConsent} nu au acceptat ofertele pe acest canal`);
    if (p.blocked) bits.push(`${p.blocked} ${p.blocked === 1 ? 'este' : 'sunt'} în lista dumneavoastră neagră`);
    return bits.join(', ');
  };

  const insertName = () => {
    const el = bodyRef.current;
    const at = el?.selectionStart ?? body.length;
    setBody(body.slice(0, at) + '{nume}' + body.slice(at));
    setTimeout(() => el?.focus(), 0);
  };

  const saveTemplate = () =>
    run(async () => {
      const name = prompt('Numele șablonului:', title || body.slice(0, 40));
      if (!name) return;
      await api('PUT', '/admin/campaign-templates', { templates: [{ name, title, body }, ...(saved.data ?? []).filter((t) => t.name !== name)] });
      saved.reload();
    });
  const deleteTemplate = (name: string) =>
    run(async () => {
      if (!confirm(`Ștergeți șablonul „${name}”?`)) return;
      await api('PUT', '/admin/campaign-templates', { templates: (saved.data ?? []).filter((t) => t.name !== name) });
      saved.reload();
    });

  const send = () =>
    run(async () => {
      const r = await api<{ id: string }>('POST', '/admin/campaigns', {
        channel,
        title: channel === 'sms' ? title.trim() || body.slice(0, 40) : title,
        body,
        sendNow: !later,
        scheduledAt: whenIso,
        audience,
        filter,
        translations: tr,
      });
      setConfirming(false);
      onDone(r.id, n, whenIso);
    });

  const whoLabel = who === 'all' ? 'Toți clienții' : who === 'one' ? (one?.name ?? 'Un client') : 'Clienți care îndeplinesc condițiile';
  const whenLabel = whenIso ? `${date(whenIso)}, ${time(whenIso)}` : 'Acum';
  const costLabel = channel === 'sms' ? `${n * smsParts} SMS la SMS Advert` : null;

  return (
    <>
      <button className="link" onClick={onBack}>
        ‹ Campanii
      </button>
      <h1 style={{ margin: '6px 0 16px' }}>Campanie nouă</h1>
      <div className="cmp-layout">
        <div className="grid" style={{ gap: 16 }}>
          <div className="card cmp-card">
            <h3>Canal</h3>
            <div className="tabs" style={{ margin: 0 }}>
              {(Object.keys(CHANNELS) as Channel[]).map((c) => (
                <button key={c} className={c === channel ? 'on sm' : 'sm'} onClick={() => setChannel(c)}>
                  {CHANNELS[c].label}
                </button>
              ))}
            </div>
          </div>

          <div className="card cmp-card">
            <h3>Public</h3>
            {(
              [
                ['all', 'Toți clienții'],
                ['one', 'Un client'],
                ['cond', 'Clienți care îndeplinesc condițiile'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="cmp-radio">
                <input type="radio" name="who" checked={who === k} onChange={() => setWho(k)} /> {label}
              </label>
            ))}
            {who === 'one' ? <ClientPick value={one} onChange={setOne} /> : null}
            {who === 'cond' ? (
              <div className="cmp-conds">
                <label>
                  Nu au mai venit de cel puțin
                  <input inputMode="numeric" value={cond.notSinceDays} onChange={(e) => setCond({ ...cond, notSinceDays: e.target.value.replace(/\D/g, '') })} placeholder="ex. 45" />
                  zile
                </label>
                <label>
                  Au venit în ultimele
                  <input inputMode="numeric" value={cond.withinDays} onChange={(e) => setCond({ ...cond, withinDays: e.target.value.replace(/\D/g, '') })} placeholder="ex. 90" />
                  zile
                </label>
                <label>
                  Au cel puțin
                  <input inputMode="numeric" value={cond.minVisits} onChange={(e) => setCond({ ...cond, minVisits: e.target.value.replace(/\D/g, '') })} placeholder="ex. 3" />
                  vizite
                </label>
                <label>
                  Clienții lui
                  <select value={cond.barberId} onChange={(e) => setCond({ ...cond, barberId: e.target.value })}>
                    <option value="">orice frizer</option>
                    {(barbers.data ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="cmp-check-row">
                  <input type="checkbox" checked={cond.noUpcoming} onChange={(e) => setCond({ ...cond, noUpcoming: e.target.checked })} /> Nu au nicio programare viitoare
                </label>
                <label className="cmp-check-row">
                  <input type="checkbox" checked={cond.neverVisited} onChange={(e) => setCond({ ...cond, neverVisited: e.target.checked })} /> Nu au venit niciodată
                </label>
              </div>
            ) : null}
            {channel === 'push' ? (
              <label className="cmp-check-row small">
                <input type="checkbox" checked={offersOnly} onChange={(e) => setOffersOnly(e.target.checked)} /> Doar cei care au acceptat ofertele (bifați pentru reduceri și promoții)
              </label>
            ) : null}
            <div className="cmp-count">
              <span className="cmp-n">👥 {preview ? n : '…'} {n === 1 ? 'client' : 'clienți'}</span>
              {preview ? (
                <span className="muted small">
                  {preview.total} {preview.total === 1 ? 'rezultat' : 'rezultate'}
                  {preview.omitted ? ` · ${preview.omitted} omiși: ${omittedText(preview)}.` : ''}
                </span>
              ) : (
                <span className="muted small">Se numără…</span>
              )}
            </div>
          </div>

          <div className="card cmp-card">
            <h3>{cfg.text}</h3>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="muted small">Aveți nevoie de un început? Alegeți un text gata făcut și modificați-l.</span>
              <button className="ghost" onClick={() => setPicking(true)}>
                Alegeți un șablon
              </button>
            </div>
            {channel !== 'sms' ? (
              <input className="cmp-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder={channel === 'email' ? 'Subiectul e-mailului' : 'Titlul notificării (rândul îngroșat)'} />
            ) : null}
            <textarea ref={bodyRef} className="cmp-body" value={body} onChange={(e) => setBody(e.target.value.slice(0, cfg.max))} rows={4} placeholder="Scrieți mesajul…" />
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="row">
                <button className="ghost" onClick={insertName}>
                  👤 Adăugați numele clientului
                </button>
                <button className="link" style={{ textDecoration: 'underline' }} onClick={() => setMore(!more)}>
                  {more ? 'Mai puține câmpuri' : 'Mai multe câmpuri'}
                </button>
              </div>
              <span className="muted small">
                {body.length} / {cfg.max} caractere{channel === 'sms' ? ` · ${smsParts} SMS` : ''}
              </span>
            </div>
            <div className="muted small">{cfg.hint}</div>
            {more ? (
              <div className="grid" style={{ gap: 8 }}>
                <div className="muted small">
                  Fiecare client primește mesajul în limba aplicației lui; se traduce singur în engleză, franceză și arabă. Aici puteți scrie traducerea voastră. „{'{nume}'}” se înlocuiește cu prenumele clientului.
                </div>
                <TranslationFields
                  fields={[...(channel === 'sms' ? [] : [{ key: 'title', label: channel === 'email' ? 'Subiect' : 'Titlu' }]), { key: 'body', label: 'Mesaj', multiline: true }]}
                  ro={{ title, body }}
                  value={tr}
                  onChange={setTr}
                />
              </div>
            ) : null}
          </div>

          <div className="card cmp-card">
            <h3>Când se trimite</h3>
            <div className="cmp-seg">
              <button className={!later ? 'on' : ''} onClick={() => setLater(false)}>
                Trimiteți acum
              </button>
              <button className={later ? 'on' : ''} onClick={() => setLater(true)}>
                Programați
              </button>
            </div>
            {later ? (
              <label className="f" style={{ maxWidth: 280 }}>
                Data și ora (ora României)
                <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
              </label>
            ) : null}
          </div>
        </div>

        <div className="cmp-side">
          <PhonePreview channel={channel} title={title} body={body} />
          <div className="card cmp-card">
            <h3>Rezumat</h3>
            <div className="cmp-sum">
              <span>Canal</span>
              <b>{cfg.label}</b>
            </div>
            <div className="cmp-sum">
              <span>Destinatari</span>
              <b>
                {preview ? n : '…'} {n === 1 ? 'client' : 'clienți'}
              </b>
            </div>
            <div className="cmp-sum">
              <span>Când</span>
              <b>{whenLabel}</b>
            </div>
            <div className="cmp-sum">
              <span>Cost</span>
              {costLabel ? <b>{costLabel}</b> : <b className="cmp-ok">✓ Inclus în planul dumneavoastră</b>}
            </div>
            {error && !confirming ? <div className="err">{error}</div> : null}
            <button className="cmp-go wide" disabled={!ready || busy} onClick={() => setConfirming(true)}>
              {later ? 'Programați campania' : 'Trimiteți campania'}
            </button>
            <button className="ghost wide" disabled={!body.trim() || busy} onClick={saveTemplate}>
              🔖 Salvați ca șablon
            </button>
          </div>
        </div>
      </div>

      {picking ? (
        <Modal title="Alegeți un șablon" onClose={() => setPicking(false)}>
          <div className="grid" style={{ gap: 8 }}>
            {[...(saved.data ?? []).map((t) => ({ ...t, mine: true })), ...BUILT_IN.map((t) => ({ ...t, mine: false }))].map((t) => (
              <div key={(t.mine ? 'm-' : 'b-') + t.name} className="cmp-tpl">
                <button
                  className="cmp-tpl-main"
                  onClick={() => {
                    setTitle(t.title);
                    setBody(t.body.slice(0, cfg.max));
                    setTr(emptyTr());
                    setPicking(false);
                  }}
                >
                  <b>{t.name}</b>
                  {t.mine ? <span className="muted small"> · salvat de dumneavoastră</span> : null}
                  <div className="muted small">{t.body.slice(0, 120)}…</div>
                </button>
                {t.mine ? (
                  <button className="ghost sm" onClick={() => deleteTemplate(t.name)} aria-label="Șterge șablonul">
                    ✕
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </Modal>
      ) : null}

      {confirming ? (
        <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && setConfirming(false)}>
          <div className="modal cmp-confirm" role="dialog" aria-label="Trimiteți această campanie?">
            <h2>{later ? 'Programați această campanie?' : 'Trimiteți această campanie?'}</h2>
            <p>
              {later
                ? `Pleacă singură pe ${whenLabel} către clienții care îndeplinesc atunci condițiile (acum ${n}). Până atunci o puteți șterge din listă.`
                : `${channel === 'push' ? 'Această notificare push' : channel === 'email' ? 'Acest e-mail' : 'Acest SMS'} ajunge la ${n} ${n === 1 ? 'client' : 'clienți'} imediat. După trimitere, nu mai poate fi oprit sau modificat.`}
            </p>
            <div className="cmp-sum">
              <span>Public</span>
              <b>
                {whoLabel} · {n}
              </b>
            </div>
            <div className="cmp-sum">
              <span>Când</span>
              <b>{whenLabel}</b>
            </div>
            <div className="cmp-sum">
              <span>Cost</span>
              {costLabel ? <b>{costLabel}</b> : <b className="cmp-ok">✓ Inclus în planul dumneavoastră</b>}
            </div>
            {preview?.omitted ? (
              <p className="muted small">
                {preview.omitted} {preview.omitted === 1 ? 'client este omis' : 'clienți sunt omiși'}: {omittedText(preview)}.
              </p>
            ) : null}
            {error ? <div className="err">{error}</div> : null}
            <div className="cmp-confirm-actions">
              <button className="ghost" onClick={() => setConfirming(false)}>
                Înapoi la editare
              </button>
              <button className="cmp-go" disabled={busy} onClick={send}>
                {later ? 'Programați' : `Trimiteți la ${n} ${n === 1 ? 'client' : 'clienți'}`}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Căutarea unui singur client (după nume sau telefon). */
function ClientPick({ value, onChange }: { value: Client | null; onChange: (c: Client | null) => void }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Client[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return setList([]);
    const t = setTimeout(() => {
      api<Client[]>('GET', `/admin/clients?q=${encodeURIComponent(q.trim())}`).then((r) => setList(r.slice(0, 8)), () => setList([]));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);
  if (value)
    return (
      <div className="cmp-chip">
        <b>{value.name}</b> <span className="muted small">{value.phone}</span>
        <button className="ghost sm" onClick={() => onChange(null)}>
          Schimbă
        </button>
      </div>
    );
  return (
    <div className="grid" style={{ gap: 6 }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Căutați după nume sau telefon" autoFocus />
      {list.map((c) => (
        <button key={c.id} className="ghost cmp-pick" onClick={() => onChange(c)}>
          {c.name} <span className="muted small">{c.phone}</span>
        </button>
      ))}
    </div>
  );
}

/** Previzualizare pe ecranul blocat al telefonului (ca la Barberly). */
function PhonePreview({ channel, title, body }: { channel: Channel; title: string; body: string }) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const day = now.toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long' });
  const hm = now.toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' });
  const sample = (s: string) => s.replace(/\{nume\}/gi, 'Andrei');
  return (
    <div className="card cmp-card cmp-phone-wrap">
      <div className="cmp-phone">
        <div className="cmp-island" />
        <div className="cmp-date">{day}</div>
        <div className="cmp-clock">{hm}</div>
        <div className="cmp-notif">
          <img src="/app-icon.png" alt="" />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="cmp-notif-top">
              <b>{channel === 'push' ? 'TAF Barbers' : channel === 'email' ? 'Mail · TAF Barbers' : 'Mesaje · TAF Barbers'}</b>
              <span>acum</span>
            </div>
            {channel !== 'sms' && title.trim() ? <div className="cmp-notif-title">{sample(title)}</div> : null}
            <div className="cmp-notif-body">{body.trim() ? sample(body) : 'Textul mesajului apare aici.'}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function DeliveryReport({ id, onBack }: { id: string; onBack: () => void }) {
  const r = useLoad(() => api<Report>('GET', `/admin/campaigns/${id}/report`), [id]);
  useEffect(() => {
    if (r.data?.campaign.status !== 'sending') return;
    const t = setTimeout(r.reload, 10_000);
    return () => clearTimeout(t);
  }, [r.data]);
  const rows = r.data?.rows ?? [];
  const sent = rows.filter((x) => x.status === 'sent').length;
  const failed = rows.length - sent;
  const why = (e: string | null) =>
    !e ? '' : e === 'DeviceNotRegistered' ? 'Aplicația a fost ștearsă de pe telefon' : /MessageRateExceeded|TooMany/i.test(e) ? 'Prea multe mesaje deodată' : /^Error:|internal error|fetch/i.test(e) ? 'Serviciul de notificări nu a răspuns' : e;
  return (
    <>
      <button className="link" onClick={onBack}>
        ‹ Campanii
      </button>
      <h1 style={{ margin: '6px 0 16px' }}>Raport de livrare</h1>
      {!r.data ? (
        <Loading error={r.error} />
      ) : (
        <>
          <div className="card" style={{ marginBottom: 16 }}>
            <b>{r.data.campaign.title}</b>
            <div className="muted small">
              {CHANNELS[r.data.campaign.channel].label} · {STATUS[r.data.campaign.status] ?? r.data.campaign.status}
              {r.data.campaign.sent_at ? ` · ${date(r.data.campaign.sent_at)}, ${time(r.data.campaign.sent_at)}` : ''}
            </div>
          </div>
          <div className="grid stats">
            <div className="card">
              <div className="muted small">Livrate</div>
              <h2 style={{ margin: 0 }}>{sent}</h2>
            </div>
            <div className="card">
              <div className="muted small">Nelivrate</div>
              <h2 style={{ margin: 0 }}>{failed}</h2>
            </div>
          </div>
          {r.data.campaign.status === 'sending' ? <p className="muted small">Se trimite încă; raportul se actualizează singur.</p> : null}
          {rows.length === 0 ? (
            <p className="muted">Nu a plecat încă niciun mesaj.</p>
          ) : (
            <div className="card table-wrap" style={{ padding: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Client</th>
                    <th>Stare</th>
                    <th>Ora</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x, i) => (
                    <tr key={i}>
                      <td>
                        {x.name ?? <span className="muted">Telefon fără cont</span>}
                        {x.phone ? <div className="muted small">{x.phone}</div> : null}
                      </td>
                      <td>
                        {x.status === 'sent' ? <span className="cmp-ok">✓ Livrat</span> : <span className="err">Nelivrat</span>}
                        {x.status !== 'sent' && x.error ? <div className="muted small">{why(x.error)}</div> : null}
                      </td>
                      <td className="small">{time(x.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
