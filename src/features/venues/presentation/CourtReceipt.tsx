import { useQuery } from '@tanstack/react-query';
import { venueBookingRepository } from '@features/venues/data/venueBookingRepository';
import { useAuthStore } from '@core/auth/authStore';
import { AppText } from '@shared/ui/AppText';
import { rupees, type CourtReceipt as Receipt } from '@features/partner/domain/ownerDashboard';

export function useCourtReceipts(visible = true) {
  const uid = useAuthStore((s) => s.session?.user.id);
  return useQuery({
    queryKey: ['court-receipts', uid],
    enabled: !!uid && visible,
    refetchInterval: visible ? 10000 : false,
    gcTime: 0,
    queryFn: () => venueBookingRepository.listMyReceipts(),
  });
}
export function CourtReceipt({ receipt, active }: { receipt?: Receipt; active: boolean }) {
  if (!receipt) return null;
  return (
    <AppText variant="label">
      {receipt.refund} · {rupees(receipt.amount)} online
      {receipt.due_at_venue > 0 ? ` · ${rupees(receipt.due_at_venue)} to pay at the venue` : ''}
      {active && receipt.door_code
        ? ` · Door code ${receipt.door_code}: type it and # on the keypad at the box during your slot`
        : ''}
      {active &&
        receipt.keypad &&
        (receipt.used
          ? ' · Entry used. Contact the venue for re-entry.'
          : receipt.pin
            ? ' · Court keypad code ' + receipt.pin
            : ' · Entry code appears 30 minutes before play.')}
    </AppText>
  );
}
export function UnbookedRefunds({ receipts }: { receipts?: Receipt[] }) {
  return (
    <>
      {receipts
        ?.filter((r) => !r.booking)
        .map((r) => (
          <AppText key={r.id}>
            {r.venue_name} · Slot unavailable · {r.refund} · {rupees(r.amount)}
          </AppText>
        ))}
    </>
  );
}
