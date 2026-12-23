# Notifications for new retrospectives

When somebody creates a retrospective in a team, the other members of the team are
told: inside the page while RetroNot is in front, by a system notification
otherwise, also when no tab is open. Web Push, without a paid service.

## Setting it up

Everything is off, and hidden, until all four variables are there and well formed.
A deployment without them works as before; with only some of them the server names
the missing ones in its log.

| Variable | |
|---|---|
| `VAPID_PUBLIC_KEY` | Identifies this environment to the push services. The browser gets it. |
| `VAPID_PRIVATE_KEY` | Secret. Signs every push. |
| `VAPID_SUBJECT` | Contact for the push services: an `https:` address or `mailto:`. |
| `PUSH_SENDER_SECRET` | Secret. Proves to the database that the server is asking. The database holds only its hash. |

None of them starts with `NEXT_PUBLIC_`, and none should.

Before the first launch, replace the placeholder in `src/lib/legal-contact.ts`: the privacy policy, the KVKK text and the
cookie policy show it as the contact address. It is on the site as soon as the code is deployed, with or without
notifications.

1. Run `supabase/checks/989_notifications_preflight.sql`. It only reads. Go on if the first row says `GO`.
2. Apply `supabase/migrations/072_retro_notifications.sql` as a whole. It adds tables, functions and
   one daily job, changes no existing one, and can be repeated. It turns on the extension `pg_cron` for the job, which comes
   with Supabase and runs inside the database. Run the preflight again: `IN PLACE`.
3. `npm run push:keys` prints the four variables and one `INSERT`. **Run it once for every environment**: with its own
   keys, a browser that subscribed on staging can never be reached from production, and the other way round.
4. Add the variables to the environment and deploy.
5. Run the `INSERT`. From now on notifications are sent.

The steps can stop after any of them without breaking the application.

The first row of the preflight: `GO` ready for `072`; `IN PLACE` it is there completely; `LOOK` only part of it is
there, so apply it again; `STOP` something it builds on is missing, or the time zone of the database is not UTC.

## Stopping it

- **At once, keeping what people chose:** `DELETE FROM public.push_sender;`. Creating retros is not affected. The
  `INSERT` starts it again.
- **Hide it as well:** remove `PUSH_SENDER_SECRET` and deploy.
- **Remove it:** hide it first, then run `supabase/operations/rollback_072_retro_notifications.sql`. The saved browsers
  and choices are lost; nothing else is touched. `pg_cron` stays on, because other jobs may use it.

**A key leaked.** Run `npm run push:keys` again, replace all four variables, deploy, run the new `INSERT`. Browsers
subscribe again with the new key on their next visit, without asking; until then they hear nothing.

## How it works

`createRetro()` answers first. After that (`after()`), `src/lib/push/retro-started.ts` asks the database for the
announcement and sends it. Whatever goes wrong there, the retro exists and its creator is in the lobby.

- **Who is told** is decided by `claim_retro_notification()` in the database, not by the caller: members of the team at
  that moment, without the creator, without those who switched it off for the account or the team, and only browsers
  whose login is still alive. Only the creator of a retro of the last five minutes can trigger it, together with the
  secret of the server.
- **Once.** A retro is recorded in `retro_notifications` before anything is sent, so it is never announced twice.
  A repeated create request carries the same id and leads to the retro that is there. At most ten announcements per
  person and hour; further retros are created without one.
- **Addresses.** Nobody can read `push_subscriptions`, not even their own rows. Only addresses of known push services
  are saved and contacted (`src/lib/push/endpoint.ts` and `is_push_endpoint()`, which have to agree), so the server
  cannot be pointed at anything else. The logs contain counts and status codes only.
- **Not encrypted** on the way to the push service: the address, the size, the time, the public key and contact of this
  server, and a hash that stands for the retro (`Topic`). Names and the link are inside the encrypted message.
- **Test notifications** go to the browser of the caller only, at most one per person in ten seconds.
- **Gone browsers** (404, 410) are removed. Not every service reports them, so a browser also removes itself when it
  is turned off, signed out or used by another account.
- **Who may remove a browser:** its account, or whoever has its two keys, which is the browser itself. That is how an
  account that signs in on a shared browser removes what the one before left there. The address alone is not enough, and
  the answer never tells whether something was removed.
- **Turning off** ends the subscription in the browser and on the server. One of them is enough to be silent. When both
  fail, the settings say that notifications are still on, and every page tries again.
- **Inactive browsers:** the page saves the subscription again on every load. A browser that did not do so for 90 days gets
  nothing more, and the daily job `delete-inactive-push-subscriptions` deletes it (03:17 UTC). It also runs while
  notifications are hidden or stopped. On the next visit there, the browser subscribes again without asking. To see the
  last runs: `SELECT status, start_time FROM cron.job_run_details WHERE command LIKE '%delete_inactive_push%' ORDER BY start_time DESC LIMIT 5;`
- **Not delivered within 15 minutes:** dropped by the push service.
- **The click** opens `/retro/<id>`, which checks access again, and leads through the login if necessary.

`public/sw.js` handles pushes and clicks only. It has no `fetch` handler and no cache; pages never pass through it.
While a page is in front it asks that page to show the message; if the page does not answer within a second, the system
shows it. Safari always gets the system notification, because it withdraws the permission otherwise.

## Good to know

- The choice belongs to a browser and an account. Signing in again brings it back; another account in the same browser
  starts without.
- **Signing out ends the logins of all devices** (as before), so all of them are silent until the next sign-in there.
- Edge, and Chrome for some people, do not open the question of the browser: there is only a bell next to the address,
  and after a few seconds the page gets no answer. That is not taken as a no. RetroNot points to the bell, and notifications
  start once they are allowed there.
- iPhone and iPad: only after adding RetroNot to the Home Screen (iOS 16.4 or later).
- The operating system can hide notifications the browser allows (Windows: Settings, System, Notifications). The page
  cannot see that; the test button in the settings is there to find out.
- A subscription that the browser replaces by itself is renewed on the next visit, not before.
- What is stored and for how long is described in `/privacy` (section 2.4, 5 and 7) and `/kvkk` (2.5, 5.3 and 6), and what the
  browser keeps in `/cookie-policy` (2.2 and 6). A change here that changes that has to change them too.
- Retros created directly through the database are not announced.
