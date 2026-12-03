import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { partnerRepository } from '@features/partner/data/partnerRepository';
import { istDay, rupees, type CourtDayBooking } from '@features/partner/domain/ownerDashboard';
import type { PartnerVenue } from '@features/partner/domain/partnerSchema';
import { useOwnerDashboard, useOwnerWrite } from '@features/partner/presentation/usePartner';
import { radius, spacing, type AppColors } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { TextField } from '@shared/ui/TextField';

const METHODS = ['Cash', 'UPI', 'Card', 'Other'] as const;
type Method = (typeof METHODS)[number];
const STEP_MS = 30 * 60_000;
// Walk-ins follow the app rule: 1 hr or more in 30-min steps.
const WALK_IN_MINUTES = [60, 90, 120, 150, 180];

interface Row {
  label: string;
  startIso: string;
  startMs: number;
  booking: CourtDayBooking | undefined;
}

/** Minutes after midnight -> "04:30 pm". */
const timeLabel = (minutes: number): string => {
  const hh = Math.floor(minutes / 60) % 24;
  const mm = String(minutes % 60).padStart(2, '0');
  const suffix = hh < 12 ? 'am' : 'pm';
  return `${String(hh % 12 === 0 ? 12 : hh % 12).padStart(2, '0')}:${mm} ${suffix}`;
};
const hoursLabel = (minutes: number): string => (minutes === 60 ? '1 hr' : `${minutes / 60} hrs`);

const dayTitle = (day: string): string =>
  new Date(day + 'T00:00:00+05:30').toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

/**
 * Owner home slot grid (Playo Partner style): one row per 30 minutes per court
 * for a day, booked or free. Tap a free future row to record a paid-at-venue
 * walk-in starting there (1 hr or more); tap a booked row to see or cancel it.
 */
export function OwnerSlotGrid({ venue }: { venue: PartnerVenue }): React.ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [now] = useState(() => Date.now());
  const [offset, setOffset] = useState(0);
  const day = istDay(now, offset);
  const [court, setCourt] = useState(1);
  const [picked, setPicked] = useState<Row | null>(null);
  const [customer, setCustomer] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<Method>('Cash');
  const [walkInMinutes, setWalkInMinutes] = useState(60);

  const query = useOwnerDashboard(venue.id, day, day);
  const walkIn = useOwnerWrite(partnerRepository.recordWalkIn);
  const cancel = useOwnerWrite(partnerRepository.cancelSlot);

  const openHour = Number(venue.openTime.slice(0, 2));
  const closeHour = Number(venue.closeTime.slice(0, 2));
  const rows: Row[] = useMemo(() => {
    const live = (query.data?.bookings ?? []).filter(
      (b) => b.status === 'confirmed' && b.court === court,
    );
    const out: Row[] = [];
    const dayStartMs = Date.parse(`${day}T00:00:00+05:30`);
    for (let m = openHour * 60; m < closeHour * 60; m += 30) {
      const startMs = dayStartMs + m * 60_000;
      const endMs = startMs + STEP_MS;
      out.push({
        label: `${timeLabel(m)} - ${timeLabel(m + 30)}`,
        startIso: new Date(startMs).toISOString(),
        startMs,
        booking: live.find((b) => Date.parse(b.starts) < endMs && Date.parse(b.ends) > startMs),
      });
    }
    return out;
  }, [query.data, court, day, openHour, closeHour]);

  const booked = rows.filter((r) => r.booking).length;
  // Render-time clock: the last refresh (every 15 s), so rendering stays pure.
  const clock = query.dataUpdatedAt || now;

  const priceFor = (minutes: number): string =>
    query.data?.price ? String((query.data.price * minutes) / 60) : '';

  const pickFree = (row: Row): void => {
    setPicked(row);
    setCustomer('');
    setWalkInMinutes(60);
    setAmount(priceFor(60));
    setMethod('Cash');
  };

  const saveWalkIn = (): void => {
    if (!picked) return;
    if (!customer.trim() || !/^\d+(\.\d{1,2})?$/.test(amount) || +amount <= 0) {
      Alert.alert('Check the walk-in', 'Enter the customer name and the amount collected.');
      return;
    }
    walkIn.mutate(
      {
        venueId: venue.id,
        court,
        startIso: picked.startIso,
        endIso: new Date(picked.startMs + walkInMinutes * 60_000).toISOString(),
        customer: customer.trim(),
        amountPaise: Math.round(+amount * 100),
        method,
      },
      {
        onSuccess: () => setPicked(null),
        onError: (e) => Alert.alert('Could not save', e.message),
      },
    );
  };

  const showBooked = (row: Row): void => {
    const b = row.booking;
    if (!b) return;
    const lines = [
      `${b.customer || 'Player'} · ${b.source === 'app' ? 'App booking' : 'Walk-in'}`,
      b.receipt,
      b.paid_online != null && b.source === 'app' ? `Paid online ${rupees(b.paid_online)}` : null,
      b.due_at_venue > 0 ? `Collect at venue ${rupees(b.due_at_venue)}` : null,
      b.source === 'offline' && b.paid_online != null
        ? `Collected ${rupees(b.paid_online)} ${b.method ?? ''}`
        : null,
    ].filter(Boolean);
    const canCancel = Date.parse(b.ends) > (query.dataUpdatedAt || now);
    Alert.alert(`Court ${b.court} · ${row.label}`, lines.join('\n'), [
      { text: 'Close', style: 'cancel' },
      ...(canCancel
        ? [
            {
              text: 'Cancel booking',
              style: 'destructive' as const,
              onPress: () =>
                Alert.alert(
                  'Cancel this booking?',
                  b.source === 'app'
                    ? 'The player gets back everything they paid online.'
                    : 'The court becomes free again.',
                  [
                    { text: 'Keep booking', style: 'cancel' },
                    {
                      text: 'Cancel booking',
                      style: 'destructive',
                      onPress: () =>
                        cancel.mutate(b.id, {
                          onError: (e) => Alert.alert('Could not cancel', e.message),
                        }),
                    },
                  ],
                ),
            },
          ]
        : []),
    ]);
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <AppText variant="heading">{dayTitle(day)}</AppText>
          <AppText muted variant="caption">
            {booked} of {rows.length} half-hour slots booked
            {venue.courtsCount > 1 ? ` on court ${court}` : ''}
          </AppText>
        </View>
        {query.isFetching ? <ActivityIndicator color={colors.primary} /> : null}
      </View>

      {venue.courtsCount > 1 ? (
        <View style={styles.tabs}>
          {Array.from({ length: venue.courtsCount }, (_, i) => i + 1).map((c) => (
            <Pressable
              key={c}
              onPress={() => {
                setCourt(c);
                setPicked(null);
              }}
              style={[styles.tab, c === court && { borderBottomColor: colors.primary }]}
            >
              <AppText variant="label" color={c === court ? colors.primary : colors.textMuted}>
                Court {c}
              </AppText>
            </Pressable>
          ))}
        </View>
      ) : null}

      {query.isError ? (
        <Button
          label="Could not load slots. Retry"
          variant="secondary"
          onPress={() => void query.refetch()}
        />
      ) : null}

      {rows.map((row) => {
        const past = row.startMs + STEP_MS <= clock;
        const b = row.booking;
        const isPicked = picked?.startMs === row.startMs;
        return (
          <View key={row.startMs}>
            <Pressable
              disabled={!b && past}
              onPress={() => (b ? showBooked(row) : pickFree(row))}
              style={styles.row}
            >
              <View style={[styles.time, isPicked && { borderColor: colors.primary }]}>
                <AppText variant="label" center>
                  {row.label}
                </AppText>
              </View>
              <View
                style={[
                  styles.status,
                  b
                    ? { backgroundColor: b.source === 'app' ? colors.success : colors.warning }
                    : { backgroundColor: colors.border, opacity: past ? 0.4 : 1 },
                ]}
              >
                <AppText
                  variant="caption"
                  center
                  color={b ? colors.textInverse : colors.textMuted}
                  numberOfLines={1}
                >
                  {b ? (b.source === 'app' ? 'Booked' : 'Walk-in') : past ? '—' : 'Free'}
                </AppText>
              </View>
            </Pressable>
            {isPicked ? (
              <View style={styles.form}>
                <AppText variant="label">
                  Walk-in from {row.label.split(' - ')[0]} · {hoursLabel(walkInMinutes)}
                </AppText>
                <View style={styles.methods}>
                  {WALK_IN_MINUTES.map((minutes) => (
                    <Button
                      key={minutes}
                      label={hoursLabel(minutes)}
                      variant={walkInMinutes === minutes ? 'primary' : 'secondary'}
                      onPress={() => {
                        setWalkInMinutes(minutes);
                        setAmount(priceFor(minutes));
                      }}
                    />
                  ))}
                </View>
                <TextField label="Customer name" value={customer} onChangeText={setCustomer} />
                <TextField
                  label="Amount collected (₹)"
                  value={amount}
                  onChangeText={setAmount}
                  keyboardType="decimal-pad"
                />
                <View style={styles.methods}>
                  {METHODS.map((m) => (
                    <Button
                      key={m}
                      label={m}
                      variant={method === m ? 'primary' : 'secondary'}
                      onPress={() => setMethod(m)}
                    />
                  ))}
                </View>
                <Button label="Save walk-in" loading={walkIn.isPending} onPress={saveWalkIn} />
                <Button label="Close" variant="secondary" onPress={() => setPicked(null)} />
              </View>
            ) : null}
          </View>
        );
      })}

      <View style={styles.headerRow}>
        <Button
          label="Previous day"
          variant="secondary"
          onPress={() => {
            setOffset(offset - 1);
            setPicked(null);
          }}
        />
        <View style={{ flex: 1 }} />
        <Button
          label="Next day"
          variant="secondary"
          onPress={() => {
            setOffset(offset + 1);
            setPicked(null);
          }}
        />
      </View>
    </View>
  );
}

const makeStyles = (colors: AppColors) =>
  StyleSheet.create({
    card: {
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    tab: { paddingVertical: spacing.xs, borderBottomWidth: 2, borderBottomColor: 'transparent' },
    row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'stretch' },
    time: {
      flex: 2,
      paddingVertical: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: colors.border,
      justifyContent: 'center',
    },
    status: {
      flex: 1,
      borderRadius: radius.sm,
      justifyContent: 'center',
      paddingHorizontal: spacing.xs,
    },
    form: { gap: spacing.sm, paddingVertical: spacing.sm },
    methods: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  });
