import { ActivityIndicator } from 'react-native';

import { OwnerSlotGrid } from '@features/partner/presentation/OwnerSlotGrid';
import { useRouteVenue } from '@features/partner/presentation/OwnerKpi';
import { AppText } from '@shared/ui/AppText';
import { Screen } from '@shared/ui/Screen';

/** Owner: the day's 30-minute slot grid (walk-ins, details, cancel). */
export default function OwnerSlotsScreen(): React.ReactNode {
  const { venue, venues } = useRouteVenue();
  if (!venue) {
    return (
      <Screen>
        {venues.isLoading ? <ActivityIndicator /> : <AppText>Venue not found.</AppText>}
      </Screen>
    );
  }
  return (
    <Screen scroll>
      <OwnerSlotGrid venue={venue} />
    </Screen>
  );
}
