import { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import {
  courtTime,
  periodDates,
  rupees,
  validDay,
  type Period,
} from '@features/partner/domain/ownerDashboard';
import { Chips, PERIOD_LABELS, useRouteVenue } from '@features/partner/presentation/OwnerKpi';
import { useOwnerDashboard } from '@features/partner/presentation/usePartner';
import { radius, spacing } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { Screen } from '@shared/ui/Screen';
import { TextField } from '@shared/ui/TextField';

const PERIODS = [
  'Today',
  'This week',
  'This month',
  'Custom dates',
] as const satisfies readonly Period[];

/** Owner: money by play date for a period, and payouts from SIXFOUR 24. */
export default function OwnerMoneyScreen(): React.ReactNode {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ period?: string }>();
  const { venue, venues } = useRouteVenue();
  const [period, setPeriod] = useState<Period>(
    (PERIODS as readonly string[]).includes(params.period ?? '')
      ? (params.period as Period)
      : 'This week',
  );
  const [customStart, setStart] = useState(() => periodDates('Today')[0]);
  const [customEnd, setEnd] = useState(customStart);
  const [first, last] = period === 'Custom dates' ? [customStart, customEnd] : periodDates(period);
  const valid = validDay(first) && validDay(last) && first <= last;
  const query = useOwnerDashboard(venue?.id ?? '', first, last, !!venue && valid);

  if (!venue) {
    return (
      <Screen>
        {venues.isLoading ? <ActivityIndicator /> : <AppText>Venue not found.</AppText>}
      </Screen>
    );
  }

  const card = {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  };
  const data = query.data;
  const money = data?.money;
  const line = (label: string, paise: number) => (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <AppText>{label}</AppText>
      <AppText variant="label">{rupees(paise)}</AppText>
    </View>
  );

  return (
    <Screen scroll>
      <View style={{ gap: spacing.md }}>
        <Chips
          options={PERIODS}
          value={period}
          onChange={setPeriod}
          labels={{ ...PERIOD_LABELS, 'Custom dates': 'Dates' }}
        />
        {period === 'Custom dates' ? (
          <View style={card}>
            <TextField label="From (YYYY-MM-DD)" value={customStart} onChangeText={setStart} />
            <TextField label="To (YYYY-MM-DD)" value={customEnd} onChangeText={setEnd} />
          </View>
        ) : null}
        {!valid ? (
          <AppText color={colors.danger}>Enter a start date on or before the end date.</AppText>
        ) : null}
        {valid && query.isLoading ? <ActivityIndicator /> : null}
        {query.isError ? (
          <Button
            label="Couldn't load money. Try again"
            variant="secondary"
            onPress={() => void query.refetch()}
          />
        ) : null}

        {valid && data && money ? (
          <>
            <View style={card}>
              <AppText variant="caption" muted>
                Play dates {first} to {last} (IST)
              </AppText>
              {line('Paid online (to SIXFOUR 24)', money.online)}
              {line(
                `SIXFOUR 24 commission${data.bps !== null ? ` · ${data.bps / 100}%` : ''}`,
                money.commission,
              )}
              {line('GST on commission · 18%', money.gst ?? 0)}
              {money.at_venue > 0 ? line('Still to collect at the venue', money.at_venue) : null}
              {line('Walk-ins collected', money.offline)}
              {line('Refunded to players', money.refunds)}
            </View>
            <View style={card}>
              <AppText variant="heading">Payouts from SIXFOUR 24</AppText>
              {line('Owed to you now', money.unpaid)}
              <AppText muted variant="caption">
                Played online slots, minus commission and its GST. Paid to you weekly.
              </AppText>
              {data.payouts.length === 0 ? (
                <AppText muted>
                  No payouts yet. Your first one arrives after your first played online booking.
                </AppText>
              ) : (
                data.payouts.map((p) => (
                  <AppText key={p.id}>
                    {courtTime(p.date)} · {rupees(p.amount)} · {p.bookings} bookings · Ref{' '}
                    {p.reference}
                  </AppText>
                ))
              )}
            </View>
          </>
        ) : null}
      </View>
    </Screen>
  );
}
