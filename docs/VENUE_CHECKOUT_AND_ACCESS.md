# Venue checkout and court access

The Venue Partner home opens on a slot grid for today in India time: one row per hour per court, booked or free, with Previous/Next day. Tapping a free hour records a paid walk-in; tapping a booked hour shows who booked it and lets the owner cancel. Below the grid: hours booked, money by play date, what SIXFOUR 24 still owes the venue, recent weekly payouts, and the keypad court controls.

## Enable checkout

1. Apply the three migrations dated 2 December 2026 together during the native app rollout. Previous app builds prompt the player to update when they attempt the retired free-booking RPC. Existing reservations retain their status. Legacy bookings with unknown payment history show **Unrecorded** and use assisted entry.
2. Deploy the Supabase Edge Functions `court-payments` and `court-controller` with the JWT settings in `supabase/config.toml`. The payment endpoint verifies the player session, Razorpay webhook signature, or worker credential on its respective path. The controller endpoint authenticates each court independently.
3. Set the Edge Function secrets `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and a random `COURT_PAYMENT_WORKER_SECRET`. These are SIXFOUR 24's own Razorpay account: there is ONE account for every venue, no Route and no linked accounts. Configure the Razorpay webhook for `payment.captured` and `order.paid` at the HTTPS URL of `court-payments`. Use automatic capture. Start with test credentials.
4. In Supabase Vault, set `court_payment_worker_url` to the same payments function URL and `court_payment_worker_secret` to the worker secret. The migration installs the payment reconciliation and code notification jobs. Configure the project's existing `notify-wave` push worker for delivery.
5. In **Admin → Venues → Online price, commission and devices**, enter the hourly price and the SIXFOUR 24 commission (0–50%). Settings apply to future purchases. Build and distribute the updated native app with the Razorpay module. The app-version runtime is now 1.1.0.
6. Exercise full payment, half payment, cancellation and a weekly payout with test credentials before going live. No provider secrets belong in the app or controller.

## Booking and accounting

- The slot is held for five minutes, or until play starts if sooner. Razorpay auto-capture, signed callbacks, webhooks, and background reconciliation finalize the reservation. A captured payment that misses the hold or can no longer acquire the court goes to a full refund.
- **Half or full (player picks).** Pay 100% in the app, or 50% in the app and the other 50% to the owner at the venue. Commission is on the full booking value either way, and is capped at 50% so a half payment always covers it.
- **Cancellation: 2 hours.** A player can cancel up to 2 hours before play and gets back everything they paid online. Inside 2 hours there is no cancel and no refund (the button is hidden; the database refuses it). Cancelling a linked match inside 2 hours keeps the paid court booked instead of failing. A venue (owner/superadmin) cancellation before the slot ends refunds the player in full. A refund stays pending until Razorpay reports it processed.
- **Weekly manual settlement (Playo Partner style).** All online money stays in the SIXFOUR 24 account. For each played, unrefunded booking the venue is owed `amount paid online − commission`. **Admin → Venue Settlements** shows each venue's owed total up to a cut-off day (default last Sunday), the bookings behind it, the half-payment balances the owner collected at the venue, and amounts not yet played. After paying by UPI/NEFT the admin taps **Mark paid** with the reference; `admin_record_payout` stamps those bookings with the payout so they are never counted twice. Recording does not move money. Amounts are integer paise. SIXFOUR 24 bears the Razorpay fee.
- Record an offline collection when received. Cash, UPI, card and other receipts do not enter the Razorpay flow. If an offline booking is cancelled, its cash receipt remains on record. The owner handles any return outside the app.
- Supabase operators can inspect `venue_ops.sales.sync_error` and outstanding refunds. The worker only confirms payments the app never verified and issues refunds; it checks for existing refunds before issuing one. Use the app cancellation flow for paid bookings.

## Commission a court

Use the dedicated [access controller sketch](../firmware/esp32_court_access/esp32_court_access.ino) with an ESP32 Dev Module, ArduinoJson 7 and Keypad 3. The existing ThingsBoard firmware continues to operate scoring effects. The access controller has independent door-release and playing-light outputs plus latch and lighting feedback inputs. Have the venue installer connect these to the installed access and lighting systems. Free exit and emergency lighting must remain available independently.

Issue a credential for the specific court under **Checkout and device setup**. Put the court-specific token, venue Wi-Fi credentials, HTTPS function URL and deployment trust anchor in the local firmware configuration. Provisioning a replacement invalidates the previous device token. The controller synchronizes time before accepting commands. Configure outputs for the installed hardware and test feedback with the relay loads isolated first.

The booker receives the code in My Bookings from 30 minutes before play. Push contains only a reminder. Enter six digits followed by **#** at the booked court. **\*** clears the keypad. During the slot, confirmed entry turns on playing lights. The door release is momentary and the playing lights shut off on the controller's local timer, including during Wi-Fi loss. The dashboard shows the last physical feedback and the last command result. An offline or uncommissioned court requires an on-site attendant. Owners can admit a walk-in or allow re-entry from the dashboard.

## Acceptance

Run `supabase/tests/venue_payments_and_access_test.sql` on a disposable migrated database. With Razorpay test credentials, confirm a full payment, a half payment, duplicate callback, abandoned checkout, refund, and a recorded weekly payout. Verify the player's receipt, the owner's owed total and the admin settlement against the same provider IDs.

Pilot one court with an attendant. Check early entry rejection, correct and incorrect keypads, a failed latch and retry, actual lighting feedback, code reuse, cancellation, manual intervention and adjacent bookings. Disconnect Wi-Fi after entry and measure lights-off at slot end. Reconnect and restart the controller to verify that old commands cannot reopen the door. Enable the next court after the pilot passes.

