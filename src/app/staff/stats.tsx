import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { staffApi, type StaffDashboard } from '@/api/staff';
import { Button, Card, Screen, Segmented, styles as ui } from '@/components/ui';
import { locale, tr, useT, type Key } from '@/i18n';
import { formatTime, shortDate } from '@/lib/dates';
import { errorMessage } from '@/lib/errors';
import { useStaff } from '@/state/Staff';
import { colors, radius, space } from '@/theme';

const lei = (n: number) => tr('common.lei', { n: n.toLocaleString(locale()) });
const TAGS: Record<string, { label: Key; color: string }> = {
  new: { label: 'stats.tag.new', color: '#7FB6E6' },
  top: { label: 'stats.tag.top', color: colors.gold },
  back: { label: 'stats.tag.back', color: '#8FC79A' },
  risk: { label: 'stats.tag.risk', color: colors.danger },
};

// Tabloul de bord în aplicația echipei: aceleași cifre ca în panou, limitate de drepturile contului.
export default function StaffStats() {
  const { staff, staffToken } = useStaff();
  const { t } = useT();
  const [d, setD] = useState<StaffDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState(0);

  useEffect(() => {
    if (staffToken) staffApi.dashboard(staffToken).then(setD, (e) => setError(errorMessage(e)));
  }, [staffToken]);

  if (!staff) return null;
  if (!d)
    return <Screen edges={['bottom']}>{error ? <Text style={{ color: colors.danger }}>{error}</Text> : <ActivityIndicator color={colors.gold} />}</Screen>;

  const money = d.canSeeMoney && metric === 0;
  const { current: cur, previous: prev } = d.week;

  return (
    <Screen edges={['bottom']}>
      {!staff.permissions.bookings_all ? <Text style={ui.muted}>{t('stats.onlyYours')}</Text> : null}
      <Text style={ui.section}>{t('stats.week')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
        <Kpi l={t('stats.bookings')} v={cur.bookings} p={prev.bookings} />
        {cur.revenue !== null ? <Kpi l={t('stats.revenue')} v={cur.revenue} p={prev.revenue ?? 0} money /> : null}
        {cur.expected != null ? <Kpi l={t('stats.expected')} v={cur.expected} p={prev.expected ?? 0} money /> : null}
        <Kpi l={t('stats.served')} v={cur.clients} p={prev.clients} />
        <Kpi l={t('stats.newClients')} v={cur.newClients} p={prev.newClients} />
        <Kpi l={t('stats.cancelled')} v={cur.cancelled + cur.noShow} p={prev.cancelled + prev.noShow} inverse />
        <Kpi l={t('stats.upcoming')} v={d.upcoming} />
        {d.next7?.expected != null ? <Kpi l={t('stats.next7', { n: d.next7.bookings })} v={d.next7.expected} money /> : null}
        {d.openPast?.amount != null && d.openPast.count ? <Kpi l={t('stats.openPast', { n: d.openPast.count })} v={d.openPast.amount} money /> : null}
      </View>

      <Text style={ui.section}>{t('stats.last30')}</Text>
      <Card>
        {d.canSeeMoney ? <Segmented options={[t('stats.revenueTab'), t('stats.bookingsTab')]} value={metric} onChange={setMetric} /> : null}
        <Bars
          values={d.daily.map((x) => (money ? x.revenue : x.bookings) ?? 0)}
          extra={money ? d.daily.map((x) => Math.max(0, (x.expected ?? 0) - (x.revenue ?? 0))) : undefined}
          labels={d.daily.map((x) => shortDate(x.day))}
          money={money}
        />
        {money ? <Legend /> : null}
      </Card>

      {d.forecast?.length ? (
        <>
          <Text style={ui.section}>{t(money ? 'stats.forecastMoney' : 'stats.forecast')}</Text>
          <Card>
            {money ? <Text style={[ui.muted, { fontSize: 12, marginBottom: 6 }]}>{t('stats.forecastHint')}</Text> : null}
            <Bars
              values={d.forecast.map((x) => (money ? 0 : x.bookings))}
              extra={money ? d.forecast.map((x) => x.expected ?? 0) : undefined}
              labels={d.forecast.map((x) => shortDate(x.day))}
              money={money}
            />
          </Card>
        </>
      ) : null}

      <Text style={ui.section}>{t('stats.clients')}</Text>
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <Kpi l={t('stats.new30', { n: d.last30.clients })} v={d.last30.newClients} />
        <Kpi l={t('stats.retention', { returned: d.retention.returned, base: d.retention.base })} v={d.retention.rate} pct />
      </View>

      <Text style={ui.section}>{t('stats.today', { n: d.todayClients.length })}</Text>
      {d.todayClients.length === 0 ? <Text style={ui.muted}>{t('stats.noneToday')}</Text> : null}
      <View style={{ gap: space.sm }}>
        {d.todayClients.map((c) => (
          <Card key={c.bookingId} onPress={staff.permissions.clients ? () => router.push(`/staff/client/${c.clientId}`) : undefined}>
            <View style={[ui.row, { justifyContent: 'space-between' }]}>
              <Text style={[ui.cardTitle, { flex: 1 }]}>
                {formatTime(new Date(c.start))} · {c.name}
              </Text>
              <Text style={ui.muted}>{c.tags.includes('new') ? t('stats.firstVisit') : c.visits === 1 ? t('stats.oneVisit') : t('stats.visits', { n: c.visits })}</Text>
            </View>
            <Text style={ui.muted}>
              {c.serviceName} · {c.barberName}
            </Text>
            {c.noShows || c.cancellations ? (
              <Text style={[ui.muted, { fontSize: 12 }]}>
                {t('stats.noShows', { noShows: c.noShows, cancellations: c.cancellations })}
              </Text>
            ) : null}
            {c.tags.length ? (
              <View style={[ui.row, { flexWrap: 'wrap', gap: 6, marginTop: 6 }]}>
                {c.tags.map((tag) => (
                  <Text key={tag} style={{ color: TAGS[tag].color, borderColor: TAGS[tag].color, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, fontWeight: '700' }}>
                    {t(TAGS[tag].label)}
                  </Text>
                ))}
              </View>
            ) : null}
          </Card>
        ))}
      </View>

      {staff.permissions.clients && d.atRisk.length ? (
        <>
          <Text style={ui.section}>{t('stats.atRisk')}</Text>
          <Text style={ui.muted}>{t('stats.atRiskHint')}</Text>
          <View style={{ gap: space.sm }}>
            {d.atRisk.map((c) => (
              <Card key={c.clientId} onPress={() => router.push(`/staff/client/${c.clientId}`)}>
                <View style={[ui.row, { justifyContent: 'space-between' }]}>
                  <Text style={[ui.cardTitle, { flex: 1 }]}>{c.name}</Text>
                  <Text style={{ color: colors.danger, fontWeight: '700' }}>{t('stats.days', { n: c.daysSince })}</Text>
                </View>
                <Text style={ui.muted}>
                  {t('stats.usualGap', { visits: c.visits, gap: c.avgGapDays })}
                </Text>
              </Card>
            ))}
          </View>
        </>
      ) : null}

      {staff.permissions.clients && d.topClients.length ? (
        <>
          <Text style={ui.section}>{t('stats.top')}</Text>
          <Card style={{ paddingVertical: space.xs }}>
            {d.topClients.map((c, i) => (
              <Pressable key={c.clientId} onPress={() => router.push(`/staff/client/${c.clientId}`)} style={[ui.row, { paddingVertical: 8, borderBottomWidth: i < d.topClients.length - 1 ? 1 : 0, borderBottomColor: colors.border }]}>
                <Text style={[ui.muted, { width: 22 }]}>{i + 1}</Text>
                <Text style={[ui.text, { flex: 1, fontWeight: '600' }]}>{c.name}</Text>
                <Text style={ui.muted}>{t('stats.visitsShort', { n: c.visits })}</Text>
                {c.spent !== null ? <Text style={[ui.text, { width: 90, textAlign: 'right' }]}>{lei(c.spent)}</Text> : null}
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}

      <View style={{ marginTop: space.md }}>
        <Button title={t('stats.reports')} variant="ghost" onPress={() => router.push('/staff/reports')} />
      </View>
    </Screen>
  );
}

function Kpi({ l, v, p, money, inverse, pct }: { l: string; v: number; p?: number; money?: boolean; inverse?: boolean; pct?: boolean }) {
  const { t } = useT();
  const diff = p === undefined ? null : p ? Math.round(((v - p) / p) * 100) : v ? 100 : 0;
  const good = diff !== null && (inverse ? diff < 0 : diff > 0);
  return (
    <View style={[ui.card, { flexGrow: 1, flexBasis: '45%', padding: space.sm + 4 }]}>
      <Text style={{ color: colors.text, fontSize: 22, fontWeight: '800' }}>{money ? lei(v) : pct ? `${v}%` : v}</Text>
      <Text style={[ui.muted, { fontSize: 12 }]}>{l}</Text>
      {diff !== null ? (
        <Text style={{ fontSize: 12, fontWeight: '700', color: diff === 0 ? colors.muted : good ? '#8FC79A' : colors.danger }}>
          {diff === 0 ? t('stats.same') : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}%`}{' '}
          <Text style={[ui.muted, { fontSize: 12, fontWeight: '400' }]}>{t('stats.before', { v: money ? lei(p!) : (p ?? 0) })}</Text>
        </Text>
      ) : null}
    </View>
  );
}

const EST = 'rgba(245, 197, 66, 0.35)';

function Legend() {
  const { t } = useT();
  const dot = (c: string) => <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: c }} />;
  return (
    <View style={{ marginTop: 6, gap: 2 }}>
      <View style={[ui.row, { gap: 6 }]}>
        {dot(colors.gold)}
        <Text style={[ui.muted, { fontSize: 11 }]}>{t('stats.legendReal')}</Text>
      </View>
      <View style={[ui.row, { gap: 6 }]}>
        {dot(EST)}
        <Text style={[ui.muted, { fontSize: 11 }]}>{t('stats.legendExpected')}</Text>
      </View>
    </View>
  );
}

/** `extra` = partea estimată, încă neîncasată (galben deschis), pusă deasupra barei. */
function Bars({ values, extra, labels, money }: { values: number[]; extra?: number[]; labels: string[]; money: boolean }) {
  const max = Math.max(1, ...values.map((v, i) => v + (extra?.[i] ?? 0)));
  return (
    <View>
      <Text style={[ui.muted, { fontSize: 11 }]}>{money ? lei(max) : max}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 120, gap: 2, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        {values.map((v, i) => {
          const e = extra?.[i] ?? 0;
          return (
            <View key={i} style={{ flex: 1, height: `${Math.max(1, ((v + e) / max) * 100)}%`, opacity: v || e ? 1 : 0.25 }}>
              {e ? <View style={{ flex: e, backgroundColor: EST, borderTopLeftRadius: 2, borderTopRightRadius: 2 }} /> : null}
              {v || !e ? <View style={{ flex: v || 1, backgroundColor: colors.gold, borderTopLeftRadius: e ? 0 : 2, borderTopRightRadius: e ? 0 : 2 }} /> : null}
            </View>
          );
        })}
      </View>
      <View style={[ui.row, { justifyContent: 'space-between', marginTop: 4 }]}>
        <Text style={[ui.muted, { fontSize: 11 }]}>{labels[0]}</Text>
        <Text style={[ui.muted, { fontSize: 11 }]}>{labels[Math.floor(labels.length / 2)]}</Text>
        <Text style={[ui.muted, { fontSize: 11 }]}>{labels[labels.length - 1]}</Text>
      </View>
    </View>
  );
}
