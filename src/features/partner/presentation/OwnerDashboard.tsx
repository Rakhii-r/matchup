import { useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';

import { partnerRepository } from '@features/partner/data/partnerRepository';
import { courtTime, periodDates, rupees, validDay, type Period } from '../domain/ownerDashboard';
import type { PartnerVenue } from '../domain/partnerSchema';
import { OwnerSlotGrid } from './OwnerSlotGrid';
import { useOwnerDashboard, useOwnerWrite } from './usePartner';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { TextField } from '@shared/ui/TextField';
import { useTheme } from '@shared/theme/ThemeContext';

const periods: Period[] = ['Today', 'This week', 'This month', 'Custom dates'];
type DoorAction = 'open' | 'lock' | 'lights_on' | 'lights_off';
const doorLabels: Record<DoorAction, string> = {
  open: 'Open door',
  lock: 'Lock door',
  lights_on: 'Lights on',
  lights_off: 'Lights off',
};

/**
 * Owner home. Top: the day's slot grid. Below: money for a period (by play
 * date), what SIXFOUR 24 still owes the venue, recent weekly payouts, and the
 * keypad court controls.
 */
export function OwnerDashboard({ venue }: { venue: PartnerVenue }) {
  const { colors } = useTheme();
  const [period, setPeriod] = useState<Period>('This week');
  const [customStart, setStart] = useState(periodDates('Today')[0]);
  const [customEnd, setEnd] = useState(customStart);
  const [first, last] = period === 'Custom dates' ? [customStart, customEnd] : periodDates(period);
  const valid = validDay(first) && validDay(last) && first <= last;
  const [minutes, setMinutes] = useState('15');
  const query = useOwnerDashboard(venue.id, first, last, valid);
  const command = useOwnerWrite(
    (input: { court: number; op: 'unlock' | 'on' | 'off'; minutes: number }) =>
      partnerRepository.courtCommand(venue.id, input.court, input.op, input.minutes),
  );
  const doorCourts = useQuery({
    queryKey: ['partner', 'door-courts', venue.id],
    queryFn: () => partnerRepository.doorCourts(venue.id),
  });
  const door = useMutation({
    mutationFn: (input: { court: number; action: DoorAction }) =>
      partnerRepository.doorCommand(venue.id, input.court, input.action),
    onSuccess: (_, input) => Alert.alert(doorLabels[input.action] + ': sent to court ' + input.court),
    onError: (e) => Alert.alert('Could not send', e.message),
  });
  const sendDoor = (court: number, action: DoorAction) =>
    Alert.alert(doorLabels[action] + ' on court ' + court + '?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Confirm', onPress: () => door.mutate({ court, action }) },
    ]);

  const card = {
    padding: 14,
    gap: 8,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
  };
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 6 } as const;
  const data = query.data;
  const money = data?.money;
  const bookings = data?.bookings.filter((b) => b.status === 'confirmed') ?? [];
  const hours = (source: 'app' | 'offline') =>
    bookings.filter((b) => b.source === source).reduce((sum, b) => sum + b.hours, 0);

  const sendCommand = (court: number, op: 'unlock' | 'on' | 'off') => {
    if (!/^\d+$/.test(minutes) || +minutes < 1 || +minutes > 120) {
      Alert.alert('Choose 1–120 maintenance minutes');
      return;
    }
    Alert.alert(
      op === 'unlock'
        ? 'Open the door of court ' + court + '?'
        : (op === 'on' ? 'Switch on' : 'Switch off') + ' the lights of court ' + court + '?',
      op === 'unlock' ? 'The lights switch on as the door opens.' : undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Confirm',
          onPress: () =>
            command.mutate(
              { court, op, minutes: +minutes },
              { onError: (e) => Alert.alert('Could not send', e.message) },
            ),
        },
      ],
    );
  };

  return (
    <View style={{ gap: 12 }}>
      <AppText variant="heading">{venue.name}</AppText>
      <OwnerSlotGrid venue={venue} />
      {data && (
        <View style={card}>
          <AppText variant="heading">Door and lights</AppText>
          <AppText muted variant="caption">
            Open door unlocks the court and the playing lights switch on as the door opens. The door
            locks again by itself when it closes. Outside a booking, the lights stay on for the
            minutes below.
          </AppText>
          <TextField
            label="Minutes (outside a booking)"
            value={minutes}
            onChangeText={setMinutes}
            keyboardType="numeric"
          />
          {data.courts.map((d) => {
            const online = !!d.seen && query.dataUpdatedAt - Date.parse(d.seen) < 20000;
            if (doorCourts.data?.includes(d.court)) {
              return (
                <View key={d.court} style={{ gap: 6, paddingVertical: 6 }}>
                  <AppText variant="label">Court {d.court} · Box controller</AppText>
                  <AppText muted variant="caption">
                    Players open the door with their booking code during their slot. The door locks
                    and the lights switch off when the slot ends.
                  </AppText>
                  <View style={row}>
                    {(Object.keys(doorLabels) as DoorAction[]).map((action) => (
                      <Button
                        key={action}
                        label={doorLabels[action]}
                        disabled={door.isPending}
                        variant={action === 'open' ? 'primary' : 'secondary'}
                        onPress={() => sendDoor(d.court, action)}
                      />
                    ))}
                  </View>
                </View>
              );
            }
            return (
              <View key={d.court} style={{ gap: 6, paddingVertical: 6 }}>
                <AppText variant="label">
                  Court {d.court} ·{' '}
                  {!d.configured
                    ? 'No controller installed'
                    : online
                      ? 'Online'
                      : 'Controller offline'}
                </AppText>
                {!d.configured ? (
                  <AppText muted variant="caption">
                    Ask the SIXFOUR 24 team to install the door and lights controller on this court.
                  </AppText>
                ) : (
                  <>
                    {d.seen && (
                      <AppText>
                        Door {d.locked ? 'locked' : 'open'} · Lights {d.lit ? 'on' : 'off'} · as of{' '}
                        {courtTime(d.seen)}
                      </AppText>
                    )}
                    {d.last_result && <AppText muted>Last command: {d.last_result}</AppText>}
                    <View style={row}>
                      {(['unlock', 'on', 'off'] as const).map((op, i) => (
                        <Button
                          key={op}
                          label={['Open door', 'Lights on', 'Lights off'][i]!}
                          disabled={!online || command.isPending}
                          variant={op === 'unlock' ? 'primary' : 'secondary'}
                          onPress={() => sendCommand(d.court, op)}
                        />
                      ))}
                    </View>
                  </>
                )}
              </View>
            );
          })}
        </View>
      )}

      <View style={row}>
        {periods.map((p) => (
          <Button
            key={p}
            label={p}
            variant={period === p ? 'primary' : 'secondary'}
            onPress={() => setPeriod(p)}
          />
        ))}
      </View>
      {period === 'Custom dates' && (
        <View style={card}>
          <TextField label="From (YYYY-MM-DD)" value={customStart} onChangeText={setStart} />
          <TextField label="Through (YYYY-MM-DD)" value={customEnd} onChangeText={setEnd} />
        </View>
      )}
      {!valid && <AppText>Enter a valid start and end date.</AppText>}
      {valid && query.isLoading && <ActivityIndicator />}
      {query.isError && <Button label="Reload" onPress={() => void query.refetch()} />}
      {valid && data && money && (
        <>
          <View style={card}>
            <AppText variant="caption">
              PLAY DATE · {first} — {last} IST
            </AppText>
            <AppText variant="heading">{hours('app') + hours('offline')} hours booked</AppText>
            <AppText>
              {hours('app')} app hours · {hours('offline')} walk-in hours
            </AppText>
          </View>
          <View style={card}>
            <AppText variant="heading">Money</AppText>
            <AppText>Paid online (to SIXFOUR 24) {rupees(money.online)}</AppText>
            <AppText>
              SIXFOUR 24 commission {rupees(money.commission)}
              {data.bps !== null ? ` · ${data.bps / 100}%` : ''}
            </AppText>
            <AppText>Balance to collect at venue (half payments) {rupees(money.at_venue)}</AppText>
            <AppText>Walk-ins collected {rupees(money.offline)}</AppText>
            <AppText>Refunded to players {rupees(money.refunds)}</AppText>
          </View>
          <View style={card}>
            <AppText variant="heading">Payouts from SIXFOUR 24</AppText>
            <AppText variant="label">Owed to you now {rupees(money.unpaid)}</AppText>
            <AppText muted variant="caption">
              Online payments for played slots, minus commission. Paid to you weekly.
            </AppText>
            {data.payouts.length === 0 ? (
              <AppText muted>No payouts yet.</AppText>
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
      )}
    </View>
  );
}
