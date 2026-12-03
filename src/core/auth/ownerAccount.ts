import type { Session } from '@supabase/supabase-js';

/**
 * A venue owner's email login, made by the superadmin (admin-create-owner sets
 * app_metadata.venue_owner). Only the service role can write app_metadata, so a
 * player cannot make themselves one. Such accounts see only the owner screens.
 */
export function isVenueOwnerAccount(session: Session | null): boolean {
  return session?.user.app_metadata?.venue_owner === true;
}

/** Route roots an owner account may open; anything else sends them to /partner. */
export const OWNER_ROUTES = new Set(['partner', 'lights']);
