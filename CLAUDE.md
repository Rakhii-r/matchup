# SIXFOUR 24 — Project Context for Claude Code

Cross-platform mobile app (iOS + Android) for organising casual **Box Cricket** and
**Badminton (Shuttle)** matches with nearby players. Android-first, Indian market.

> Source of truth is the phase-wise doc set: `MatchUp_Phase1_Requirements.docx` /
> `MatchUp_Phase1_Development.docx`, `MatchUp_Phase2_Requirements.docx` /
> `MatchUp_Phase2_Development.docx`, and `MatchUp_Phase3_Requirements.docx` /
> `MatchUp_Phase3_Development.docx`. Each Requirements doc states what/why (user stories,
> acceptance criteria, NFRs, Definition of Done); each Development doc states how (stack,
> data model, RLS, sprint plan). `MatchUp_Architecture_and_Structure.docx` and
> `MatchUp_Phase1_Build_Plan.docx` are superseded and kept only for history.

## Stack (do not substitute without asking)

- **App:** React Native + Expo (TypeScript, strict), Expo Router (file-based, typed routes)
- **Server state:** TanStack Query · **Client state:** Zustand
- **Forms/validation:** react-hook-form + Zod (validate every external input at the boundary)
- **Backend:** Supabase — Auth (phone OTP: **Twilio Verify** in dev and at launch, plus test phone numbers; MSG91 with DLT via Jio TrueConnect later — Supabase has no built-in MSG91 provider, so that swap needs a Send SMS auth hook. See `docs/SMS_OTP_SETUP.md`), Postgres + PostGIS, Realtime, Storage, Edge Functions
- **Session storage:** expo-secure-store (NEVER AsyncStorage in plaintext)
- **Push:** Firebase Cloud Messaging (via expo-notifications)
- **Analytics/crash:** PostHog + Sentry · **Builds:** EAS

## Branding

The app is **SIXFOUR 24**. Wordmark is lowercase `sixfour24`; never "SixFour24".
Was MatchUp, then briefly P24 — both names are dead. The Android bundle ID is
still `com.asrdigi.matchup` and must stay: it is tied to `google-services.json`
and the FCM credentials, so changing it is a re-registration, not a rename.

Brand green is chartreuse **#98BB01** (`#AEC902` highlight, `#5A7400` shadow).
It fails WCAG AA against white for body text, so it is a fill colour only —
text on it is near-black `#141600`, and the light palette darkens it to
`#5A7400` wherever it carries text. `success` stays emerald so a "completed"
badge is not indistinguishable from a primary button.

Logos live in `assets/images/`: `sixfour24-logo.png` (wordmark lockup, 1672x941)
and `sixfour24-icon.png` (monogram, square). Use `<AppLogo />` — never require
the file directly. `variant="icon"` for headers, where the wordmark is unreadable.

## Theming — read before touching colour

There are three colour sources and only one of them is live:

| Source | Files | Themeable? |
|---|---|---|
| `useMock()` from `mockTheme` | `(tabs)/index.tsx` | **Yes** |
| `M` from `mockTheme` (deprecated) | 7 screens | No — frozen dark |
| `colors` from `@shared/theme` (deprecated) | ~22 files | No — frozen dark |
| `useTheme().colors` | a few | Yes |

**Why a constant cannot be themed.** `StyleSheet.create` runs at module load, so
a colour read from a constant is captured once and can never change. That is why
the theme toggle did nothing before 13 Aug 2026 — and also why `setScheme` had
never been called by anything.

**To make a screen themeable**, turn its `StyleSheet.create({...})` into
`const makeStyles = (M: MockPalette) => StyleSheet.create({...})`, then inside
the component call `const M = useMock()` and
`const styles = useMemo(() => makeStyles(M), [M])`. `(tabs)/index.tsx` is the
worked example. Converting the remaining screens is the "consolidate the two
design systems" task.

The toggle lives in the Nearby header. The choice is persisted to
expo-secure-store and survives a restart; with no override the app defaults to
dark regardless of the OS setting.

## Emerald redesign kit (6 Oct 2026)

Thirteen screens were restyled to the emerald mockups: Home, Games, Teams,
Create team, Team details, Challenges, Booked & Scheduled Games, Select Area,
Game Details, the venue booking sheet, Toss, Live Scoring and Scorecard. No
repository, RPC or route changed.

- `src/shared/ui/decor.tsx` holds the shared pieces: `PageHeader` / `RoundBack`
  (round mint back button + bold title), `IconTile`, and the SVG illustrations
  (`StadiumBackdrop`, `HillsArt`, `MapPinArt`, `CalendarArt`). The artwork is
  drawn from the palette, not shipped as bitmaps, so it follows the theme.
- `app/teams/_layout.tsx` styles the header for every `/teams/*` route. A
  screen there only sets `title`.
- The tab bar FLOATS (`position: 'absolute'`). Nothing reserves space for it:
  every tab screen pads with `useTabContentPadding()`, which is derived from
  `TAB_BAR_HEIGHT` + `TAB_BAR_GAP` in `responsive.ts`.
- `Button` takes `icon` and `trailing` render props; both receive the label
  colour.
- The Teams tab badge is the real team count. It used to be a hard-coded `2`.

## Account deletion (27 Oct 2026)

Settings → Delete account (two confirmations) calls
`authRepository.deleteAccount`: it removes the avatar file first (storage
refuses deletes from SQL), then `delete_my_account`, then a LOCAL sign-out.
The RPC never deletes `auth.users`/`profiles` — that cascades into every
match the user created and every team they own, and `deliveries` RESTRICTs it
for anyone who ever batted or bowled. It erases instead: personal rows
deleted, profile reduced to "Deleted player", owned squads handed to the
longest-standing member, unstarted matches cancelled/left, and the login
(phone, identities, sessions) removed. The public policy and deletion pages
live in `../../netlify-site/`.

## Navigation

Five tabs: **Home · Matches · Teams · Activity · Profile**.

- `Home` (`(tabs)/index.tsx`) is the player dashboard — stats, my team, next
  match, pending actions, recent matches, quick actions. It answers "what is
  happening with ME?". A started match (`status = 'locked'`) the user
  organises or is confirmed in is pinned to the top as a LIVE card
  (`LiveMatchBanner`, `matchRepository.listLive`) that reopens the Match
  Center; it refetches on every Home focus because the tab never unmounts.
- `Matches` (`(tabs)/matches.tsx`) is the former Home screen, moved verbatim:
  sport filter, create, join with code, my matches, nearby list. It answers
  "what can I find or join?".
- `Available` and `Venues` keep their routes but are hidden from the bar with
  `href: null` and reached from Home quick actions. Five tabs is the practical
  limit on a phone; deleting the files would have deleted working screens.

**Create Match is a wizard, not a form.** `app/match/create/` is a nested stack
of real routes — **three steps**: game + match type (`index`) → `venue` →
`details` — so hardware back moves one step back and every step is
deep-linkable. It replaced the single-page `app/match/create.tsx`; Expo Router
treats `create.tsx` and `create/index.tsx` as conflicting routes, so the old
file had to go. Answers live in a zustand store
(`src/features/matches/presentation/useCreateMatchWizard.ts`), never in route
params, which are lost on back-navigation.

- Step 1 asks for the sport AND the match type on one screen. There are exactly
  two types: **Team Vs Team (Challenge)** and **Post a Match (Open for all)**.
  The solo option was removed on 17 Aug 2026.
- **Two creation engines, and the match type picks one** (18 Aug 2026). This
  is the one place the two flows genuinely diverge, and `matchType` MUST branch
  the submit — an earlier version funnelled both through
  `post_open_challenge`, which is exactly why "Post a Match" demanded a team
  and dumped the organiser on the opponent radar.

  | | Team Vs Team (Challenge) | Post a Match (Open for all) |
  |---|---|---|
  | Step 3 shows | Team A modal + informational Team B row | no team UI at all |
  | Submit | `usePostOpenChallenge` → `post_open_challenge` | `useCreateOpenMatch` → `create_open_match` |
  | Creates | a `team_challenges` row, candidates, offers | the `matches` row itself |
  | Lands on | the radar, `create/searching` | the match, `/match/[id]` |
  | Fills up by | one opposing squad accepting | individuals calling `join_open_match` |

  Everything else on Step 3 — venue, date, start/end time, players per side,
  game type, search distance — is identical on both branches and written once.
  `useCreateMatch` stays in the codebase but has no entry point from this
  wizard.
- Step 3 folds in what used to be the team route: on the challenge branch Team A
  is picked in a modal, and Team B is never picked at all — the radar search
  finds the opponent.
- **The radar is Step 3's destination for the challenge branch only**, and it is
  not a fourth step:
  `app/match/create/searching.tsx`, reached as
  `/match/create/searching?challengeId=<the posted challenge>`. It lives in the
  wizard stack so back leaves the flow rather than the app. Every dot on it is
  a real `get_challenge_candidates` row positioned by that team's `rank` and
  `distance_m` against the challenge's own `search_radius_m` — the only
  clock-driven thing on the screen is the three-line stage checklist, which is
  cosmetic and says so. Widening the search withdraws the challenge first,
  because `post_open_challenge` refuses a second live one per team.

**Squad vs squad only, and format is a hard filter (3 Sep 2026).** Two rules
that are really one rule, in `20260904092956_squad_only_matchmaking.sql`.

*No individual enters team matchmaking.* The Find Players board — a solo player
browsing squads and asking to join one — is gone: `app/teams/find-players.tsx`,
`app/match/create/player-searching.tsx` and `app/teams/[id]/requests.tsx` are
deleted, `list_teams_needing_players`, `request_to_join_team`,
`list_team_join_requests` and `respond_to_join_request` are dropped, and
`recruitRepository` is down to one method. `public.team_join_requests` is kept
but inert — no RPC, no grants — so historical rows survive; drop it separately
when the data is no longer wanted. A squad grows by invite code.

*A team plays one format, and only that format.* `teams.target_size` was
"recruiting to N players" and is now the team's DECLARED FORMAT in players per
side — a 6 means "we are a 6 v 6 side". A fixture's format is `total_slots / 2`
(`public.challenge_format`), a team's is `target_size`, and
`public.team_format_matches` is the single comparison every path uses. A NULL
format is NOT a wildcard: the team is out of matchmaking in both directions,
which is why the discovery screens distinguish "no team", "no format" and "no
opponents at this format" instead of showing one empty list.

Enforced in seven places so no path can skip it: `rank_challenge_candidates`
(the radar ranks same-format teams only), `list_open_challenges_nearby` (which
gained a required `in_team_size` and returns nothing for a null),
`apply_to_open_challenge`, `accept_open_challenge` (both sides re-checked at
acceptance), and the three triggers — insert and accept on `team_challenges`,
insert/update on `challenge_candidates` — which is what covers `create_challenge`
and `respond_to_challenge` without editing either. Tokens are
`FORMAT_MISMATCH` and `OPPONENT_FORMAT_MISMATCH`, ordered before each other in
`challengeRepository`'s table for the same substring reason as the squad tokens.

The per-fixture override still exists and is honest: Step 3 defaults the size
chips to the team's format, and choosing a different one calls
`set_team_target_size` FIRST and posts second. Posting first simply fails — the
insert trigger compares the fixture's format with the poster's — because a team
judged by one format while posting another is the asymmetry the whole change
exists to remove. `rank_challenge_candidates` also regained the two self-match
exclusions that `20260820120000` dropped when it rewrote the function.

`app/teams/offers.tsx` is both sides of an open challenge. With no params it is
the **incoming** list (accept / decline). With `?challengeId=` it is the
**poster's** view of who the fixture reached, fed by `get_challenge_candidates`
— and it has no Accept, because `accept_open_challenge` requires the *accepting*
team's owner, so a poster-side accept could only ever fail.

**`challenge_candidates` RLS is not a scoping filter.** Its select policy matches
rows for a team you are in AND every row of a challenge your team posted. A
query for incoming offers must therefore also filter `team_id` to the caller's
own teams (`challengeRepository.listMyOffers`); relying on the policy alone
showed posters their own outgoing candidates as if they were incoming offers.
- `app/teams/post-open.tsx` and `app/teams/challenge.tsx` are orphaned screens:
  the files remain, nothing navigates to them. Every Create Match entry point —
  Home's CTA, the Matches screen buttons, "Find an opponent" on both Teams
  screens — goes to `/match/create`.

The dashboard reads five SECURITY DEFINER RPCs — `get_player_stats`,
`get_my_next_match`, `get_my_recent_matches`, `get_my_pending_actions`,
`list_my_notifications` — and reuses `useMyTeams`. Nothing on Home
reimplements a feature; every button pushes to an existing route.

`get_player_batting_history` is a sixth, added 17 Aug 2026 for the Profile
statistics screen: one row per completed match the caller was confirmed for,
with the batting card derived from `deliveries`. It is the only source of
per-match figures on Profile. `overs`, `opponent_name` and `strike_rate` are
genuinely nullable on it — a fixture from before in-app scoring has no over
count, an open match has no named opponent team, and a strike rate divides by
balls faced — so the screen labels those states rather than filling them in.
`get_player_stats`, `get_my_next_match`, `get_my_recent_matches` and this one
were created directly against the project; they are written down in
`20261002141000_capture_dashboard_rpcs.sql` so a rebuilt database has them.

`list_my_notifications` exists because `notification_jobs` has RLS on with zero
policies: it is a delivery queue whose attempts/last_error columns are
operational. The RPC exposes only the four columns that belong on screen.

## Architecture rules

- Clean Architecture per feature: `presentation → domain → data`. Dependencies point inward.
  UI never imports the Supabase client directly — it goes through a repository.
- The client is untrusted. All access control is enforced by Postgres **RLS** and Edge Functions.
- No `TODO`/placeholder code, no empty catch blocks. Handle every error path.
- Explicit typing; no `any` without a justified comment. Treat all external input as nullable.
- Always paginate lists. Clean up subscriptions/timers on unmount.

## Auth bootstrap and network resilience (2 Oct 2026)

Rules that exist because their absence was a shipped bug. Do not undo them.

- **A failed read is not an answer.** `AuthStatus` has a fifth value,
  `offline`: "we could not find out". Only a profile query that SUCCEEDS with
  no row may set `needs_profile`, and only a session read that succeeds with no
  session may set `signed_out`. `loadProfile` returning `false` must leave the
  store alone. Before this, any network blip sent existing users to
  create-profile, and an offline cold start sent them to login.
- **`bootstrapAuth()` owns the first session read**; `INITIAL_SESSION` is
  ignored. `TOKEN_REFRESHED` only swaps the session when a profile is already
  loaded — it must not refetch the profile every hour.
- **Never call Supabase inside `onAuthStateChange` synchronously.** auth-js
  holds its lock during the callback. Signed-in handling is deferred with
  `setTimeout(…, 0)`; sign-out is applied in the same tick because it makes no
  requests and the route guard must see it immediately.
- **Sign-out clears the query cache** (`queryClient.clear()` in
  `applySession`). Most query keys carry no user id.
- **Every Supabase request has a timeout** (`fetchWithTimeout` in
  `supabaseClient.ts`: 15s, 30s for storage). React Native's fetch has none.
- **`secureStorage` writes are two-slot + pointer.** Write the idle slot, then
  flip `<key>__ptr`. Never delete-then-write: Android kills the app while
  backgrounding, which is when the token refreshes.
- **`toAppError` checks 429 and 5xx before the "otp" substring rule.**
- **Queries retry twice with jitter and never on `conflict`/`rate_limited`.**
  `focusManager` is wired to `AppState`, so `refetchOnWindowFocus` is how the
  app catches up on Realtime events missed in the background.
- **`onlineManager` is fed by `expo-network`, imported lazily** so an OTA
  update cannot crash a binary built before the dependency existed. Queries
  and mutations run with `networkMode: 'always'`: offline they FAIL and show
  their error state rather than pausing, and a mutation never fires late. The
  gain is `refetchOnReconnect`, plus the offline screen dismissing itself.
- **In-app popups come from `notification_jobs`, not from table listeners.**
  `MatchJoinAlerts` holds two Realtime listeners, both filtered by user id:
  the user's own notification rows, and `team_challenges` they created (a
  direct challenge being accepted enqueues nothing for the challenger). A new
  event that needs a popup should `enqueue_notification` in the database and
  put what the popup needs in `data` — `join_requested` carries `playerRowId`
  for exactly that reason. Do not add a listener on `match_players` or
  `challenge_candidates`: they cannot be filtered per user, so Realtime runs
  every subscriber's RLS check against every change, and the event shows two
  popups because the queue already announces it.
- Watchers poll the live score every 8s (`WATCHER_POLL_MS`), not 4s.
- **Every page refreshes itself (27 Oct 2026).** `RefreshOnNavigate` in
  `app/_layout.tsx` refetches the on-screen queries older than `staleTime` on
  every route change, because tabs and stack screens stay mounted and would
  otherwise show whatever they loaded first. `<Screen scroll>` has
  pull-to-refresh built in via `useRefreshAll`; a screen with its own
  ScrollView/FlatList adds a `RefreshControl` with the same hook.
- **Location permission is not location.** With the phone's Location switch
  off, `getCurrentPositionAsync` throws and every location button looked dead.
  `getCurrentCoords` now shows Android's "Turn on location?" dialog first, and
  tells the user when it still cannot get a fix.
- **Local release builds must regenerate `app.manifest`.** expo-updates'
  `create<Variant>UpdatesResources` declares only string inputs, so Gradle
  never re-ran it and any image added later rendered blank (the toss coins).
  `android/app/build.gradle` forces it to run every build.
- `logger.error` reaches Sentry through the sink registered in `initSentry`.

Lists are capped, not paginated. The plan is `docs/PAGINATION_PLAN.md`.

## Folder map

```
app/          Expo Router routes only (screens)
src/features/ feature modules (auth, profile, matches, teams, players, attendance,
              availability, venues, safety, notifications)  each = data/domain/presentation
src/core/     infra: api, auth, config, storage, realtime, location, notifications,
              network, errors, logging, di, observability
src/shared/   ui, hooks, theme, utils, types
supabase/     migrations (schema + RLS + PostGIS + RPC), functions, seed.sql
```

## Phase 1 scope (what we are building now)

OTP login · create profile · create/join match · fill missing players (count-based) ·
approve & confirm · play & mark attended · "I'm available today" · static venue directory
("call to confirm") · attendance flag · report & block.

Note "fill missing players" means filling an OPEN match's sheet with individual
players. It never meant filling a team fixture: since 3 Sep 2026 no individual
can queue for, search for or join a Team vs Team lobby at all.

**Open matches (18 Aug 2026).** `matches.match_type` is `'team_vs_team'` or
`'open'`; every row that predates the column is `'team_vs_team'`, which is what
makes the split safe. An open match has `team_a_id`, `team_b_id` and
`challenge_id` all null by construction.

- `create_open_match` writes the match AND seats its creator as a real
  `match_players` row (`role = 'creator'`, status `confirmed`) in one
  transaction, so the roster is never briefly empty and `filled_slots` is 1
  immediately. `join_open_match` seats anyone else straight to `confirmed` —
  there is no approve/confirm queue, because the match is advertised as open.
- **`filled_slots` counts the creator exactly once.** It used to be
  `1 + confirmed`, because `finalise_challenge` deliberately writes no row for
  the creator. Now `match_occupied_slots` adds the implicit +1 only when the
  creator has no confirmed row of their own, so both flows produce the same
  number they always did. `missing_count` is derived for open matches and left
  untouched for team fixtures, where `finalise_challenge` writes 0.
- `join_match` delegates to `join_open_match` when `match_type = 'open'`, so
  "Join with code" and the nearby card both seat you rather than queue you.
  Its team branch is byte-for-byte what it was.
- **Conflicts are interval overlaps, never "you already have a match."**
  `player_schedule_conflict` is the per-player twin of
  `team_schedule_conflict` and follows the same rule: a commitment is a match
  you created or are confirmed on, in status `open`/`locked`, and only an
  actual overlap refuses. 19 Aug 3–5pm and 20 Aug 3–5pm both stand; 19 Aug
  3–5pm and 19 Aug 4–6pm do not. Rows with no `end_time` are assumed to run
  3 hours. Both RPCs raise
  `PLAYER_SCHEDULE_CONFLICT|<startIso>|<endIso>|<name>` so the message can name
  the fixture that actually clashes; `@shared/utils/scheduleConflict` parses
  that for both repositories.
- **Empty radius falls back to all (5 Nov 2026).** On the Matches tab, when
  location is known, a distance chip is set and nothing is inside it, the
  screen re-queries `nearby_matches` with radius 0 (no distance filter,
  nearest first) and labels the list "showing all". Players outside a covered
  city, and Play Store reviewers abroad, never land on an empty screen.
- `nearby_matches` now honours `matches.search_radius_m`. Before this the
  Search Distance chips were stored and never read. `finalise_challenge` does
  not copy the radius onto the match it creates, so it is null on every team
  fixture and the clause is a no-op for them.
- **The toss gives an open match two shell teams** (`<match name> · Side A` /
  `· Side B`, both owned by the organiser) so scoring has sides to point at.
  They carry `teams.is_match_side = true` (23 Oct 2026) and are excluded from
  `get_my_teams_overview` and `teamRepository.listMine` -- before that every
  tossed open match added two "duplicate" cards to the organiser's My Teams.
  Never list a team in squad UI without filtering this flag; the toss panel
  shortens their names to "Side A" / "Side B".
- `list_match_players` returns `role` and orders the host first. Its
  visibility rule is unchanged, and it is what makes the Players list work for
  a joined player as well as the creator: an open-match joiner is `confirmed`,
  i.e. seated, so they see the whole roster. A stranger sees nothing.

**Teams (added 5 Aug 2026, outside the original phase docs).** Persistent squads:
`teams` + `team_members`, joined by invite code through the `join_team` RPC.
`team_challenges` lets one team's owner challenge another by invite code;
accepting creates a real match and confirms both squads onto it. Note "team" is
overloaded in this codebase — it also means the confirmed roster of a single
match (`matches.status = 'locked'`) and, in Phase 2 FR-204, one of the two sides
within a match. Those are unrelated to `teams`.

See `ROADMAP.md` for how the current product goals map onto the phase docs, and
which ones are blocked by dependencies rather than effort.

## Built since the phase docs (Aug 2026)

- **Open challenges / matchmaking (goal 4, FR-201).** Post a fixture with no
  named opponent; the server ranks nearby same-sport teams by distance from the
  venue, offers it to the closest five, first accept wins. Team position is the
  centroid of members' `home_location`, derived not stored.
- **Consent.** Accepting a fixture confirms only the two captains. Every other
  player is `invited` and pushed a "can you make it" prompt. `filled_slots`
  counts only `confirmed`, so the sheet reflects real availability.
- **Toss (FR-204).** Server-side coin; two RPCs so only the winner picks bat
  or bowl.
- **Scoring — single scorer, deliberately NOT FR-301.** Ball-by-ball with undo.
  FR-301 wants two independent scorers and reconciliation; this trusts one.
  `deliveries` is shaped so a `scorer_slot` column can add the second later.

### Scoring rules that are easy to get wrong

- Legal ball = `extra_type IS NULL OR IN ('bye','leg_bye')`. Wides and no-balls
  are re-bowled and never advance the over.
- A ball's total is `runs_off_bat + extra_runs`, so a run belongs in exactly one.
  A plain wide is bat 0, extra 1; a wide run away for four is bat 0, extra 5. A
  no-ball hit for six is bat 6, extra 1. `record_delivery` normalises to this
  whatever the client sends: the keypad puts the runs in both, which used to count
  them twice (fix: `20261031090000_fix_extras_double_counting.sql`).
- Balls faced excludes wides only — a no-ball is a ball the batter faced.
- Bowler economy excludes byes and leg byes, includes wides and no-balls. A
  run-out is not the bowler's wicket.
- Over and ball numbers are derived server-side from the delivery count, never
  sent by the client. Totals are recomputed from the ball log on every write so
  undo is exact rather than a reversal that can drift.
- **Ending the match is TWO calls.** `end_innings` only sets that innings row to
  `completed`; it never touches `matches`. `finish_match` is what compares the
  two innings, writes `matches.status = 'completed'` AND `winner_team_id`
  (13 Nov 2026 — before that it was never set, so a series tally counted
  every round as a draw), and phrases `result_text` ("Side A won by 12 runs"
  / "… won by N wickets" / "Game tied"). An open match's toss-time sides are
  named via `match_side_label` ("Side A"), never the full shell-team name;
  the client trims the same way with `sideName()`. A second innings
  ended without `finish_match` leaves the fixture in progress with no winner and
  every read model that keys off status empty — that was the shipped bug. Both
  calls sit behind one `ending` flag in `app/match/[id]/score.tsx`; when the
  second fails the innings is closed and the match is not, so an "Innings closed
  — no result yet" card retries `finish_match` alone instead of hiding the
  half-ended state.
- `matches.result_text` is rendered verbatim by `app/match/[id]/result.tsx`
  (Match Complete, frame 17). Never recompute the margin client-side — the
  wickets-remaining figure depends on the confirmed squad size and belongs in
  `finish_match` alone. `get_live_state` returns the LATEST innings only, so the
  first innings' total is read as `target - 1` (start_innings writes innings 2's
  target as the closed first innings' runs + 1) and its wickets are the one
  figure no read model exposes.

## Tester fixes (13 Nov 2026)

- **Toss notices go out once.** `perform_toss`/`redo_toss` skip the caller
  (`owner_id <> v_uid`) and `redo_toss` deletes the still-queued `toss_ready`
  jobs for that match. `set_toss_decision` clears them too and sends one
  `toss_done` ("Side A chose to bat first") to everyone confirmed but the caller.
- **Expiry runs every minute** (`expire-stale-matches` cron `* * * * *`), so a
  slot that ended reads expired within a minute rather than up to 15.
- **A slot is past once it STARTS**, on both sides: `book_venue_slot` raises
  `CANNOT_BOOK_PAST` when `in_start_time <= now()` and `getSlotStatus` marks it
  `past` the same way. At 11:12 the 11:00 slot is no longer bookable.
- **Games tab placement** (`app/teams/matches.tsx`, `getMatchCategory`): Live
  means the clock is inside the booked slot. An open-for-all game is placed by
  its clock even in status `open`; only a team fixture awaiting an opponent is
  "searching". The newest round of a series stays Live after completing while
  its slot runs; earlier rounds read completed. Cancel shows only for an
  `open`/`locked` game that is not over; a cancelled card has no Open button.
- **Home Featured Venues show only real data**: rating, price, address and
  distance render when the column has a value, and nothing is invented. With a
  home location the rail is venues within 50 km, nearest first.
- **Direct challenge** (`app/teams/challenge.tsx`) allows only the team's
  declared format and refuses its own invite code before calling the server.
- The Teams-tab pill shows the format (`6v6`), not `members/target_size`.

## Tester fixes (23 Nov 2026)

- **No ground, no start.** The lobby's Start match is disabled until
  `matches.venue_id` is set, with a line saying why. Client-side only.
- **Cancelling a game frees its court.** Trigger `matches_free_bookings_on_cancel`
  (`20261123090000`) cancels the match's confirmed, not-yet-ended
  `venue_bookings` when status becomes `cancelled`. A booking made from the
  Venues tab has `match_id` null and is cancelled from My Bookings.
- **Ground booking follows the game.** `app/match/[id]/venue.tsx` passes the
  match's start and length to `CourtSlotPickerSheet` (`initialStartTime`,
  `initialDurationMinutes`): it opens on that duration with the match's slot
  pre-selected when free. Before, it defaulted to 1 hr and any slot, and
  booking moved the game to whatever was picked.
- **Invite link.** The WhatsApp share carries
  `https://sixfour24.netlify.app/join.html?code=XXXXXX`. On Android the page
  fires `intent://match/join?code=…` (scheme `sixfour24`): the app opens on Join
  with the code filled in, or the Play Store if it is not installed.
  `app/match/join.tsx` reads `?code=`; joining still needs the tap.
- Game Details "Change" play area uses `router.dismissTo('/match/create/area')`:
  Resume from Home opens details with Home behind it, so `back()` left the wizard.
- **Courts book on a 30-minute grid** (`20261204090000_half_hour_slots.sql`,
  replacing the whole-hour rule of `20261123120000`). Every venue has
  `slot_duration_minutes = 30` (`update_venue_details` always stores 30);
  `reserve_court_sale` refuses a start not on :00/:30 IST
  (`UNALIGNED_SLOT_START`) and a length under 1 hour or not a 30-minute step.
  Price = hourly price x hours (1.5 hrs = 1.5x). App choices are 1, 1.5, 2,
  2.5, 3 hrs (`CourtSlotPickerSheet`); owner walk-ins the same (`OwnerSlotGrid`
  has 30-min rows). Opening/closing stay on the hour. Check times in
  Asia/Kolkata, never UTC: IST is +5:30.

## Venue Partner — owner login (23 Nov 2026)

Venue owners use the same app but log in with **email + password**, not phone
OTP (1 Dec 2026, Playo-Partner style). Plan and status:
`docs/VENUE_PARTNER_PLAN.md` (phase 1 built: assign, edit; prices,
bookings calendar and walk-in blocking still to come).

- **Only the superadmin makes owners** (1 Dec 2026). Admin → Venues → add the
  venue → "Create owner login": name, email, password. Edge Function
  `admin-create-owner` (verify_jwt on, checks `is_superadmin`) creates the
  auth user with `app_metadata.venue_owner = true`, then service-role-only
  `admin_attach_venue_owner` writes the profile and the `venue_staff` owner
  row (`20261201100000_venue_owner_email_logins.sql`). Same email again = same
  login linked to another venue, password reset; a player's email is refused
  (`EMAIL_IN_USE`). The admin shares email + password with the owner.
- **Owner accounts see only owner screens.** Login screen → "Venue owner? Log
  in with email" (`app/(auth)/owner-login.tsx`). `isVenueOwnerAccount`
  (`src/core/auth/ownerAccount.ts`) reads `app_metadata.venue_owner`; the route
  guard and `app/index.tsx` keep such accounts on `/partner` and `/lights`.
  Partner home shows them Court Lights, Change password and Log out.
- No owner self-registration (`register_venue` dropped, `20261201090000`) and
  no phone assignment (`admin_assign_venue_owner` dropped, `20261201100000`).
  Do not bring either back.

- **Roles live in `venue_staff.role`** ('owner' | 'staff'). An owner is also
  counter staff, so they see Court Lights too. Check with `is_venue_owner` /
  `is_venue_member`, never a new table.
- **A `pending` venue** is invisible to players until an admin approves it in
  Admin → Venues. The `venues_select` policy enforces this
  (approved, or admin, or that venue's owner/staff); before 23 Nov every
  venue row was readable by everyone.
- Every owner write is a SECURITY DEFINER RPC that re-runs
  `validate_venue_input`. Cover photos only from
  `venue-images/partner/<venue_id>/`.

## Court payments and payouts (live 3 Dec 2026)

Razorpay checkout for court bookings. Full design and go-live steps:
`docs/VENUE_CHECKOUT_AND_ACCESS.md`. Migrations `20261202090000`–`20261202120000`,
functions `court-payments` and `court-controller`.

- **One Razorpay account (SIXFOUR 24's)** for every venue. No Route, no linked
  accounts. The superadmin pays each venue by hand weekly: Admin → Venue
  Settlements (`admin_settlements`, `admin_record_payout`). Do not add Route
  transfers back.
- **Players pay in full in the app** (since 4 Dec 2026 the 50% choice is gone
  from `BookingModal`; the server still accepts `half` from v17/v18 APKs).
  `venue_ops.sales.total` is the booking value,
  `amount` is what was paid online; `total - amount` is paid to the owner at
  the venue. Commission is % of `total`, capped at 50% (`venue_ops.terms`).
  **18% GST on the commission** (`venue_ops.sales.gst`, generated column,
  `20261204120000_gst_on_commission.sql`) comes off the venue's share too:
  venue owed = `amount - commission - gst` for played, unrefunded bookings.
  Player price is unchanged. ₹700 at 6%: commission ₹42, GST ₹7.56, venue ₹650.44.
  Check money changes with `supabase/tests/venue_money_700_test.sql` (rolls back).
- **Player cancel closes 2 hours before play** (`venue_ops.on_cancel`, only for
  paid app bookings; `PLAYER_CANCEL_CUTOFF_MS` in the app). Inside 2 hours: no
  cancel, no refund. Owner/superadmin cancel always refunds in full.
- **This retires free booking**: `book_venue_slot` raises "Update the app", so
  v16 and older APKs cannot book once the migration is applied, and a venue
  takes online bookings only after the superadmin sets its price + commission.
- Owner home = `OwnerSlotGrid` (hour rows per court, tap free = walk-in, tap
  booked = details/cancel) + `OwnerDashboard`. Right under the grid, "Door and
  lights" per court: Open door / Lights on / Lights off (`owner_court_command`),
  always listed; a court without a controller says so. Lights come on as the
  door opens (firmware latch sensor); the door re-latches itself, so there is
  no lock command. This is the keypad controller, NOT the ThingsBoard blink.
- Every password `TextField` (`secureTextEntry`) has a show/hide eye.

## Box door codes through ThingsBoard (3 Dec 2026)

Device contract: `docs/BOX_DOOR_CONTROLLER.md`. Migration
`20261203090000_box_door_access.sql`, function `court-door`.

- A court with `court_devices.has_door` (Akhil box court 1) gets a 6-digit door
  code (`venue_ops.door_codes`) **the moment payment is captured**, shown in My
  Bookings until the slot ends. `court-door` delivers it to the box as a
  persistent ThingsBoard RPC `slotCode {code, from, until}`; a cancel sends
  `{code, cancel:true}`. Cron `court-door-codes` retries every minute.
- The device does the slot logic: code + # works only between from and until,
  opens the door + lights, and locks + lights off at until.
- Owner home (4 Dec 2026) is KPI cards (`OwnerDashboard` + `OwnerKpi`):
  Bookings, Collected, Online, Walk-in for Today/Week/Month, then cards that
  open `app/partner/[venueId]/{bookings,slots,door,money}.tsx`. Door open
  takes 5/15/30/60 min (`door {state:'open', minutes}`); the box re-locks.
  The box reports no state yet, so the door screen shows what this phone last sent.
- Owner: a door court shows Open door / Lock now / Lights on / Lights off
  (`owner_door_courts`, then `court-door` with the user JWT; the function reads
  the token via `owner_door_device`, service role only). Tokens never leave
  the server.
- This is separate from the keypad controller (`court-controller`) above.

## Court lights — the owner's "Phase 2" (18 Nov 2026)

A 4, 6 or wicket blinks the lights at the box through ThingsBoard, as a paid
add-on. Not the `MatchUp_Phase2_*.docx` scope. Full design, hardware hand-off
and test results: `docs/PHASE2_LIGHTS_DESIGN.md`.

- **The rule lives in one place**, `enqueue_light_event`, called from
  `record_delivery` inside its own exception block: a lights failure can never
  stop a ball being saved. Fires only if the scorer holds a confirmed booking
  NOW, has not switched lights off, and the court has an enabled device
  (`court_devices`). **No payment step since 23 Nov 2026**
  (`20261123100000_court_lights_no_payment.sql`): `light_entitlements` and the
  counter's Mark paid still exist but gate nothing, and `get_match_lights`
  always reports `paid = true`. Booker only: a friend scoring logs
  `scorer_not_booker`. Wides never fire (no `runs_off_bat`).
- **Late is never.** Events expire 10 s after the ball and never past the slot
  end; `claim_light_event` re-checks before the Edge Function sends. No replay.
- `light_events` logs every fire and every skip (except plain matches with no
  booking at the venue), so "I paid and nothing blinked" is answerable.
- Device tokens live in **Vault only** (`tb_device_<venue>_<court>`), written by
  `set_court_device_token` (superadmin). Never add a column or RPC that returns one.
- `light-event` has `verify_jwt = false`; its guard is
  `verify_light_event_caller` against vault `light_event_secret`, the same
  one-copy pattern as notify-wave.
- App: Settings → **Court Lights** (`app/lights/`), shown to superadmins and
  `venue_staff`.
- **Player side** (`20261118100000_court_lights_player_controls.sql`). A venue
  "has lights" automatically once any court has a `court_devices` row
  (`list_light_courts`): a "Court lights" badge on the Venues tab card and a
  "Lights" tag on each lit court in `CourtPicker`. The booker opts out in
  `BookingModal` (switch, default on) or toggles from the scoreboard:
  `venue_bookings.lights_wanted` via `set_booking_lights` (booker only, during
  the booking). Off → skip reason `booker_turned_off`, and `claim_light_event`
  re-checks it so an already queued blink is dropped. `LightsChip` shows
  everyone on the match the status from `get_match_lights` (the court of the
  scorer's — before scoring, the organiser's — live booking), with Turn on/off
  for the booker only. Display only.

## NOT built yet

Reliability score · match chat · live venue availability · feed algorithm ·
Redis · friends graph (see `docs/FRIENDS_PLAN.md`) · MOTM picker · match history
screen · notifications inbox · home dashboard widgets.

Player career stats are built as of 17 Aug 2026: `(tabs)/profile.tsx` is the
player statistics screen (career totals, Overview / Batting / Recent tabs, a
runs-over-time trend) with the account settings and admin rows below it. It has
no player level, rank or XP because no such column exists, no Fielding tab
because no catch or run-out is recorded per player, and no "View All" on Recent
Performances because there is still no match-history route to link to.

## Working agreement

When you change or add functionality, update the relevant `.md` in the same
change — this file for architecture and rules, `ROADMAP.md` for status, and a
dedicated doc under `docs/` for anything with a real design behind it.

## Commands

- `npm start` / `npm run android` / `npm run ios`
- `npm run typecheck` · `npm run lint`
- DB types: `npm run db:types` (requires Supabase CLI + local stack)

### If lint drowns in "Resolve error"

`import/no-unresolved` is an error here, and the `typescript` entry in
`import/resolver` is served by `eslint-import-resolver-typescript`, which since
v3.7 wraps `unrs-resolver` -- a NATIVE binding published as one optional
dependency per platform. npm installs only the one matching the machine doing
the install (npm/cli#4828), so a `node_modules` installed on Windows and linted
from Linux/WSL/CI throws "Cannot find native binding" and eslint-plugin-import
prints a full stack trace ON EVERY FILE. It looks like a crash; nothing is
wrong with the code being linted.

`.eslintrc.cjs` guards this: it loads the resolver once, and if it cannot, it
drops that resolver and turns `import/no-unresolved` off for the run with one
explanatory line on stderr, so the other rules still report. To fix it properly,
install the binding for the platform you are linting on -- the version must
match `unrs-resolver` exactly:

```
npm i --no-save @unrs/resolver-binding-linux-x64-gnu@$(node -p "require('unrs-resolver/package.json').version")
```
