# Realtime: who receives what

## Rows of the database: migrations 063 and 064

`063` corrects the SELECT rule of `retro_groups`: before it, each group change made
the change feed fail. `064` lets 8 rules of cards, groups, votes and action items
ask `my_retro_ids`, `my_participant_ids` or `my_team_retro_ids`, so that boards do
not get slower with every retro ever held. Checks: `POL-06`, `POL-07`.

They change access rules only, no data and no table. The application works with
and without them, so they can run before or after its deployment. `059`–`062`
are reserved for the action item review and are not needed here. To undo, run
`supabase/operations/rollback_064_board_access.sql`, then
`rollback_063_group_changes.sql`. On a database built from the 029 baseline, 064
stops with an error and changes nothing, because rules it alters do not exist
there.

## The live channel of a retro: migration 073

Each open retro uses one private channel, `retro:<id>` (`src/lib/realtime/retro-channel.ts`):

| What | How | Who decides |
|---|---|---|
| changed rows | Postgres Changes | the rules of each table, for every row and listener |
| typing, announced cards and votes, the card under discussion | Broadcast | `073`, when somebody joins |
| moods, polls and reactions (event `engagement`) | Broadcast | `073`, when somebody joins |
| who is online | Presence | `073`, when somebody joins |

`073` adds two rules to `realtime.messages`, one for listening and one for sending. They let in
whoever has a row in `retro_participants` for that retro and, since `074`, is in its team today.
Not enough: the address, being in the team, having been a participant. Visitors without a login never get in. Opening a running
retro creates the row before the page connects, so people who come later or through a link need nothing else. A finished or
archived retro takes nobody in any more; since `083` the members of its team are let in without a row.

**There is no way around it in the application.** If the private channel is refused, the page goes
on with the poll and says Reconnecting…. Do not add a public channel as a fallback: it would be
another room with the same name, open to everybody.

**What arrives is not trusted.** Whoever is in the retro can send any message to it, also in the
name of somebody else: Realtime does not say who sent it. So a message only changes what is shown for a
moment. Rows decide about cards, votes, the phase and the moderator, and the database decides who
may change them (`068`). An announced discussion card that no row confirms is looked up after 3.5 s.
Messages contain no card text and no author; keep it that way.

### The event `engagement`

`src/lib/engagement/sync.ts` checks these messages and `outbox.ts` sends them, several in one
(`{ messages: [...] }`). They are hints: something changed, read it. None carries a number, or says who:

| `kind` | Content | What a page does with it |
|---|---|---|
| `mood` | nothing: somebody checked in | in the lobby: reads the check-in |
| `answers` | nothing: somebody answered the poll | reads the polls |
| `polls` | nothing: a poll started or closed | reads the polls, at once |
| `card` | the id of the card whose reactions changed | reads the reactions of that card |
| `live` | what one person clicked within 0.3 s, at most three of ten reactions | lets them float over the screen once; nothing is stored |

**Totals come only from the database**: from `playful_state()` (`080`), and from the answer to one's own click.
Whatever a message claims beyond the table is ignored, so a made-up one changes no total, neither saved nor
shown. It can make a page read once more, and not as often as it likes: hints are collected for a moment and
answered with one request for everything that is wanted, 2 to 6 seconds apart depending on how many people
are there (at least 1 second when a poll starts or closes). A read names the cards it is about; the whole board
is never read because of a reaction. Reactions that float over the screen are the exception: they are nothing but the message.

**How much is sent.** The limit of the Supabase plan is for the whole project (100 messages a second on Free).
A broadcast counts once for sending and once for each page it reaches. So a page waits 0.3 seconds and longer
in a larger group, sends everything together, waits while others send, and leaves out hints that somebody
else has already given. All pages of a retro together aim at 20 counted messages a second. **That is a rule of
the page, not of the server**: a changed client can send more. So each page also limits what it shows (12 live
reactions at a time, 8 waiting) and drops the rest, and everybody can switch them off.

**Live reactions are off** unless the application is built with `NEXT_PUBLIC_LIVE_REACTIONS=on` (exactly `on`;
changing it needs a new build). Without it there is no button and no setting, arriving ones are ignored, and
the privacy pages and the "What's new" window do not mention them. The reason: writing and voting alone can
pass 100 a second when 15 or 20 people do it at once, so there is no room that can be promised to them. The other
parts keep their data in the database and do not depend on this setting.

### When access ends

Realtime asks the rules when a connection joins, and again when it brings a new login token. In
between it remembers the answer.

| After somebody was removed from the team | |
|---|---|
| Changed rows, and everything read from the database | end at once |
| The page of the application | leaves the retro within seconds: it notices that its own row is gone |
| A changed client that keeps its connection | goes on hearing and sending messages of the channel until its token is renewed or runs out: at most the lifetime of a token, one hour by default |
| Joining again | refused at once |

Signing out ends the channel of every open tab of that browser at once. A shorter hour would need a shorter
token lifetime (Authentication settings), which affects the whole project.

When a renewed token is refused, or the check fails for a moment, the server closes the channel and
the Supabase library does not join it again. The application opens it again after 5 s.

### Putting it into operation

The order matters, because nobody can join a private channel before `073`:

1. `supabase/checks/988_private_channels_preflight.sql`: go on only if the first row says `GO`.
2. `supabase/migrations/073_private_retro_channels.sql`. The application from before is not affected.
   The preflight then says `IN PLACE`, and `POL-13` of the readiness check passes.
3. Deploy the application.
4. When no tab uses the version from before any more: Dashboard > Realtime > Settings >
   turn **Allow public access** off. This disconnects everybody once; pages reconnect by themselves.
   Pages from before step 3 cannot reconnect, and follow the database with the poll until they are loaded again.

| | without 073 | with 073, public access on | with 073, public access off |
|---|---|---|---|
| Application before 073 | works | works | rows by the poll only; no typing indicator, nobody known to be online |
| Application with private channels | rows by the poll only; no typing indicator, nobody known to be online | works | works |

While both versions are open in the same retro, each sees only its own people as online, and no
typing or announcements of the other. Saved changes reach both. The moderator role cannot be taken
over by mistake: `claim_moderator` looks at the moderator's heartbeat in the database.

To go back, in this order: turn **Allow public access** on, deploy the version from before, and
only then, if at all, run `supabase/operations/rollback_073_private_channels.sql`.
