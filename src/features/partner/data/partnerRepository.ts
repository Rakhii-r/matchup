import { supabase } from '@core/api/supabaseClient';
import { AppError, toAppError } from '@core/errors/AppError';
import type { AppErrorCode } from '@core/errors/AppError';
import type {
  PartnerRole,
  PartnerVenue,
  PartnerVenueStatus,
  VenueForm,
} from '@features/partner/domain/partnerSchema';
import type {
  CourtDashboard,
  SettlementLine,
  VenueSettlement,
} from '@features/partner/domain/ownerDashboard';

/**
 * Venue Partner (owners). Every rule lives in the RPCs of
 * 20261123110000_venue_partner_owners.sql; this file maps their tokens.
 */
const PARTNER_ERRORS: [token: string, code: AppErrorCode, message: string][] = [
  ['NOT_AUTHENTICATED', 'unauthorized', 'Please sign in again.'],
  ['ACCOUNT_INACTIVE', 'forbidden', 'Your account is not active.'],
  ['NOT_VENUE_OWNER', 'forbidden', 'Only the venue owner can change this.'],
  ['NOT_SUPERADMIN', 'forbidden', 'Only an admin can do this.'],
  ['NOT_AN_ADMIN', 'forbidden', 'Only an admin can do this.'],
  ['VENUE_NOT_FOUND', 'not_found', 'That venue no longer exists.'],
  ['VENUE_EXISTS', 'conflict', 'A venue with this name is already listed nearby.'],
  ['TOO_MANY_PENDING', 'rate_limited', 'You already have 3 venues waiting for approval.'],
  ['NAME_TOO_SHORT', 'validation', 'Enter the venue name.'],
  ['NAME_TOO_LONG', 'validation', 'Name is too long.'],
  ['ADDRESS_TOO_LONG', 'validation', 'Address is too long.'],
  ['BAD_COORDS', 'validation', 'Set the venue location.'],
  ['INVALID_PHONE', 'validation', 'Enter a 10-digit phone number.'],
  ['UNKNOWN_SPORT', 'validation', 'Pick at least one sport.'],
  ['BAD_COURTS', 'validation', 'Courts must be between 1 and 20.'],
  ['BAD_HOURS', 'validation', 'Opening and closing must be on the hour, closing after opening.'],
  ['BAD_SLOT', 'validation', 'Slots are 30 minutes.'],
  ['TOO_MANY_FACILITIES', 'validation', 'Up to 20 facilities.'],
  ['BAD_IMAGE', 'validation', 'That photo could not be used. Upload it again.'],
  ['INVALID_EMAIL', 'validation', 'Enter a valid email.'],
  ['WEAK_PASSWORD', 'validation', 'Password must be at least 8 characters.'],
  ['BAD_OWNER_NAME', 'validation', "Enter the owner's name."],
  ['Owner required', 'forbidden', 'Only the venue owner can do this.'],
  ['Superadmin required', 'forbidden', 'Only an admin can do this.'],
  ['SLOT_ALREADY_TAKEN', 'conflict', 'That slot is already booked.'],
  ['Slot already finished', 'validation', 'That slot has already finished.'],
  ['This paid slot has finished', 'validation', 'That slot has already finished.'],
  ['Nothing to settle', 'validation', 'Nothing is owed to this venue for those dates.'],
  ['Enter the UPI or bank reference', 'validation', 'Enter the UPI or bank reference (3–80 characters).'],
  ['Commission must be', 'validation', 'Commission must be between 0 and 50%.'],
  ['Controller offline', 'conflict', 'The court controller is offline.'],
  ['EMAIL_IN_USE', 'conflict', 'That email belongs to a player account. Use a different email for the owner.'],
];

function partnerError(error: unknown): AppError {
  const raw = (error as { message?: string } | null)?.message ?? '';
  for (const [token, code, message] of PARTNER_ERRORS) {
    if (raw.includes(token)) return new AppError(code, message, error);
  }
  return toAppError(error);
}

const hhmm = (t: string): string => t.slice(0, 5);

function formArgs(form: VenueForm) {
  return {
    in_name: form.name,
    in_address: form.address ? form.address : null,
    in_lat: form.lat,
    in_lng: form.lng,
    in_phone: form.phone ? form.phone : null,
    in_sports: form.sportTypes,
    in_courts: form.courtsCount,
    in_open: form.openTime,
    in_close: form.closeTime,
    in_slot: form.slotMinutes,
  };
}

export const partnerRepository = {
  /** Venues the caller owns or staffs. Empty for ordinary players. */
  async listMyVenues(): Promise<PartnerVenue[]> {
    const { data, error } = await supabase.rpc('list_my_partner_venues');
    if (error) throw partnerError(error);
    return (data ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      address: r.address,
      lat: r.lat,
      lng: r.lng,
      phone: r.phone,
      sportTypes: r.sport_types,
      courtsCount: r.courts_count,
      openTime: hhmm(r.operating_hours_start),
      closeTime: hhmm(r.operating_hours_end),
      slotMinutes: r.slot_duration_minutes,
      facilities: r.facilities ?? [],
      imageUrl: r.image_url,
      status: r.status as PartnerVenueStatus,
      role: r.role as PartnerRole,
    }));
  },

  async updateVenue(venueId: string, form: VenueForm, imageUrl: string | null): Promise<void> {
    const { error } = await supabase.rpc('update_venue_details', {
      in_venue_id: venueId,
      ...formArgs(form),
      in_facilities: form.facilities,
      in_image_url: imageUrl,
    });
    if (error) throw partnerError(error);
  },

  /**
   * Uploads a JPEG cover photo (base64 from the image picker) to
   * venue-images/partner/<venueId>/. Storage RLS lets only the owner write
   * there. Returns the public URL to pass to updateVenue.
   */
  async uploadCoverPhoto(venueId: string, base64: string): Promise<string> {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const path = `partner/${venueId}/cover.jpg`;
    const { error } = await supabase.storage
      .from('venue-images')
      .upload(path, bytes, { contentType: 'image/jpeg', upsert: true });
    if (error) throw partnerError(error);
    const { data } = supabase.storage.from('venue-images').getPublicUrl(path);
    // Bust the CDN cache so a replaced photo shows immediately.
    return `${data.publicUrl}?v=${Date.now()}`;
  },

  /**
   * Superadmin: creates (or reuses) the owner's email + password login and makes
   * it the venue's owner. Runs in supabase/functions/admin-create-owner because
   * creating an auth user needs the service role.
   */
  async createOwner(input: {
    venueId: string;
    name: string;
    email: string;
    password: string;
  }): Promise<void> {
    const { error } = await supabase.functions.invoke('admin-create-owner', {
      body: { venue_id: input.venueId, name: input.name, email: input.email, password: input.password },
    });
    if (!error) return;
    // The function answers { error: TOKEN }; read it out of the HTTP error.
    const context = (error as { context?: Response }).context;
    const token = context
      ? await context
          .json()
          .then((b: { error?: unknown }) => (typeof b.error === 'string' ? b.error : ''))
          .catch(() => '')
      : '';
    throw partnerError({ message: token || error.message });
  },

  /** Owner home: bookings, money and court devices for an IST date range. */
  async ownerDashboard(venueId: string, firstDay: string, lastDay: string): Promise<CourtDashboard> {
    const { data, error } = await supabase.rpc('owner_dashboard' as never, {
      v: venueId,
      first_day: firstDay,
      last_day: lastDay,
    } as never);
    if (error) throw partnerError(error);
    return data as unknown as CourtDashboard;
  },

  /** Owner taps a free hour on the slot grid: a paid-at-venue walk-in. */
  async recordWalkIn(input: {
    venueId: string;
    court: number;
    startIso: string;
    endIso: string;
    customer: string;
    amountPaise: number;
    method: 'Cash' | 'UPI' | 'Card' | 'Other';
  }): Promise<void> {
    const { error } = await supabase.rpc('reserve_court_sale' as never, {
      v: input.venueId,
      c: input.court,
      s: input.startIso,
      e: input.endIso,
      guest: input.customer,
      offline_amount: input.amountPaise,
      paid_via: input.method,
    } as never);
    if (error) throw partnerError(error);
  },

  /** Owner cancels a booking; a paid app booking is refunded in full. */
  async cancelSlot(bookingId: string): Promise<void> {
    const { error } = await supabase.rpc('owner_cancel_slot' as never, { booking_id: bookingId } as never);
    if (error) throw partnerError(error);
  },

  async courtCommand(venueId: string, court: number, operation: 'unlock' | 'on' | 'off', minutes: number): Promise<void> {
    const { error } = await supabase.rpc('owner_court_command' as never, {
      v: venueId,
      c: court,
      operation,
      minutes,
    } as never);
    if (error) throw partnerError(error);
  },

  /** Courts of this venue whose ThingsBoard box controller has a door. */
  async doorCourts(venueId: string): Promise<number[]> {
    const { data, error } = await supabase.rpc('owner_door_courts' as never, { v: venueId } as never);
    if (error) throw partnerError(error);
    return (data ?? []) as unknown as number[];
  },

  /**
   * Owner: open/lock the door or switch the lights, live on the box (court-door).
   * `minutes` (open only): the box locks the door again after that long.
   */
  async doorCommand(
    venueId: string,
    court: number,
    action: 'open' | 'lock' | 'lights_on' | 'lights_off',
    minutes?: number,
  ): Promise<void> {
    const { error } = await supabase.functions.invoke('court-door', {
      body: { venue_id: venueId, court, action, minutes },
    });
    if (!error) return;
    const context = (error as { context?: Response }).context;
    const message = context
      ? await context
          .json()
          .then((b: { error?: unknown }) => (typeof b.error === 'string' ? b.error : ''))
          .catch(() => '')
      : '';
    throw new AppError('conflict', message || 'Could not reach the box. Try again.', error);
  },

  /** Superadmin: hourly price (₹) and commission (basis points, 0–5000). */
  async configureCheckout(venueId: string, hourly: number, bps: number): Promise<void> {
    const { error } = await supabase.rpc('configure_venue_checkout' as never, {
      v: venueId,
      hourly,
      bps,
    } as never);
    if (error) throw partnerError(error);
  },

  /** Superadmin: issues a keypad controller credential. Shown once. */
  async provisionController(venueId: string, court: number): Promise<string> {
    const { data, error } = await supabase.rpc('provision_court_controller' as never, {
      v: venueId,
      c: court,
    } as never);
    if (error) throw partnerError(error);
    return data as unknown as string;
  },

  /** Superadmin: what each venue is owed for slots played up to uptoDay (IST). */
  async listSettlements(uptoDay: string): Promise<VenueSettlement[]> {
    const { data, error } = await supabase.rpc('admin_settlements' as never, { upto_day: uptoDay } as never);
    if (error) throw partnerError(error);
    return (data ?? []) as unknown as VenueSettlement[];
  },

  async listSettlementLines(venueId: string, uptoDay: string): Promise<SettlementLine[]> {
    const { data, error } = await supabase.rpc('admin_settlement_lines' as never, {
      v: venueId,
      upto_day: uptoDay,
    } as never);
    if (error) throw partnerError(error);
    return (data ?? []) as unknown as SettlementLine[];
  },

  /** Superadmin: records that the team paid the venue (does not move money). */
  async recordPayout(venueId: string, uptoDay: string, reference: string): Promise<{ amount: number; bookings: number }> {
    const { data, error } = await supabase.rpc('admin_record_payout' as never, {
      v: venueId,
      upto_day: uptoDay,
      payment_reference: reference,
    } as never);
    if (error) throw partnerError(error);
    return data as unknown as { amount: number; bookings: number };
  },

  /** venue id → owner names, for the admin venue list. */
  async listOwners(): Promise<Map<string, string[]>> {
    const { data, error } = await supabase.rpc('admin_list_venue_owners');
    if (error) throw partnerError(error);
    const map = new Map<string, string[]>();
    for (const r of data ?? []) {
      map.set(r.venue_id, [...(map.get(r.venue_id) ?? []), r.owner_name]);
    }
    return map;
  },
};
