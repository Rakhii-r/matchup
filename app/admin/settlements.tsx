import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { partnerRepository } from '@features/partner/data/partnerRepository';
import {
  courtTime,
  istDay,
  rupees,
  validDay,
  type VenueSettlement,
} from '@features/partner/domain/ownerDashboard';
import { radius, spacing, type AppColors } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { Screen } from '@shared/ui/Screen';
import { TextField } from '@shared/ui/TextField';

/** Last Sunday (IST), the usual weekly cut-off. */
function lastSunday(now: number): string {
  const today = new Date(istDay(now) + 'T00:00:00Z');
  const back = today.getUTCDay() === 0 ? 7 : today.getUTCDay();
  return istDay(now, -back);
}

/**
 * Weekly manual settlement (superadmin). All online payments sit in the one
 * SIXFOUR 24 Razorpay account; this shows what each venue is owed for slots
 * played up to the cut-off day, and records a payout after the team has paid
 * it by UPI/NEFT. Recording does not move money.
 */
export default function SettlementsScreen(): React.ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [now] = useState(() => Date.now());
  const [upto, setUpto] = useState(() => lastSunday(now));
  const valid = validDay(upto);
  const list = useQuery({
    queryKey: ['admin', 'settlements', upto],
    enabled: valid,
    queryFn: () => partnerRepository.listSettlements(upto),
  });
  const owedTotal = (list.data ?? []).reduce((sum, v) => sum + v.owed, 0);

  return (
    <Screen scroll>
      <AppText muted variant="caption" style={{ marginBottom: spacing.md }}>
        Players pay into the SIXFOUR 24 Razorpay account. Pay each venue what it is owed, then
        record the payout here with the UPI or bank reference.
      </AppText>
      <TextField label="Slots played up to (YYYY-MM-DD, IST)" value={upto} onChangeText={setUpto} />
      <View style={styles.row}>
        <Button label="Last Sunday" variant="secondary" onPress={() => setUpto(lastSunday(now))} />
        <Button label="Today" variant="secondary" onPress={() => setUpto(istDay(now))} />
      </View>
      {!valid ? <AppText color={colors.danger}>Enter a valid date.</AppText> : null}
      {list.isLoading ? <ActivityIndicator color={colors.primary} /> : null}
      {list.isError ? (
        <Button label="Could not load. Retry" variant="secondary" onPress={() => void list.refetch()} />
      ) : null}
      {list.data ? (
        <AppText variant="heading" style={{ marginVertical: spacing.md }}>
          Owed to venues {rupees(owedTotal)}
        </AppText>
      ) : null}
      {(list.data ?? []).map((v) => (
        <VenueCard key={v.venue} v={v} upto={upto} styles={styles} />
      ))}
      {list.data && list.data.length === 0 ? <AppText muted>No online bookings yet.</AppText> : null}
    </Screen>
  );
}

function VenueCard({
  v,
  upto,
  styles,
}: {
  v: VenueSettlement;
  upto: string;
  styles: ReturnType<typeof makeStyles>;
}): React.ReactNode {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [paying, setPaying] = useState(false);
  const [reference, setReference] = useState('');
  const lines = useQuery({
    queryKey: ['admin', 'settlement-lines', v.venue, upto],
    enabled: open,
    queryFn: () => partnerRepository.listSettlementLines(v.venue, upto),
  });
  const record = useMutation({
    mutationFn: () => partnerRepository.recordPayout(v.venue, upto, reference),
    onSuccess: (r) => {
      setPaying(false);
      setReference('');
      void qc.invalidateQueries({ queryKey: ['admin'] });
      Alert.alert('Payout recorded', `${rupees(r.amount)} for ${r.bookings} bookings.`);
    },
    onError: (e) => Alert.alert('Could not record', e.message),
  });

  return (
    <View style={styles.card}>
      <AppText variant="heading">{v.name}</AppText>
      <AppText variant="label">Owed {rupees(v.owed)}</AppText>
      <AppText muted variant="caption">
        {v.bookings} played bookings · online {rupees(v.online)} · commission {rupees(v.commission)}
        {v.bps !== null ? ` (${v.bps / 100}%)` : ''} · GST {rupees(v.gst ?? 0)}
      </AppText>
      {v.at_venue > 0 ? (
        <AppText muted variant="caption">
          Owner collected the other half at the venue: {rupees(v.at_venue)}
        </AppText>
      ) : null}
      {v.upcoming > 0 ? (
        <AppText muted variant="caption">Not yet played (owed later): {rupees(v.upcoming)}</AppText>
      ) : null}
      <AppText muted variant="caption">
        Last payout:{' '}
        {v.last_payout
          ? `${courtTime(v.last_payout.date)} · ${rupees(v.last_payout.amount)} · Ref ${v.last_payout.reference}`
          : 'none'}
      </AppText>
      <View style={styles.row}>
        <Button
          label={open ? 'Hide bookings' : 'Show bookings'}
          variant="secondary"
          onPress={() => setOpen(!open)}
        />
        {v.bookings > 0 && !paying ? <Button label="Mark paid" onPress={() => setPaying(true)} /> : null}
      </View>
      {open && lines.isLoading ? <ActivityIndicator /> : null}
      {open
        ? (lines.data ?? []).map((l) => (
            <AppText key={l.id} variant="caption">
              {courtTime(l.starts)} · Court {l.court} · {l.customer} · {l.pay_mode === 'half' ? 'Half' : 'Full'}{' '}
              {rupees(l.online)} − {rupees(l.commission)} − GST {rupees(l.gst ?? 0)} = {rupees(l.owed)}
            </AppText>
          ))
        : null}
      {paying ? (
        <View style={{ gap: spacing.sm }}>
          <AppText>
            Record {rupees(v.owed)} paid to {v.name} for slots up to {upto}?
          </AppText>
          <TextField label="UPI / bank reference" value={reference} onChangeText={setReference} />
          <Button label="Record payout" loading={record.isPending} onPress={() => record.mutate()} />
          <Button label="Cancel" variant="secondary" onPress={() => setPaying(false)} />
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: AppColors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginVertical: spacing.sm },
    card: {
      gap: spacing.xs,
      padding: spacing.md,
      marginBottom: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
  });
