import { useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';

import { partnerRepository } from '@features/partner/data/partnerRepository';
import { courtTime, periodDates, slotTimes } from '@features/partner/domain/ownerDashboard';
import { Chips, useRouteVenue } from '@features/partner/presentation/OwnerKpi';
import { useOwnerDashboard, useOwnerWrite } from '@features/partner/presentation/usePartner';
import { radius, spacing } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { Screen } from '@shared/ui/Screen';

const MINUTES = ['5', '15', '30', '60'] as const;
type Minutes = (typeof MINUTES)[number];
const MINUTE_LABELS = { '5': '5 min', '15': '15 min', '30': '30 min', '60': '1 hr' } as const;
type Action = 'open' | 'lock' | 'lights_on' | 'lights_off';
const SENT: Record<Action, string> = {
  open: 'Door opened',
  lock: 'Door locked',
  lights_on: 'Lights on',
  lights_off: 'Lights off',
};

/**
 * Owner: door and lights per court. ThingsBoard box courts (court-door) open
 * for a chosen time, then the box locks again; keypad controller courts
 * (court-controller) unlock and light for the same time.
 */
export default function OwnerDoorScreen(): React.ReactNode {
  const { colors } = useTheme();
  const { venue, venues } = useRouteVenue();
  const [today] = periodDates('Today');
  const dash = useOwnerDashboard(venue?.id ?? '', today, today, !!venue);
  const doorCourts = useQuery({
    queryKey: ['partner', 'door-courts', venue?.id],
    enabled: !!venue,
    queryFn: () => partnerRepository.doorCourts(venue!.id),
  });
  const [minutes, setMinutes] = useState<Minutes>('15');
  // What this phone last sent per court. The box does not report its state yet.
  const [lastSent, setLastSent] = useState<Record<number, string>>({});

  const door = useMutation({
    mutationFn: (i: { court: number; action: Action; minutes?: number }) =>
      partnerRepository.doorCommand(venue!.id, i.court, i.action, i.minutes),
    onSuccess: (_, i) =>
      setLastSent((s) => ({
        ...s,
        [i.court]: `${SENT[i.action]}${i.minutes ? ` for ${MINUTE_LABELS[String(i.minutes) as Minutes]}` : ''} at ${courtTime(new Date().toISOString())}`,
      })),
    onError: (e) => Alert.alert("Couldn't reach the box", e.message),
  });
  const keypad = useOwnerWrite(
    (i: { court: number; op: 'unlock' | 'on' | 'off'; minutes: number }) =>
      partnerRepository.courtCommand(venue!.id, i.court, i.op, i.minutes),
  );

  if (!venue) {
    return (
      <Screen>
        {venues.isLoading ? <ActivityIndicator /> : <AppText>Venue not found.</AppText>}
      </Screen>
    );
  }

  const card = {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  };
  const m = Number(minutes);
  const confirmOpen = (court: number, run: () => void) =>
    Alert.alert(
      `Open the court ${court} door for ${MINUTE_LABELS[minutes]}?`,
      'The lights come on as the door opens.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Open door', onPress: run },
      ],
    );

  const courts = Array.from({ length: venue.courtsCount }, (_, i) => i + 1);
  return (
    <Screen scroll>
      <View style={{ gap: spacing.md }}>
        <View style={{ gap: spacing.xs }}>
          <AppText variant="label">Open the door for</AppText>
          <Chips options={MINUTES} value={minutes} onChange={setMinutes} labels={MINUTE_LABELS} />
        </View>
        {(dash.isLoading || doorCourts.isLoading) && <ActivityIndicator />}

        {courts.map((court) => {
          const info = dash.data?.courts.find((c) => c.court === court);
          const isBox = doorCourts.data?.includes(court) ?? false;
          const isKeypad = !isBox && !!info?.configured;
          const next = info?.current_slot
            ? `Booked now ${slotTimes(info.current_slot.start, info.current_slot.end)}`
            : info?.next_slot
              ? `Next booking ${courtTime(info.next_slot)}`
              : 'No more bookings today';

          if (!isBox && !isKeypad) {
            return (
              <View key={court} style={card}>
                <AppText variant="label">Court {court}</AppText>
                <AppText muted variant="caption">
                  No controller installed. Ask the SIXFOUR 24 team to fit one.
                </AppText>
              </View>
            );
          }

          const busy = door.isPending || keypad.isPending;
          return (
            <View key={court} style={card}>
              <AppText variant="heading">Court {court}</AppText>
              <View style={{ gap: 2 }}>
                {isKeypad && info?.seen ? (
                  <AppText>
                    Door {info.locked ? 'locked' : 'open'} · Lights {info.lit ? 'on' : 'off'}
                  </AppText>
                ) : null}
                {isBox ? (
                  <AppText>{lastSent[court] ?? 'No command sent from this phone yet'}</AppText>
                ) : null}
                <AppText muted variant="caption">
                  {next}. Players open the door with their booking code.
                </AppText>
              </View>
              <Button
                label={`Open door · ${MINUTE_LABELS[minutes]}`}
                loading={busy}
                onPress={() =>
                  confirmOpen(court, () =>
                    isBox
                      ? door.mutate({ court, action: 'open', minutes: m })
                      : keypad.mutate(
                          { court, op: 'unlock', minutes: m },
                          {
                            onError: (e) => Alert.alert("Couldn't reach the controller", e.message),
                          },
                        ),
                  )
                }
              />
              {isBox ? (
                <Button
                  label="Lock now"
                  variant="secondary"
                  disabled={busy}
                  onPress={() => door.mutate({ court, action: 'lock' })}
                />
              ) : null}
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <View style={{ flex: 1 }}>
                  <Button
                    label="Lights on"
                    variant="secondary"
                    disabled={busy}
                    onPress={() =>
                      isBox
                        ? door.mutate({ court, action: 'lights_on' })
                        : keypad.mutate(
                            { court, op: 'on', minutes: m },
                            {
                              onError: (e) =>
                                Alert.alert("Couldn't reach the controller", e.message),
                            },
                          )
                    }
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Button
                    label="Lights off"
                    variant="secondary"
                    disabled={busy}
                    onPress={() =>
                      isBox
                        ? door.mutate({ court, action: 'lights_off' })
                        : keypad.mutate(
                            { court, op: 'off', minutes: m },
                            {
                              onError: (e) =>
                                Alert.alert("Couldn't reach the controller", e.message),
                            },
                          )
                    }
                  />
                </View>
              </View>
              <AppText muted variant="caption">
                {isBox
                  ? 'The lights come on when the door opens. The door locks and the lights go off when the time is up.'
                  : 'The lights come on when the door opens. The door locks itself when it closes.'}
              </AppText>
            </View>
          );
        })}
      </View>
    </Screen>
  );
}
