import { Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import type { Period } from '../domain/ownerDashboard';
import { useMyPartnerVenues } from './usePartner';
import { radius, spacing } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { IconChevron } from '@shared/ui/icons';

/** Building blocks shared by the owner home and its detail screens. */

export function Chips<T extends string>({
  options,
  value,
  onChange,
  labels,
}: {
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  labels?: Partial<Record<T, string>>;
}): React.ReactNode {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
      {options.map((o) => {
        const on = o === value;
        return (
          <Pressable
            key={o}
            onPress={() => onChange(o)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            style={{
              paddingVertical: 6,
              paddingHorizontal: spacing.md,
              borderRadius: radius.sm,
              borderWidth: 1,
              borderColor: on ? colors.primary : colors.border,
              backgroundColor: on ? colors.primary : 'transparent',
            }}
          >
            <AppText variant="label" color={on ? colors.textInverse : colors.text}>
              {labels?.[o] ?? o}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Home periods. Custom dates live on the Money screen. */
export const HOME_PERIODS = [
  'Today',
  'This week',
  'This month',
] as const satisfies readonly Period[];
export const PERIOD_LABELS = { 'This week': 'Week', 'This month': 'Month' } as const;

export type Tone = 'neutral' | 'online' | 'walkin';

/** Tile with a small label, a big number and a caption. */
export function KpiCard({
  icon,
  label,
  value,
  caption,
  tone = 'neutral',
  onPress,
}: {
  icon?: (color: string) => React.ReactNode;
  label: string;
  value: string;
  caption?: string;
  tone?: Tone;
  onPress?: () => void;
}): React.ReactNode {
  const { colors } = useTheme();
  const bg =
    tone === 'online'
      ? colors.success + '1F'
      : tone === 'walkin'
        ? colors.warning + '26'
        : colors.surface;
  const ink = tone === 'online' ? colors.success : colors.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={{
        flex: 1,
        minWidth: 0,
        gap: 2,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: tone === 'neutral' ? colors.border : 'transparent',
        backgroundColor: bg,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {icon?.(tone === 'neutral' ? colors.textMuted : ink)}
        <AppText variant="caption" color={tone === 'neutral' ? colors.textMuted : ink}>
          {label}
        </AppText>
      </View>
      <AppText variant="heading" color={ink} numberOfLines={1}>
        {value}
      </AppText>
      {caption ? (
        <AppText variant="caption" color={tone === 'neutral' ? colors.textMuted : ink}>
          {caption}
        </AppText>
      ) : null}
    </Pressable>
  );
}

/** Full-width row card that opens a screen: label on the left, value on the right. */
export function NavCard({
  icon,
  label,
  value,
  onPress,
}: {
  icon: (color: string) => React.ReactNode;
  label: string;
  value: string;
  onPress: () => void;
}): React.ReactNode {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
      }}
    >
      {icon(colors.text)}
      <AppText variant="label" style={{ flex: 1 }}>
        {label}
      </AppText>
      <AppText variant="caption" muted>
        {value}
      </AppText>
      <IconChevron size={16} color={colors.textMuted} />
    </Pressable>
  );
}

export function Pill({ text, tone }: { text: string; tone: 'online' | 'walkin' }): React.ReactNode {
  const { colors } = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: spacing.sm,
        paddingVertical: 2,
        borderRadius: radius.pill,
        backgroundColor: tone === 'online' ? colors.success + '1F' : colors.warning + '26',
      }}
    >
      <AppText variant="caption" color={tone === 'online' ? colors.success : colors.text}>
        {text}
      </AppText>
    </View>
  );
}

/** The venue for a /partner/[venueId]/... screen, from the owner's venue list. */
export function useRouteVenue() {
  const { venueId } = useLocalSearchParams<{ venueId: string }>();
  const venues = useMyPartnerVenues();
  return { venues, venue: venues.data?.find((v) => v.id === venueId && v.role === 'owner') };
}
