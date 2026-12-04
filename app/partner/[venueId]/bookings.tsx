import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import {
  istDay,
  periodDates,
  rupees,
  slotTimes,
  type CourtDayBooking,
} from '@features/partner/domain/ownerDashboard';
import {
  Chips,
  HOME_PERIODS,
  PERIOD_LABELS,
  Pill,
  useRouteVenue,
} from '@features/partner/presentation/OwnerKpi';
import { useOwnerDashboard } from '@features/partner/presentation/usePartner';
import { radius, spacing } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { Screen } from '@shared/ui/Screen';

type HomePeriod = (typeof HOME_PERIODS)[number];
const FILTERS = ['all', 'online', 'walkin'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABELS = { all: 'All', online: 'Online', walkin: 'Walk-in' } as const;

const detail = (b: CourtDayBooking): string => {
  const who = b.customer || 'Player';
  if (b.source === 'offline') return `${who} · ${b.method ?? 'Paid'} ${rupees(b.paid_online ?? 0)}`;
  const due = b.due_at_venue > 0 ? ` · ${rupees(b.due_at_venue)} at venue` : '';
  return `${who} · paid ${rupees(b.paid_online ?? 0)}${due}`;
};

/** Owner: online and walk-in bookings for a period, with the split at the top. */
export default function OwnerBookingsScreen(): React.ReactNode {
  const { colors } = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ period?: string; filter?: string }>();
  const { venue, venues } = useRouteVenue();
  const [period, setPeriod] = useState<HomePeriod>(
    (HOME_PERIODS as readonly string[]).includes(params.period ?? '')
      ? (params.period as HomePeriod)
      : 'Today',
  );
  const [filter, setFilter] = useState<Filter>(
    (FILTERS as readonly string[]).includes(params.filter ?? '')
      ? (params.filter as Filter)
      : 'all',
  );
  const [first, last] = periodDates(period);
  const query = useOwnerDashboard(venue?.id ?? '', first, last, !!venue);

  if (!venue) {
    return (
      <Screen>
        {venues.isLoading ? <ActivityIndicator /> : <AppText>Venue not found.</AppText>}
      </Screen>
    );
  }

  const live = (query.data?.bookings ?? [])
    .filter((b) => b.status === 'confirmed')
    .sort((a, b) => a.starts.localeCompare(b.starts));
  const online = live.filter((b) => b.source === 'app').length;
  const walkIns = live.length - online;
  const share = (n: number) => (live.length ? Math.round((n / live.length) * 100) : 0);
  const shown = live.filter(
    (b) => filter === 'all' || (filter === 'online' ? b.source === 'app' : b.source === 'offline'),
  );

  return (
    <Screen scroll>
      <View style={{ gap: spacing.md }}>
        <Chips options={HOME_PERIODS} value={period} onChange={setPeriod} labels={PERIOD_LABELS} />
        {query.isLoading ? <ActivityIndicator /> : null}
        {query.isError ? (
          <Button
            label="Couldn't load bookings. Try again"
            variant="secondary"
            onPress={() => void query.refetch()}
          />
        ) : null}

        <View style={{ gap: 6 }}>
          <View
            style={{
              flexDirection: 'row',
              height: 10,
              borderRadius: radius.pill,
              overflow: 'hidden',
              backgroundColor: colors.border,
            }}
          >
            {online > 0 ? <View style={{ flex: online, backgroundColor: colors.success }} /> : null}
            {walkIns > 0 ? (
              <View style={{ flex: walkIns, backgroundColor: colors.warning }} />
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <AppText variant="caption" muted>
              Online {online} · {share(online)}%
            </AppText>
            <AppText variant="caption" muted>
              Walk-in {walkIns} · {share(walkIns)}%
            </AppText>
          </View>
        </View>

        <Chips options={FILTERS} value={filter} onChange={setFilter} labels={FILTER_LABELS} />

        <View>
          {shown.map((b, i) => (
            <View
              key={b.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.sm,
                paddingVertical: spacing.sm,
                borderBottomWidth: i === shown.length - 1 ? 0 : 1,
                borderBottomColor: colors.border,
              }}
            >
              <View style={{ flex: 1 }}>
                <AppText variant="label">
                  {slotTimes(b.starts, b.ends)} · Court {b.court}
                </AppText>
                <AppText variant="caption" muted>
                  {period === 'Today'
                    ? ''
                    : `${istDay(Date.parse(b.starts)).slice(5).split('-').reverse().join('/')} · `}
                  {detail(b)}
                </AppText>
              </View>
              <Pill
                text={b.source === 'app' ? 'Online' : 'Walk-in'}
                tone={b.source === 'app' ? 'online' : 'walkin'}
              />
            </View>
          ))}
          {query.data && shown.length === 0 ? (
            <AppText muted>
              No bookings in this period. Walk-ins you add on the slot grid show up here.
            </AppText>
          ) : null}
        </View>

        <Button
          label="Open slot grid"
          variant="secondary"
          onPress={() => router.push(`/partner/${venue.id}/slots` as never)}
        />
      </View>
    </Screen>
  );
}
