import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';

import { partnerRepository } from '@features/partner/data/partnerRepository';
import { periodDates, rupees } from '../domain/ownerDashboard';
import type { PartnerVenue } from '../domain/partnerSchema';
import { Chips, HOME_PERIODS, KpiCard, NavCard, PERIOD_LABELS } from './OwnerKpi';
import { useOwnerDashboard } from './usePartner';
import { spacing } from '@shared/theme';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import {
  IconBarChart,
  IconBulb,
  IconCalendar,
  IconCoin,
  IconGrid,
  IconUser,
  IconCheckCircle,
} from '@shared/ui/icons';

type HomePeriod = (typeof HOME_PERIODS)[number];

const hrs = (h: number) => `${Math.round(h * 10) / 10} ${h === 1 ? 'hr' : 'hrs'}`;

/**
 * Owner home: KPI cards for the chosen period, then one card per area. Each
 * card opens its own screen under /partner/[venueId]/ (bookings, slots, door,
 * money).
 */
export function OwnerDashboard({ venue }: { venue: PartnerVenue }) {
  const router = useRouter();
  const [period, setPeriod] = useState<HomePeriod>('Today');
  const [first, last] = periodDates(period);
  const [today] = periodDates('Today');
  const query = useOwnerDashboard(venue.id, first, last);
  // The slots card is always about today, whatever the period.
  const todayQuery = useOwnerDashboard(venue.id, today, today, period !== 'Today');
  const doorCourts = useQuery({
    queryKey: ['partner', 'door-courts', venue.id],
    queryFn: () => partnerRepository.doorCourts(venue.id),
  });

  const data = query.data;
  const go = (screen: string, filter?: 'online' | 'walkin') =>
    router.push({
      pathname: `/partner/${venue.id}/${screen}`,
      params: filter ? { period, filter } : { period },
    } as never);

  if (query.isLoading) return <ActivityIndicator />;
  if (!data) {
    return (
      <Button
        label="Couldn't load your dashboard. Try again"
        variant="secondary"
        onPress={() => void query.refetch()}
      />
    );
  }

  const live = data.bookings.filter((b) => b.status === 'confirmed');
  const online = live.filter((b) => b.source === 'app');
  const walkIns = live.filter((b) => b.source === 'offline');
  const hours = live.reduce((sum, b) => sum + b.hours, 0);
  const money = data.money;

  const todayData = period === 'Today' ? data : todayQuery.data;
  const halfHours = Math.max(
    0,
    (Number(venue.closeTime.slice(0, 2)) - Number(venue.openTime.slice(0, 2))) * 2,
  );
  const bookedHalfHours = Math.round(
    (todayData?.bookings ?? [])
      .filter((b) => b.status === 'confirmed')
      .reduce((sum, b) => sum + b.hours, 0) * 2,
  );
  const controlled = [
    ...new Set([
      ...(doorCourts.data ?? []),
      ...data.courts.filter((c) => c.configured).map((c) => c.court),
    ]),
  ].sort((a, b) => a - b);

  return (
    <View style={{ gap: spacing.sm }}>
      <AppText variant="heading">{venue.name}</AppText>
      <Chips options={HOME_PERIODS} value={period} onChange={setPeriod} labels={PERIOD_LABELS} />

      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <KpiCard
          icon={(c) => <IconCalendar size={14} color={c} />}
          label="Bookings"
          value={String(live.length)}
          caption={hrs(hours)}
          onPress={() => go('bookings')}
        />
        <KpiCard
          icon={(c) => <IconCoin size={14} color={c} />}
          label="Collected"
          value={rupees(money.online + money.offline - money.refunds)}
          caption="Online and walk-in"
          onPress={() => go('money')}
        />
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <KpiCard
          tone="online"
          icon={(c) => <IconCheckCircle size={14} color={c} />}
          label="Online"
          value={String(online.length)}
          caption={rupees(money.online)}
          onPress={() => go('bookings', 'online')}
        />
        <KpiCard
          tone="walkin"
          icon={(c) => <IconUser size={14} color={c} />}
          label="Walk-in"
          value={String(walkIns.length)}
          caption={rupees(money.offline)}
          onPress={() => go('bookings', 'walkin')}
        />
      </View>

      {controlled.length > 0 ? (
        <NavCard
          icon={(c) => <IconBulb size={18} color={c} />}
          label="Door and lights"
          value={controlled.map((c) => `Court ${c}`).join(', ')}
          onPress={() => go('door')}
        />
      ) : null}
      <NavCard
        icon={(c) => <IconGrid size={18} color={c} />}
        label="Slots today"
        value={todayData ? `${bookedHalfHours} of ${halfHours * venue.courtsCount} booked` : '…'}
        onPress={() => go('slots')}
      />
      <NavCard
        icon={(c) => <IconBarChart size={18} color={c} />}
        label="Owed to you"
        value={rupees(money.unpaid)}
        onPress={() => go('money')}
      />
    </View>
  );
}
