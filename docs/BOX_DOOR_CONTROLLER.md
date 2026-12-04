# Box door controller (ThingsBoard)

The box's controller is the existing ThingsBoard device for the court (Akhil box
court 1 first). The app never talks to the device directly: Supabase
`court-door` sends **one-way RPCs** through ThingsBoard
(`POST /api/rpc/oneway/{deviceId}`). The firmware must handle the three methods
below. Schema: `supabase/migrations/20261203090000_box_door_access.sql`.

## RPC methods

| Method     | Params                                            | Device does                                                                 |
|------------|---------------------------------------------------|-----------------------------------------------------------------------------|
| `door`     | `{ "state": "open", "minutes": 15 }` / `{ "state": "lock" }` | Owner button. `open`: release the lock **and switch the lights on**, then after `minutes` (5, 15, 30 or 60) lock and switch the lights off, unless a booking code's slot is running. `lock`: lock now. |
| `lights`   | `{ "state": "on" }` / `{ "state": "off" }`        | Owner button. Switch the playing lights.                                    |
| `slotCode` | `{ "code": "123456", "from": 1764750000, "until": 1764753600 }` | Store this code for a booking. `from`/`until` are Unix seconds (UTC). |
| `slotCode` | `{ "code": "123456", "cancel": true }`            | Booking cancelled: delete the stored code.                                  |

Owner `door`/`lights` RPCs are live (5 s expiry): if the box is offline the
owner sees "The box controller is offline". `slotCode` RPCs are **persistent**:
ThingsBoard queues them until the box is online (up to the slot end), so a box
that was offline at payment time still gets the code. Codes arrive right after
payment, often hours or days before the slot.

## Keypad rules (firmware)

1. Keep a list of `{code, from, until}` (at least 50 entries). Drop entries once
   `now > until`. Keep the clock synced (NTP).
2. When someone types 6 digits then `#`:
   - a stored code with `from <= now < until` → **unlock the door and switch the
     lights on**. The door stays unlocked for the rest of the slot.
   - otherwise → stay locked (short error beep). Wrong code before the slot
     start does nothing, even if the code is right.
3. At `until` of the active code: **lock the door and switch the lights off**,
   unless another valid code's slot has already started (back-to-back bookings).
4. A `cancel` for the active code locks the door and switches the lights off.
5. After a reboot, re-sync the clock before honouring any code; stored codes
   should survive a reboot (flash), or the box can only open from the phone
   until the next new booking.

## What the player sees

My Bookings shows the 6-digit door code from payment until the slot ends:
"Door code 123456: type it and # on the keypad at the box during your slot".

## Setup checklist

- `court_devices.has_door = true` for the court (migration sets Akhil box court 1).
- The device token is in Vault under `court_devices.feed_secret_name`, and its
  ThingsBoard device ID is in the `TB_RPC_DEVICES` edge secret (already used by
  the lights).
- Vault `light_event_url` and `light_event_secret` exist (the worker reuses
  them to call `court-door`).
- Firmware implements the three methods above.
