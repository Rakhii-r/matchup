import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuthStore } from '@core/auth/authStore';
import { partnerRepository } from '@features/partner/data/partnerRepository';
import type { VenueForm } from '@features/partner/domain/partnerSchema';

const myVenuesKey = ['partner', 'venues'] as const;
const ownersKey = ['partner', 'owners'] as const;

/** Venues the caller owns or staffs. */
export function useMyPartnerVenues() {
  return useQuery({ queryKey: myVenuesKey, queryFn: () => partnerRepository.listMyVenues() });
}

/** Admin only: owner names per venue. */
export function useVenueOwners() {
  const isAdmin = useAuthStore((s) => s.isAdmin);
  return useQuery({
    queryKey: ownersKey,
    queryFn: () => partnerRepository.listOwners(),
    enabled: isAdmin,
  });
}

/**
 * Register, edit and assign. Every write refreshes the partner list and the
 * player-facing venue queries, since name, location and courts show there.
 */
export function usePartnerActions() {
  const qc = useQueryClient();
  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ['partner'] });
    void qc.invalidateQueries({ queryKey: ['venues'] });
    void qc.invalidateQueries({ queryKey: ['venue-slots'] });
  };

  const update = useMutation({
    mutationFn: async (input: {
      venueId: string;
      form: VenueForm;
      photoBase64: string | null;
    }) => {
      const imageUrl = input.photoBase64
        ? await partnerRepository.uploadCoverPhoto(input.venueId, input.photoBase64)
        : null;
      await partnerRepository.updateVenue(input.venueId, input.form, imageUrl);
    },
    onSuccess: refresh,
  });

  const createOwner = useMutation({
    mutationFn: (input: { venueId: string; name: string; email: string; password: string }) =>
      partnerRepository.createOwner(input),
    onSuccess: refresh,
  });

  return { update, createOwner };
}

/** Owner home data for an IST date range; polls while open so new bookings appear. */
export function useOwnerDashboard(venueId: string, firstDay: string, lastDay: string, enabled = true) {
  const userId = useAuthStore((s) => s.session?.user.id);
  return useQuery({
    queryKey: ['partner', 'dashboard', userId, venueId, firstDay, lastDay],
    enabled: enabled && !!userId,
    refetchInterval: 15000,
    queryFn: () => partnerRepository.ownerDashboard(venueId, firstDay, lastDay),
  });
}

/** Any owner write (walk-in, cancel, court command) refreshes every slot view. */
export function useOwnerWrite<T>(run: (input: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await Promise.all(
        [['partner'], ['venue-slots'], ['my-bookings'], ['court-receipts']].map((queryKey) =>
          qc.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
}
