export interface CourtReceipt {
  id: string;
  booking: string | null;
  /** Paid online, paise. */
  amount: number;
  /** Booking value, paise. */
  total: number;
  /** Still to pay the owner at the venue (half payments), paise. */
  due_at_venue: number;
  refund: 'Paid' | 'Refund pending' | 'Refunded';
  pin: string | null;
  /** Box door code (ThingsBoard controller), from payment until the slot ends. */
  door_code: string | null;
  used: boolean;
  keypad: boolean;
  starts: string;
  venue_name: string;
}
export interface CourtDayBooking {
  id: string;
  court: number;
  starts: string;
  ends: string;
  status: 'confirmed' | 'cancelled';
  source: 'app' | 'offline';
  customer: string;
  total: number | null;
  paid_online: number | null;
  due_at_venue: number;
  pay_mode: 'full' | 'half' | 'offline' | null;
  hours: number;
  receipt: string;
  method: string | null;
}
export interface CourtDashboard {
  bps: number | null;
  /** Hourly price in rupees. */
  price: number | null;
  bookings: CourtDayBooking[];
  /** gst = 18% GST on the commission; missing before 20261204120000. */
  money: Record<'online' | 'at_venue' | 'offline' | 'refunds' | 'commission' | 'unpaid', number> & {
    gst?: number;
  };
  payouts: { id: string; amount: number; bookings: number; reference: string; date: string }[];
  courts: {
    court: number;
    configured: boolean;
    seen: string | null;
    locked: boolean | null;
    lit: boolean | null;
    current_slot: { start: string; end: string } | null;
    next_slot: string | null;
    last_result: string | null;
  }[];
}
/** One venue row on the admin Settlements screen. Money in paise. */
export interface VenueSettlement {
  venue: string;
  name: string;
  bps: number | null;
  bookings: number;
  online: number;
  commission: number;
  gst?: number;
  owed: number;
  at_venue: number;
  upcoming: number;
  last_payout: { amount: number; date: string; reference: string } | null;
}
export interface SettlementLine {
  id: string;
  court: number;
  starts: string;
  customer: string;
  pay_mode: 'full' | 'half';
  total: number;
  online: number;
  commission: number;
  gst?: number;
  owed: number;
}

/** A player cancels up to this long before play; after that, no cancel or refund. */
export const PLAYER_CANCEL_CUTOFF_MS = 2 * 3600_000;

/** IST calendar day (YYYY-MM-DD) for an instant, shifted by whole days. */
export function istDay(instant: number, addDays = 0): string {
  return new Date(instant + 330 * 60_000 + addDays * 86400_000).toISOString().slice(0, 10);
}

export const rupees = (paise: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  }).format(paise / 100);
export const courtTime = (date: string) =>
  new Date(date).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
export type Period = 'Today' | 'This week' | 'This month' | 'Custom dates';
export function periodDates(period: Period, instant = new Date()) {
  const day = new Date(instant.getTime() + 330 * 60_000);
  const first = new Date(day);
  const last = new Date(day);
  if (period === 'This week') {
    first.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    last.setTime(first.getTime() + 6 * 86400_000);
  } else if (period === 'This month') {
    first.setUTCDate(1);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
  }
  return [first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)] as const;
}
export function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

const clock = (date: string) =>
  new Date(date).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
  });
/** "5:00 pm–6:30 pm" in IST. */
export const slotTimes = (starts: string, ends: string) => `${clock(starts)}–${clock(ends)}`;
