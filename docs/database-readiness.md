# Database readiness

How the RetroNot database schema is built, how to check that an existing
database matches what the application expects, and how to change it safely.

This document describes the repository as of migration 083. It contains no
project identifiers or credentials; take those from the Supabase dashboard.

## 1. Migration structure

All schema changes live in `supabase/migrations/`, numbered `001` to `083`, without `082` (`063` and `064`: see `realtime-access.md`).

| Range | Content |
|---|---|
| `001`–`028` | The original, incremental history: schema, RLS fixes, realtime setup. |
| `029_baseline.sql` | A squash of `001`–`028` into one file, for fresh databases. |
| `030`–`083` | Incremental changes applied on top of either of the above. |

`supabase/checks/` holds ad-hoc SQL snippets, the readiness check
`995_verify_production_readiness.sql` and the data checks
`994_action_item_review_preflight.sql` (section 10) and
`993_phase_rules_preflight.sql` (section 12). `supabase/operations/`
holds two scripts that pause and resume action item reviews (section 10) and
the scripts that undo single migrations.
Nothing in these two folders is a migration. `supabase/tests/` holds tests that need a real PostgreSQL
(section 11).

Migrations the current application code depends on most directly:

| Migration | Provides | Used by |
|---|---|---|
| `049` | `action_items.carried_over_from` | carrying action items over (`actions/retro.ts`) |
| `050`, `051` | `retro_cards.author_revealed`, reveal and edit guards | card reveal, write phase |
| `055` | `check_retro_access`, `join_team_via_retro`, `join_team_via_invite(p_token)` | retro layout, invite page |
| `056` | policy "Team members can view cards" | team members who are not participants |
| `057` | `review` in the `retros.phase` check; moderator-only action item INSERT and DELETE policies | review phase, action items |
| `058` | `retro_presence`, `touch_participant`, `mark_participant_away`, the current `claim_moderator`, `transfer_moderator`, trigger `guard_moderator_id` | moderator heartbeat and hand-over (`lib/heartbeat.ts`, `/api/retro/[id]/away`) |
| `059` | `action_items.resolution`, `resolved_at`, `reviewable_action_items`, `action_review_is_required`, `resolve_previous_action_item`; `action_items.card_id` becomes `ON DELETE SET NULL` | action item review (`actions/retro.ts`), team page, health page |
| `060` | back-fill of `resolution` from earlier reviews; repeatable | team page, health page |
| `061` | unique index `action_items_one_successor` | at most one carried copy per action |
| `062` | triggers `guard_action_item_resolution`, `guard_action_review` | refuse direct API writes around the review |
| `073` | two rules on `realtime.messages`: only participants join the live channel of a retro | `lib/realtime/retro-channel.ts` (see `realtime-access.md`) |
| `074` | membership decides about access; leaving keeps history; `team_departures` (section 16) | retro layout, invite page, participants |
| `075` | finished and archived retros are closed; actions, cards and groups change only in their phase; `guard_action_items`, `protect_cards_by_phase`, `guard_groups`, `guard_retros_when_finished` (section 17) | group, discussion and review phase, team page, templates |
| `076`–`080` | mood check-in, card designs, card reactions, quick polls, and one read for them (section 18) | `lib/engagement/`; the application works without them and hides what is missing |
| `081` | a team with retros cannot be deleted (section 19) | nothing; it protects history |
| `083` | opening a finished or archived retro leaves no entry, and the whole team sees it (section 20); trigger `guard_new_participant`, `may_see_retro` | retro layout, summary, invite page |

The application also depends on names that are easy to miss:

- PostgREST calls functions with **named arguments**, so argument names
  (`p_retro_id`, `p_token`, `p_group_id`, `p_new_user_id`, `p_item_id`,
  `p_decision`) are part of the API.
- `actions/retro.ts` embeds `users!action_items_assigned_to_user_id_fkey`, so
  that foreign key must keep this exact name (it is the default name created
  by `033`).
- `retro_participants` needs a unique key on `(retro_id, user_id)` for the
  `upsert(..., { onConflict: 'retro_id,user_id' })` calls.
- `src/hooks/use-retro-realtime.ts` subscribes to `retros`,
  `retro_participants`, `retro_cards`, `retro_groups`, `retro_votes` and
  `action_items` in the `supabase_realtime` publication.

## 2. The role of `029_baseline.sql`

`029` recreates the end state of `001`–`028` in one file. Its header says it
must not be applied to a database that already has `001`–`028`. It is a
**separate starting point**, not a step that follows `028`.

Consequences, verified by applying the files to an isolated PostgreSQL
(PGlite 0.6.3 with stand-ins for the Supabase roles and the `auth`, `storage`
and realtime objects):

- Applying every file in order, `001` onwards, **fails at `029`**
  (`relation "users" already exists`). The directory therefore cannot be
  replayed as-is, for example by `supabase db reset` or `supabase db push` on
  an empty database.
- The two histories produce **different** schemas. Known differences:
  - A database built from the baseline has the policy "Participants can view
    other participants", which makes most reads by signed-in users fail
    (section 3). `008` removes it from the incremental history.
  - Only the incremental history has the trigger `on_group_dissolution` on
    `retro_cards` (created by `017`, never dropped). The baseline does not.
    The application dissolves groups through `dissolve_group_if_empty()`
    (`051`); with the trigger both mechanisms are active.
  - Only the incremental history has `action_items.owner_id` and the helper
    functions `can_view_participants`, `can_view_retro`, `get_user_team_ids`
    and `is_team_owner`. The current code uses none of them.
  - Several policies and constraints have different names (for example
    `fk_retro_cards_group` versus the default foreign key name). Later
    migrations that drop policies **by name** may therefore leave an
    older policy behind in one history but not in the other. `054` and `057`
    avoid this by dropping by command (`DELETE`, `INSERT`) instead of name.
- It is not known which history the production database was built from, or
  whether every migration after it was applied. Treat that as unverified
  until the readiness check has been run (section 5).

Consolidating the history and making the setup reproducible is tracked as
**RN-031 (high priority**, because of the defect in section 3). Until then, do not rename, move, delete or edit existing
migrations, and do not restructure the baseline.

`src/types/supabase.ts` is maintained by hand, not generated. It lists
`action_items.owner_id`, which exists only in the incremental history.

## 3. Installing a fresh database

There are two sequences. Both apply without errors, except `064`, `070`, `073` to `080` and `083` on the second, checked on
PostgreSQL 17.12, but only one gives a working application today:

| Sequence | Signed-in users can read their retros | Required findings of the readiness check |
|---|---|---|
| `001` … `028`, then `030` … `083` (skip `029`) | yes | `TRG-07` WARN (section 2) |
| `029`, then `030` … `063`, `065` … `069`, `071`, `072`, `081` (`064` stops there, and so do `070`, `073` to `080` and `083`, which need it) | **no** | `POL-05` FAIL, and everything that belongs to `064`, `070`, `073` to `080` and `083` |

**Known defect, RN-031, high priority.** `029` creates the policy
"Participants can view other participants" on `retro_participants`, whose
condition reads `retro_participants` itself. PostgreSQL refuses every query it
applies to, with `infinite recursion detected in policy for relation
"retro_participants"`, and the policies of `retros` and `action_items` read
that table too. The incremental history has the same policy in `001` but drops
it in `008`. The defect is as old as `029`: it is there with `029` … `058` and
is neither caused nor changed by `059`–`062`. Earlier versions of this document
called this the canonical sequence; the check that supported that looked at the
catalog only and did not read as a signed-in user.

**Until RN-031 is done, use the first sequence for a fresh database.** RN-031
has to correct the policy with a new migration and consolidate the history. It
does not affect a database whose readiness check shows `POL-05` PASS.

Steps:

1. Create the Supabase project. Supabase provides the `anon` and
   `authenticated` roles, the `auth` and `storage` schemas and the
   `supabase_realtime` publication. Do not create them yourself.
2. Make sure the `uuid-ossp` extension is enabled (`029` also runs
   `CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`).
3. Apply the first sequence in order, one file at a time, stopping at
   the first error. In the SQL editor, run each file as a whole.
4. Reload the API schema cache (`NOTIFY pgrst, 'reload schema';`, or restart
   the API from the dashboard).
5. Run the readiness check (section 5). `SUM-00` should be WARN, with
   `TRG-07` as its only finding.

Because `029` sits between `028` and `030`, the Supabase CLI cannot apply
this directory unattended. Do not "fix" this by editing or renumbering
migrations that may already have been applied; a change to the layout needs
its own reviewed task.

## 4. Checking an existing database

Do this before every deployment that depends on a schema change, and once
now for production, whose state has not been independently verified.

1. Run `supabase/checks/995_verify_production_readiness.sql` (section 5).
2. Read every FAIL, UNKNOWN and WARN row (section 6).
3. For each FAIL, identify the migration named in `expected` or
   `recommendation`, and follow section 7. Do not run migrations to "see if
   it helps".

The Supabase CLI keeps a list of applied versions in
`supabase_migrations.schema_migrations`. It is **not** a reliable record here:

- Migrations run in the SQL editor are not recorded.
- A recorded version does not prove that its objects still exist; later
  migrations or manual changes may have replaced them.

The readiness check therefore treats schema objects as authoritative and
reports the history only as information (`HIST-01`).

## 5. Running the readiness check

`supabase/checks/995_verify_production_readiness.sql` is one `SELECT`
statement. It reads catalog metadata only:

- no DDL, DML, grants or `NOTIFY`; no temporary or helper objects;
- no application rows (users, cards, sessions, tokens). The only rows read
  are two configuration counts: whether a public `avatars` bucket exists, and
  how many migration versions are recorded;
- no policy or function bodies in the output;
- no call to an application function.

Run it as the role the SQL editor uses (`postgres`). Under a role with fewer
rights it still completes: objects are looked up in `pg_class`, `pg_proc` and
`pg_namespace`, which every role can read, instead of `to_regclass()` /
`to_regprocedure()`, which raise an error when the role lacks `USAGE` on a
schema. The two configuration counts are read only if the catalog shows that
the role has `USAGE` on the schema, `SELECT` on the needed columns, and that
row level security cannot hide rows from it; otherwise `STO-02` and
`HIST-01` are UNKNOWN with the reason in `actual`.

The statement can still fail as a whole if the server has no XML support
(`query_to_xml` and `xpath` need it; Supabase has it), if it is cancelled by
`statement_timeout`, or if a privilege changes while it runs. Waiting for a
lock held by a concurrent schema change is possible but does not fail it.

### SQL editor

1. Open the project in the Supabase dashboard and confirm it is the intended
   one (production or staging).
2. Open the SQL editor, paste the whole file and run it.
3. Export or copy the result table for the deployment record.

### psql (read-only session)

```bash
# The connection string comes from the dashboard; do not commit or paste it anywhere.
PGOPTIONS='-c default_transaction_read_only=on' \
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -f supabase/checks/995_verify_production_readiness.sql
```

`default_transaction_read_only` makes PostgreSQL reject any write in the
session, which guards against running the wrong file.

### Output

| Column | Meaning |
|---|---|
| `check_id` | Stable identifier, for example `POL-02`. `SUM-00` is the overall result. |
| `category` | environment, tables, columns, keys, foreign_keys, review_phase, constraints, carryover, moderator, presence, rls, policies, functions, triggers, privileges, realtime, storage, migration_history, limits |
| `check_name` | What is checked. Names ending in "(heuristic)" compare definition text. |
| `requirement` | `required` (counts for `SUM-00`) or `informational`. |
| `status` | PASS, FAIL, WARN or UNKNOWN. |
| `expected` | The state the migrations create, with the migration number. |
| `actual` | What the catalog shows. |
| `recommendation` | What to do when the check does not pass. |

Most checks compare catalog structure, not only names:

- foreign keys by columns, target and delete action;
- unique keys by columns, and whether the index is non-partial, valid,
  ready, live and, where it serves as an `ON CONFLICT` arbiter, not
  deferrable (PostgreSQL rejects deferrable arbiters and ignores indexes
  that are not valid or ready);
- policies by command, permissiveness and the tables, columns and functions
  their expressions reference, as recorded in `pg_depend`;
- functions by schema, argument types and names, return type, security mode
  (`SECURITY DEFINER`, `SECURITY INVOKER` or not checked) and `search_path`;
- triggers by the exact function (schema included), timing, events, row
  level, `UPDATE OF` column list and firing mode (`enabled` and
  `enabled always` pass; `replica only` and `disabled` fail).

Some checks can only compare text, and say so in their name or `expected`:
the values listed by the `retros.phase` and `team_members.role` check
constraints, the storage policies that mention `avatars`, and the function
"fingerprints" (fragments that only the current definition contains, so an
older `claim_moderator` is reported even though a function with that name
exists). A text match does not prove behaviour, and a mismatch means "look
at this definition", not that it is necessarily wrong.

Structural checks do not prove behaviour either: a policy that references
the right columns can still grant the wrong rows, and a table in the
publication says nothing about whether events reach the browser.

## 6. Interpreting the results

| Status | Meaning | Action |
|---|---|---|
| PASS | The object exists and matches what is checked. | None. |
| FAIL | Missing, or different in a way the application depends on. | Resolve before deploying code that needs it (section 7). |
| WARN | Works, but differs from the migrations or from a recommendation. | Review; decide whether a reviewed migration is needed. |
| UNKNOWN | Could not be evaluated (missing roles, missing access, or not visible from SQL). | Evaluate it another way, for example as the SQL editor role. |

Every check is either **required** or **informational**:

- Informational: `CHK-02` (phase default), `HIST-01` (CLI migration
  history), `LIM-01` (runtime authorization), `LIM-02` (API schema
  cache) and `LIM-03` (public access to Realtime). They explain results but never change the overall status.
- Required: every other check.

`SUM-00` reports the overall status of the required checks, in this order:

1. FAIL if any required check fails;
2. UNKNOWN if any required check could not be evaluated;
3. WARN if any required check warns;
4. PASS otherwise.

Its `actual` column gives the PASS / FAIL / WARN / UNKNOWN totals for
required and informational checks separately. A PASS means that the schema
requirements this script checks were met. It does not mean the database,
or the deployment, is production ready: runtime authorization, realtime
delivery, data and configuration outside the schema are not covered.

Some results need context:

- `TRG-07` WARN on a database built from `001`–`028`: expected, see section 2.
- `POL-08` FAIL: a rule lets people add themselves to any team whose id they
  know. Production had "Users can join teams", which no migration created; apply
  `065`. Under another name, review the rule and drop it;
- `POL-09` FAIL: every invite code can be listed. Apply `067`, but only once the
  application that uses `invite_team_name()` (`066`) is live;
- `FN-03`, `FN-04`, `FN-27` to `FN-29`, `EXE-29`, `TRG-10` and `TRG-11` FAIL: `068` is not
  applied, was undone, or was changed (section 12). The application works, but
  its rules for phases and votes can be bypassed through the API;
- `FN-30`, `FN-31`, `EXE-31` and `TRG-12` FAIL: `069` is not applied, was undone, or was
  changed (section 13). The application works, but people in a retro can take over the
  cards of others through the API. An application that reads through `board_cards()`
  does not work without it;
- `POL-11` and `PRIV-30` FAIL: `070` is not applied, was undone, or was changed
  (section 14). The application works, but everybody in the team can read the texts of
  others while they write, and who wrote what, through the API. `PRIV-30` with
  "missing" is the other way round: the application cannot read or save cards;
- `POL-10` FAIL: the rule that only authors delete their cards (`054`), while they take part
  (`074`), is missing or wider than that;
- `TBL-13`, `FK-29`, `FK-30`, `FN-15`, `FN-32` to `FN-40`, `TRG-13`, `TRG-14`, `POL-14` or `PRIV-31`
  FAIL: `074` is not applied, was undone, or was changed (section 16). `FK-29`, `FK-30` and `FN-15`
  are the serious ones: leaving a team deletes parts of finished retros;
- `FN-41` to `FN-44`, `TRG-15` to `TRG-18` or `POL-15` FAIL, or `FN-09` or `FN-17` FAIL alone: `075` is
  not applied, was undone, or was changed (section 17). The application works, but closed retros can be
  changed through the API. `FN-09` alone: `074` was run again after `075`; run `075` again;
- `TBL-14` to `TBL-18`, `KEY-06` to `KEY-09`, `FN-45` to `FN-61`, `TRG-19` or `TRG-20` FAIL: one of
  `076` to `080` is not applied, was undone, or was changed (section 18). Retros work; the part that
  belongs to it is hidden;
- `KEY-21`, `FK-51` to `FK-54`, `FN-91` to `FN-100`, `TRG-31`, `TRG-32` or `POL-31` FAIL: one of `086` to `088` is
  not applied, was undone, or was changed (section 21). Retros work; what belongs to it is hidden. `POL-31` is the
  serious one: with an application that says "votes are secret" everybody can read them through the API;
- `FN-64`, `FN-65`, `TRG-21` or `POL-07` FAIL, or `FN-31`, `FN-45`, `FN-49`, `FN-51` or `FN-60` alone: `083`
  is not applied or was undone, or one of `074` to `080` was run again after it (section 20). Apply `083`
  (again). Until then, opening a closed retro adds the reader to its participants with the application from
  before it; with the one after it, people who did not take part see no groups, votes or results there;
- `FK-04` FAIL: `081` is not applied or was undone (section 19). Where the rule "Owners can delete teams"
  exists, one request of an owner then deletes a team with all its retros;
- `POL-16` FAIL: that rule was widened, or another rule lets people delete teams or retros (section 19).
  Without any such rule it says PASS: then nobody deletes teams through the API;
- `POL-13` FAIL: `073` is missing or changed, or `realtime.messages` has another rule. See
  `realtime-access.md`;
- `POL-05` FAIL on a database built from `029`: the defect described in
  section 3. Signed-in users cannot read retros there.
- `CAR-02`, `FN-18`, `FN-19`, `FN-23`, `TRG-08` and `TRG-09` FAIL between the
  steps of section 10: expected until `061` and `062` are applied.
- `CAR-03` FAIL: a constraint of `059` is missing or checks something else;
  WARN: it is right, but existing rows were never validated.
- `CAR-04` WARN: action item reviews are paused (section 10).
- `SEC-02` WARN: a `SECURITY DEFINER` function that no migration creates.
- `HIST-01` WARN or UNKNOWN: the CLI history does not record `056`–`062`, or
  cannot be read. That is normal if migrations were run in the SQL editor;
  the schema rows decide.
- `STO-02` UNKNOWN: the current role cannot reliably read `storage.buckets`.
  Re-run as the SQL editor role or check the bucket in the dashboard.
- `LIM-01` and `LIM-02` are always UNKNOWN. A passing catalog check does
  **not** prove that RLS lets the right users through; test access rules with
  real requests in a non-production project. The API schema cache cannot be
  seen from SQL.

## 7. Handling missing migrations safely

Many migrations are not idempotent, and some are unsafe to repeat even when
they run without an error. Measured by applying each of `030`–`058` a second
time to a complete database built with the canonical sequence and seeded
with synthetic rows (each file in its own rolled-back transaction), and
comparing policies, functions, triggers, constraints, publication
membership, table settings and the seeded rows before and after:

| Result | Migrations |
|---|---|
| Fails (an object already exists) | 11: `031`, `032`, `033`, `038`, `039`, `040`, `043`, `045`, `046`, `052`, `056` |
| Runs and silently reverts later changes | 5: `034` (`check_vote_limit` before `051`), `035` (card SELECT policy before `041`), `042` and `054` (`claim_moderator` before `058`), `048` (drops the policy `052` creates) |
| Runs and changes data | 1: `047` (deletes participants who are not team members) |
| Runs without a measurable change | 12: `030`, `036`, `037`, `041`, `044`, `049`, `050`, `051`, `053`, `055`, `057`, `058` |

`039` (back-fills `moderator_id`) and `043` (inserts the bucket) also change
data, but only when first applied; when repeated they fail before reaching
that step. "No measurable change" covers only what was compared; it does not
make a migration safe to repeat.

Of the later migrations, `059`, `061` and `062` fail when repeated (an object
already exists) and change nothing. `060` is written to be repeated
(section 10), and so are `068` (section 12), `069` (section 13) and `070` (section 14).

So:

1. Never re-run the whole directory, and never re-run a migration only
   because its number looks missing.
2. Use the readiness check to find the **specific** missing objects.
3. Read the migration that creates them and everything after it that touches
   the same objects. Make sure applying it will not overwrite a newer
   definition.
4. Rehearse on a copy (a Supabase branch or a restored backup), then run the
   readiness check there.
5. Take a backup (or confirm point-in-time recovery) before applying to
   production. Apply one migration at a time, then run the readiness check
   again.
6. If an existing migration cannot be applied as-is, write a **new**
   forward-only migration that reaches the expected state. Do not edit
   migrations that may already have been applied.

## 8. Vercel deployments and Supabase migrations

- Vercel deploys application code only. It never applies migrations; the
  database changes only when someone applies a migration to Supabase.
- Code and schema can therefore be out of step. Apply schema changes
  **before** deploying code that needs them, and keep every schema change
  **backward compatible** with the code that is currently live:
  - add columns as nullable or with a default; add tables, functions and
    policies alongside the old ones;
  - remove or rename only after no deployed version uses the old object
    (expand, migrate, then contract in a later release);
  - keep RPC argument names and the names used in PostgREST embeds stable.
- Check which Supabase project the Preview environment variables point to.
  If previews use the production project, a migration applied for a preview
  affects production.
- **Rolling back a Vercel deployment does not roll back the database.** The
  previous code must still work with the newer schema, which is what backward
  compatibility guarantees. Reverting a schema change needs its own reviewed
  migration and a backup.

## 9. Pre-deployment checklist

- [ ] The change lists the migrations it needs, and none of them edits an
      existing migration.
- [ ] Each new migration is backward compatible with the code that is live.
- [ ] The migration was applied and the readiness check run on a
      non-production database built the same way as production.
- [ ] `995_verify_production_readiness.sql` was updated if the change adds
      objects the application depends on.
- [ ] A backup or point-in-time recovery is available for production.
- [ ] The production project was positively identified in the dashboard
      before anything was run.
- [ ] Migrations were applied to production one at a time, before the code
      deployment.
- [ ] The readiness check on production shows no required FAIL or UNKNOWN
      (`SUM-00` is PASS, or WARN with every WARN reviewed).
- [ ] The API schema cache was reloaded after the schema change.
- [ ] After deployment, the affected flows were checked by hand (sign-in,
      joining a retro, phase changes, action items, moderator hand-over).

## 10. Rolling out `059`–`062` (action item review)

A review decision is one database transaction since `059`, and its outcome is
kept on the action in `resolution`:

| Outcome | `completed` | `resolution` | Listed and counted |
|---|---|---|---|
| Open | false | NULL | yes, as open |
| Completed on the team page | true | NULL | yes, as completed |
| Done in a review | true | `done` | yes, as completed; cannot be reopened |
| Carried over (the original) | false | `carried` | no; its successor is a normal open action |
| Dropped | false | `dropped` | no |

### What counts as proof

Until `062`, every team member could write a review (`retros.config`) through
the API. A decision that is only recorded there is therefore never turned into
a `resolution`: not by the back-fill, and not when someone repeats the decision.
`action_review_evidence()` decides what the data proves about an action without a
resolution:

| Result | Condition |
|---|---|
| `open` | not completed, no successor, no review says it was decided |
| `done` | completed, no successor, no review says anything else |
| `carried` | not completed, exactly one successor, in another retro of the same team, and the intact review of **that** retro says "carried"; no review says anything else |
| `ambiguous` | everything else, including a malformed review that lists the action |

`060` writes **only** the `carried` category. Nothing is marked as done or
dropped automatically. An ambiguous action cannot be put into a new review; if it
is already in one, deciding it fails with "An administrator has to decide it by
hand", and changes nothing.

### When a review may start, and what stays valid

When a retro leaves the lobby, the database compares the review with the open
actions of the last finished retro of the team that is not archived. It has to
list **exactly** those: each one once, pending and with its current text, in any
order. If there are none, the retro starts writing; if there are any, it cannot
leave the lobby without the review. When something changed after the application
read the list, the request is refused and trying again works.

`reviewable_action_items()` returns the list as one value, so the row limit of the
API does not cut it off. The application loads the texts in parts and refuses to
start if one is missing. Actions with contradicting records (`ambiguous`) are not
on the list; the preflight reports them.

Only members and the owner of the team get the list. Someone who has left the team
and still moderates the retro gets an empty one, and can neither start the review
nor skip it: the database finds out on its own whether there is one, and only
says so. A member has to take over as moderator. Without open actions the retro
starts as usual.

This applies to that moment only. Afterwards the review stays valid when that
retro is archived, when another one finishes, and when the moderator goes from
writing back to the review.

### Completing an action that is under review

The moderator of a running review cannot complete an action on the team page while
that review lists it as pending; the error says to decide it there. The first
request of "done" in the application from before `059` is the same request, and
accepting it would leave a decision half saved. Other members can complete the
action as before, and the review then records it as done.

### Deleting a card

Before `059`, deleting a card deleted the actions made from it. That also
happened when the author of the card left the team, because their cards are
deleted then. Now the action stays and only loses its card (`card_id` NULL).

**Changed behaviour for open actions:** they stay as well. They remain on the
team page and in the next review, without the card's text. The discussion and
the summary list actions under their card, so they do not show them there.
A moderator who does not want the action can drop it in the next review.

Considered and not chosen: refusing to delete such a card (breaks deleting one's
own card and leaving a team); keeping the cascade for open actions only (a card's
author could still delete an action that only the moderator may delete, `057`);
marking cards as deleted (every query and policy on cards would have to change).

### Pausing reviews

The old and the new application must never review at the same time.
`supabase/operations/pause_action_review.sql` makes the database refuse every
review write, from any version, on the schema before and after `059`:

- a retro with actions to review **waits in the lobby**, with an error that says so.
  Its review is not skipped. Retros without any start as usual;
- reviews cannot be started, reopened, decided or edited, and nothing can be
  carried over. After `059`, retros in their review phase wait;
- **temporary restriction:** nobody can complete an action on the team page while a
  running review lists it as pending. The old application's "done" starts with that
  request, and the database cannot tell the two apart. All other actions can be
  completed.

It first waits for requests that are being saved; if that takes longer than 10
seconds it gives up and changes nothing.

**Before `059`, it refuses while any retro is in its review phase**, and names up to
20 of them. This does not depend on what their review contains, and includes
archived retros. In the old application, "done" and "carry over" are two requests:
the action, then the review. Between them a decision is half saved, and looks the
same as damaged history. So nothing is repaired or guessed: the first rollout waits
until all reviews are completed. A review that starts at the same moment either
comes first, and the pause refuses, or it is refused itself.

From `059` on a decision is one transaction. A pause then works with running
reviews, for example for a rollback, and leaves them as they are.

The script never changes a review or an action. When it refuses, it changes
nothing at all.

`supabase/operations/resume_action_review.sql` ends the pause. It refuses to while
the function, the index or a guard is missing. It cannot see which application is
running: that is for you to check.

### Order

1. Run the preflight (`supabase/checks/994_action_item_review_preflight.sql`) and
   keep the result. Settle `P-01`, because it blocks `061`, and decide the others
   (below). This can be done days before.
2. Take a backup, or confirm point-in-time recovery.
3. Have all running reviews completed in the application. `P-12` counts them. The
   moderator decides every item and **continues to writing**; deciding alone is not
   enough. If the moderator is gone, a participant who opens the retro takes over
   automatically. A review that cannot be read shows no items; the moderator can
   continue directly.
   Announce the window, so that nobody starts a new review.
4. Run `pause_action_review.sql`. **Never apply `059` without it.** If it says "Not
   paused", go back to step 3; nothing was changed. From here on, teams with open
   actions cannot start a retro: keep it short.
5. Run the preflight again, and settle what is new (see "Two tabs" below).
6. Apply `059`, `060`, `061` and `062`.
7. Run the readiness check. `CAR-04` WARN is expected, nothing else may be new.
8. Deploy the application. **Wait until no instance of the old one is left.**
9. **Run the preflight once more**, after the last old instance is gone and before
   resuming: a delayed request may have arrived since step 5. Settle what is new.
10. Run `resume_action_review.sql`, the readiness check, and try a review by hand.

**Two tabs.** One case can still leave an old decision half saved after a successful
pause: a moderator decides an item in one tab, and while that request hangs,
completes the whole review in another tab. The delayed request is refused, but an
action it had already completed or carried stays that way and contradicts the review.
The preflight reports it as `P-04` ("done") or `P-03` ("carry over"), and a person
decides. In the same way, a delayed "done" whose first request arrives after the
pause completes the action, like ticking it on the team page. Waiting a few minutes
between steps 3 and 4 makes both unlikely.

`059` and `061` lock `action_items` (and `059` also `retro_cards`) while they scan
it, which is brief at the size of these tables.

### Which application works with which schema

| | up to `058` | `059` or later, paused | `062`, not paused |
|---|---|---|---|
| Old application | works | works; retros with something to review wait | **do not run**: every decision is refused, and a retro whose previous one has resolved actions cannot leave the lobby |
| New application | **do not run**: no retro of a team can leave the lobby; nothing is half written | works; retros with something to review wait | works |

**An old instance that is still running after step 10** cannot carry an action
twice, undo or contradict a recorded decision, or skip a review: the guards refuse
what it writes, normally at the first request. One exception is known. If the
moderator of a running review changes between the two requests of an old "done",
the first one is accepted and the second one refused. The action is then completed
while the review still lists it as pending. The new moderator repairs this by
deciding the item: whatever they choose, "done" is recorded. The preflight does not
report it, because nothing contradicts. This is why step 8 waits for the old
instances, and not only for the new ones.

### Going back to the old application

Never drop the guards of `062`, the columns, or the index. The old application
ignores `resolution`: without the guards it offers dropped and carried actions
again and carries them a second time.

**If it will take longer than a few hours, do not go back that far.** Deploy a
version of the new application with the faulty change reverted, but with
`resolve_previous_action_item()` still in use. It needs no pause and no database
change, and nobody waits.

Otherwise:

1. Run `pause_action_review.sql` **first**, while the new application is live.
2. Deploy the old application. Reviews stay paused for as long as it is live.

Do not move waiting retros on by hand. A review that is left with pending items is
lost once the retro is past writing, and the next retro only looks at the one
before it.

What to expect meanwhile:

- Teams with open actions from their last retro cannot start a new one, and retros
  in their review wait. Nothing they have to review is lost.
- The restriction on completing actions (above) applies.
- The old team and health pages show dropped and carried actions as open again and
  count them, but ticking them off is refused. Nothing that was decided changes.

If a team cannot wait, its members can complete finished actions on the team page,
as long as no running review lists them. For the others, ask the moderator for each
decision and record "dropped" with the second statement under "Findings of the
preflight", with `resolved_at = now()`. When nothing is open any more, the retro can
start. Carrying over is not possible during a pause; a retro in its review phase
has to wait.

To go forward again: deploy the new application, wait until no old instance is
left, run the preflight and the readiness check, then `resume_action_review.sql`.
Waiting retros start with their review, and interrupted reviews go on.

If a rollout is abandoned before `059` was applied, end the pause with:

```sql
DROP TRIGGER action_review_paused ON public.action_items;
DROP TRIGGER action_review_paused ON public.retros;
DROP FUNCTION public.action_review_paused();
DROP FUNCTION public.action_item_review_paused();
```

Do not do this once `059` has been applied.

### Findings of the preflight

Nothing is deleted or guessed. Until a person decides, the application treats
these actions as if they had never been reviewed, so an original can appear next
to its copy. A row can have several findings.

| Finding | Changed automatically | Decision needed |
|---|---|---|
| `P-01` carried more than once | no | Which copy is the real successor. Unlink the others; they stay as normal actions. **Blocks `061`.** |
| `P-02` completed and carried | no | Was it done (then unlink the copy) or carried? |
| `P-03` reviews disagree, or a review and a successor | no | Which decision stands. |
| `P-04` completed, but a review says dropped or carried | no | Usually `done`: someone completed it afterwards. |
| `P-05` "carried" without a successor | no | The copy was deleted, or never created. `carried` closes it. |
| `P-06` successor that does not fit | no | Whether the link is real; otherwise unlink it. |
| `P-07` malformed review | no | If the retro is still in its review, repair it. |
| `P-08` review lists an action it had no right to | no | Look into how it got there. |
| `P-09` "done", but open | no | Reopened on the team page, or the decision was half saved. |
| `P-10` link and review agree | **yes, `carried`** | None. |
| `P-11` "dropped", recorded only in the review | no | Approve the list, below. |
| `P-12` in its review right now | no | Before `059`: complete these reviews, or the pause refuses. |
| `P-13` successor that no review confirms | no | Was it really carried? |
| `P-14` review lists a deleted action | no | None. |
| `P-15` listed by a malformed review | no | Which decision stands. |
| `P-16` action without a retro or team | no | None. |

After looking at the rows, in the SQL editor. The second statement needs `059`:

```sql
-- P-01, P-02, P-06, P-13: keep the copy, but no longer as a successor.
UPDATE public.action_items SET carried_over_from = NULL WHERE id = '<copy>';

-- Record a decision: 'done', 'carried' or 'dropped'. For P-11 this approves
-- every id that was looked at.
UPDATE public.action_items
SET resolution = '<decision>', completed = ('<decision>' = 'done')
WHERE id = ANY ('{<id>,<id>}') AND resolution IS NULL;
```

## 11. Tests on a real PostgreSQL

`npm test` uses an in-memory database without row level security, constraints
or locks. `supabase/tests/` runs the same review scenarios, and tests of
concurrency, authorization, migrations and the checks, on a local PostgreSQL
17 with the real migrations.

It needs a throwaway server on `127.0.0.1` with a password-less superuser
`postgres`, and the `pg` package in a folder outside the repository. `setup.mjs`
**drops and recreates** the databases `review_058`, `review_060`, `review_062`,
`review_069`, `review_073`, `review_074`, `review_075`, `review_080`, `review_ops`, `review_ops_058`, `review_rollout`, `review_team_deletion`, `review_team_rule`, `baseline_058` and `baseline_062` on it. The host is fixed, so the tests cannot
reach a remote database.

```bash
export PG_DIR=/path/to/folder-with-pg PG_PORT=55432
# The application from before 059, for mixed-versions.test.ts (skipped without it).
# It has to be inside the checkout. Delete it afterwards: `npm test` finds its tests too.
mkdir old-app && git archive 742275a src | tar x -C old-app
export OLD_APP_DIR="$PWD/old-app"
node supabase/tests/setup.mjs
npx vitest run --config supabase/tests/vitest.config.mts
# The scenarios against another stage of the rollout:
PG_DATABASE=review_060 npx vitest run --config supabase/tests/vitest.config.mts src/test/action-item-review.test.tsx
```

`bootstrap.sql` stands in for the roles and schemas Supabase provides. PostgREST
and realtime are not part of these tests.

## 12. Who may change a retro and vote (`068`)

These are the rules of the application. Since `068` the database refuses requests
that do not follow them (error code `42501`):

| Request | Allowed for | When |
|---|---|---|
| Change the phase | the moderator (`moderator_id`, or `created_by` when that is empty) | one step forward or back, as in `src/lib/phases.ts`; not in an archived retro |
| Change timer, vote limit, phase start, card under discussion, name, template | the moderator | not in a finished (`075`) or archived retro |
| Archive, or bring back | the creator, also when somebody else moderates | any time, but together with no other change once it is archived |
| Cast a vote, or take one's own back | a participant of that retro, on a card of that retro | while the phase is `vote` and the retro is not archived |
| Hand over the role (`transfer_moderator`) | the moderator, to a participant of that retro | not in a finished or archived retro |
| Take over the role (`claim_moderator`) | a participant, when the moderator is gone | not in a finished or archived retro |

What has to be true about the action item review is still decided by the guards of
`062`; `068` does not replace them. **When a phase is added or the order changes,
`guard_retro_changes()` needs a new migration**; `phase-authorization.test.ts`
compares it with `src/lib/phases.ts` and fails until then.

The guards look at requests of the API only. The SQL editor, the service role,
`SECURITY DEFINER` functions and rows that go because of a foreign key are not
affected: votes still disappear with their card or participant in every phase, and
an administrator can correct a retro by hand.

**Votes at the same moment.** A vote and the end of voting wait for each other, so
none is saved after voting has ended. The votes of one participant also wait for each
other, so several tabs cannot pass the limit together; votes of different participants
do not wait. The limit itself is still counted by `check_vote_limit()` (`034`, `051`).
That only works because `a_guard_votes` takes the lock first: triggers run in the
order of their names, so **keep its name before `enforce_vote_limit`**.

**Handing over to somebody who is offline** is allowed. Heartbeats can be late, so the
database would sometimes refuse somebody who is there. The application offers only
people who are online, and a retro whose moderator is not there can be taken over by
any participant.

**Cards, groups, action items and review decisions** of finished and archived retros are closed by
`075` (section 17), joining them by `074` (section 16). `068` alone does not cover them.

`068` changes no data. Votes that do not follow the rules stay as they are; the
preflight counts them (`Q-12`, `Q-13`). It works with the application before and after it.

1. Run `supabase/checks/993_phase_rules_preflight.sql`. Go on only if `Q-00` says `GO`.
2. Apply `068` as a whole. If it reports a lock timeout, nothing was changed: run it
   again. Repeating it is safe.
3. Run the preflight again (`IN PLACE`) and the readiness check.

To undo it, run `supabase/operations/rollback_068_phase_rules.sql` as a whole. The
application needs no change for that. The preflight then says `GO` again, and the
readiness check of the commit before `068` has the same result as before.

| `Q-00` | Meaning |
|---|---|
| `GO` | `068` is not there, and everything it needs is. |
| `WAIT` | Somebody is voting (`Q-10`) or a change is being saved (`Q-09`). Run it again later. |
| `LOOK` | Unexpected, but no obstacle: another trigger (`Q-07`), votes that clients can edit (`Q-08`), an unknown phase, which cannot be left after `068` (`Q-11`), votes whose card or participant belongs to another retro (`Q-12`). A person decides. |
| `STOP` | One of `Q-01` to `Q-06` is not as the migrations create it. `details` names the objects. `missing`: not there. `partial`: only some parts of `068` are there. `unexpected`: there, but with another definition. |
| `IN PLACE` | `068` is there completely. |

## 13. Whose card it is (`069`)

Everybody who takes part moves every card between groups and columns, so the rule for
changing cards (`023`) lets participants change any card. What they may change about it is
decided by `protect_card_owner()` (error code `42501`):

| Request | Allowed for |
|---|---|
| Add a card | a participant, while the phase is `write` (`051`), as its author and with no entry (`participant_id`) or one's own; a group has to belong to the same retro |
| Change the text | the author |
| Reveal the author | the author; it cannot be undone (`051`) |
| Change the group or the column | every participant, also of cards by others; a new group has to belong to the same retro |
| Change anything else (id, retro, author, entry, creation time) | nobody |
| Delete | the author (`054`) |

Since `075` each of these also has its phase (section 17).

Moderating gives no further rights. A card without an author belongs to nobody: it can be
grouped, but not edited, revealed or deleted. The guard compares the whole row, so **a new
column can only be changed by an administrator until a migration allows it**;
`card-ownership.test.ts` fails until somebody has decided.

As in section 12, only requests of the API are looked at. Dissolving a group, foreign keys,
the SQL editor and the service role are not affected (the text is the exception: `051` keeps
others from changing it everywhere).

**`board_cards(retro)`** returns the cards of a retro as the caller may see them:

| Phase | Participants, the moderator included | Members of the team who do not take part | Everybody else |
|---|---|---|---|
| `lobby`, `review`, `write` | every card; the text of others is empty | nothing | nothing |
| `group`, `vote`, `discuss`, `summary` | every card with its text | every card with its text | nothing |

`author_id` and `participant_id` are given for one's own cards and for revealed ones, in
every phase. A phase it does not know counts as writing. The application reads every
card through it. `069` does not change who can read the table; `070` does.

`069` changes no data. Cards that do not follow the rules stay as they are; the preflight
counts them (`Q-10`, `Q-11`). It works with the application before and after it.

1. Run `supabase/checks/992_card_ownership_preflight.sql`. Go on only if `Q-00` says `GO`.
2. Apply `069` as a whole. If it reports a lock timeout, nothing was changed: run it
   again. Repeating it is safe.
3. Run the preflight again (`IN PLACE`) and the readiness check.

To undo it, run `supabase/operations/rollback_069_card_ownership.sql` as a whole, but not
while an application that reads through `board_cards()` is live. The preflight then says `GO`
again, and the readiness check of the commit before `069` has the same result as before.

| `Q-00` | Meaning |
|---|---|
| `GO` | `069` is not there, and everything it needs is. |
| `WAIT` | A change is being saved (`Q-09`). Run it again later. |
| `LOOK` | Unexpected, but no obstacle: another trigger (`Q-07`), cards in a group of another retro (`Q-10`), cards with the entry of somebody else (`Q-11`). A person decides. |
| `STOP` | One of `Q-01` to `Q-06`, or the rules for cards (`Q-08`), is not as the migrations create it. `details` names the objects. |
| `IN PLACE` | `069` is there completely. |

## 14. Who reads a card, and who wrote it (`070`)

Until `070` the table and the change feed give every text and every author to everybody in
the team, in every phase. Since `070`:

| | While people write (`lobby`, `review`, `write`) | From grouping on |
|---|---|---|
| Rows of the table, and events of the change feed | one's own cards only, whoever moderates | every card, for the whole team |
| Columns `content`, `author_id` and `participant_id` | nobody | nobody |

Going back to writing closes the texts again. Members of the team who do not take part
get nothing while people write. Who wrote a card is told by `board_cards()` only (section 13):
for one's own cards and for revealed ones.

For somebody who writes code against `retro_cards`:

- `select('*')`, `content` or `author_id` anywhere in a query, also in a filter, an order or
  an embedded `retro_cards(content)`, and `returning *` are refused with `42501`. Name the
  columns (`CARD_COLUMNS`), or call `board_cards()`, which is the only way to a text. It takes filters,
  `order` and `limit` like a table.
- An update or delete with a filter on the author is refused. It is not needed: `069` and
  `054` decide who may change and delete.
- Events of the change feed have no text and no author, and nobody but the author gets any `INSERT` or
  `UPDATE` while people write. `DELETE` events reach everybody and contain the id only.
- **A new column can be read and changed by nobody until a migration grants it.** `PRIV-30`
  fails if one is open without a decision.
- Rules for reading add up. Another `SELECT` or `ALL` policy on `retro_cards` opens the cards
  again: `POL-11` fails, and `070` refuses to run.

The change feed decides who gets an event when it delivers it, not when the change was saved,
and an event contains the row before the change, too. An edit saved in the last moment before
grouping would bring everybody the text from before it. That is why nobody can read `content`
from the table: **no event contains any text, in any phase**, and `board_cards()` returns the
text that is saved now.

`070` changes no data. **The application that reads through `board_cards()` has to be live
before it**; the one before that gets an error instead of the cards. Browser tabs opened before
that release have to be reloaded.

**Choose a moment when nobody has a retro open, before the release of the application as well
as before `070`.** Run `supabase/checks/990_activity.sql` twice, five minutes apart: `A-00` has
to say `QUIET` both times. `Q-14` of the preflight is not enough. It only sees retros whose
phase was moved in the last 12 hours, so it misses people in the lobby or in a finished retro
and a retro resumed after days, and it cannot tell a retro in use from one that was left.
`990` counts the pages that report to `retro_presence`. It cannot see a sleeping computer, the
dashboard, or somebody who comes a minute later, so tell the teams as well.

1. Run `supabase/checks/991_card_privacy_preflight.sql`. Go on only if `Q-00` says `GO`.
2. Apply `070` as a whole. If it reports a lock timeout, nothing was changed: run it
   again. Repeating it is safe.
3. Run the preflight again (`IN PLACE`) and the readiness check.

**No clear answer to `070` or to its rollback** (time-out, closed tab, lost connection): the
request may still be running, or may have been completed. Do not repeat it and do not undo it.
Wait a minute, then run the preflight twice. `Q-05` tells what is in place: `not there`,
`complete`, or something in between, which a transaction cannot leave behind and which is a
reason to stop. Both runs have to say the same, with `Q-09` `ok`; only then decide.

To undo it, run `supabase/operations/rollback_070_card_privacy.sql` as a whole. It opens the
texts and the authors to the team again. Both versions of the application work with it. Undo
`070` before `069`, and before an application from before the release goes live again.

| `Q-00` | Meaning |
|---|---|
| `GO` | `070` is not there, and everything it needs is. |
| `WAIT` | A change is being saved (`Q-09`). Run it again later. |
| `LOOK` | Unexpected, but no obstacle: another way to the cards (`Q-08`), the change feed (`Q-10`), a role of the API that belongs to another role (`Q-11`). A person decides. |
| `STOP` | One of `Q-01` to `Q-07` is not as the migrations create it. `details` names the objects. |
| `IN PLACE` | `070` is there completely. |

`Q-12` to `Q-14` are for information: cards without an author, and retros under way.

## 15. Cards on their way when writing ends (`071`)

A card is saved if the retro is in writing, or in the first 15 seconds of grouping. Until
`071` it had to arrive before the phase changed, and one sent a moment earlier was refused. It
appears on the grouping board as soon as it is saved. Later cards are refused as before, and the
page offers their text for copying.

`071` changes one rule and no data, and works with every version of the application, in any
order. Apply it as a whole; after a lock timeout, or to be sure, run it again. `POL-12` of the
readiness check tells whether it is there. Undo: `rollback_071_cards_on_their_way.sql`.

## 16. Who is in the team, and what stays when they go (`074`)

Until `074` the row in `retro_participants` was two things at once: the record that somebody
took part, and their key to the retro. So leaving a team deleted it, and the database deleted
the votes and older cards that pointed to it, also in retros finished long ago. Now:

- **`retro_participants` is history. `team_members` is access.** Leaving or being removed
  changes no row of any retro. It ends all access in the same moment.
- Every rule asks for both, through `takes_part_in_retro()`, `my_retro_ids()` and
  `my_participant_ids()`. Use these in new rules and functions. A check that looks for a row in
  `retro_participants` only, in a function that runs as its owner, lets former members in again.
- Retros without a team have only the entry to go by. Entries of guests (`user_id` is null) are
  as before.

| Who | Link of a running retro | Link of a finished or archived retro | Invitation |
|---|---|---|---|
| Somebody new | joins, after confirming | "Retro not found" | joins, after confirming |
| Left by themselves | joins, after confirming | "Retro not found" | joins, after confirming |
| Was removed | "Retro not found" | "Retro not found" | only one created after the last removal |
| Gone before `074`, and was active in the team | "Retro not found" | "Retro not found" | joins, after confirming |

Looking at a link changes nothing. Every member can invite. Invitations are made in one's own
name, last a day, and carry the time of the database. Nobody can add somebody else to a team or
a retro, or create a retro in another name; the owner of a team cannot leave it.

`team_departures` has one row for each person and team: when they last left, and when they were
last removed. Nobody reads it through the API. Whatever the database is told without a signed-in
person, as in the SQL editor, counts as a removal.

### While somebody is being removed

`takes_part_in_retro()` answers for the moment it is asked. A request that then waits for a lock
could go on with an old answer. So requests whose effect lasts ask `still_takes_part()` or
`hold_my_membership()`, which also lock the membership (`FOR KEY SHARE`) until they are saved:

- The removal is first: the request waits for it and is refused. The request is first: it
  counts, the removal waits for it and then clears the person's presence. So a former member never
  looks present, and others can take over as moderator at once.
- Used by `claim_moderator`, `transfer_moderator` (both people), `voting_is_open`,
  `touch_participant` and `guard_new_invite`. These requests do not wait for each other.
- **Order: the retro first, then the membership.** Keep it in new functions; the other way round
  can end in a deadlock.
- Invitations and removals both take `clock_timestamp()` after they have the lock, and an
  invitation is checked against the same clock. `now()` is the start of the transaction: it stands
  still while a request waits, and would put an invitation before a removal it came after.
- A moderator's change to the retro itself (next phase, name) that is already waiting when they
  are removed can still be saved, once. It leaves no rights behind; their next request changes nothing.

### What it cannot do

- **Nothing brings back what was deleted before `074`.** Votes and old cards of people who left
  until then are only in backups.
- Before `074` nobody recorded who left and who was removed. People without a membership who
  left a trace in the team (a retro, a card, an action, an invitation, a template, an entry) are
  therefore treated like people who were removed: they need an invitation. `I-03` of the
  preflight counts them. Somebody who only voted left no trace, because their entry was deleted: a
  running retro's link takes them for somebody new. If it matters, enter them by hand:
  `INSERT INTO team_departures (team_id, user_id, left_at, removed_at) VALUES (…, …, now(), now())`.
- A link that is shared outside the team still adds whoever confirms, while the retro runs. That
  is intended.
- An open page of somebody who was removed keeps what it already shows until its next poll (20
  seconds, 60 when hidden). It can save nothing. It stays in the live channel until its login token
  is renewed or it reconnects (`realtime-access.md`), and sees who is online and that something
  was typed, but no text.
- The names of former members cannot be read by others. Their entry in a finished retro says
  "Former member"; a card whose author revealed themselves shows no name either.
- **An account with entries cannot be deleted from `public.users` by a plain `DELETE`**: the entries
  refuse it. Before, the same statement went through once somebody had left all teams, with the
  loss above. Deleting an account needs a procedure of its own, which keeps the retros and removes
  the person. Until there is one, a request to delete an account needs a decision by hand.

### Order

0. Run `supabase/checks/990_activity.sql` twice, five minutes apart. Both have to say `QUIET`.
1. Run `supabase/checks/987_membership_preflight.sql`. Go on only if `Q-00` says `GO`, or `LOOK`
   and a person has decided.
2. Apply `074` as a whole. It works with the application from before it. It waits at most 5
   seconds for a change that is being saved; after a lock timeout nothing was changed: run it again.
3. Run the preflight again (`IN PLACE`) and the readiness check. Stop on a required `FAIL` and on a
   required `UNKNOWN`: `UNKNOWN` means that the check could not find out, not that all is well.
4. Release the application. It only adds the clearer texts and "Former member".

**No clear answer** (time-out, closed tab): do not repeat it and do not undo it. Wait a minute and
run the preflight twice. It says what is in place; a transaction leaves nothing in between.

| `Q-00` | Meaning |
|---|---|
| `GO` | `074` is not there, and everything it needs is as the migrations create it. |
| `WAIT` | Somebody is saving (`Q-03`). Run it again. |
| `LOOK` | People have an entry in a retro of a team they are not in (`I-01`, `I-02`): they lose access. That is what `074` is for, but look whether somebody should be in the team. |
| `STOP` | A rule, trigger, function or grant is different (`Q-01`) or unknown (`Q-02`), or the time zone is not UTC (`Q-04`). `details` names it. |
| `IN PLACE` | `074` is there completely. |
| `UNDONE` | `rollback_074` was run. `074` can be applied again. |

`I-04` to `I-08` are for information. `I-06` counts invitations that stop working: they were
not made by the application.

### Undoing it

`supabase/operations/rollback_074_membership.sql` brings back the old rules for joining and for
creating. It keeps what protects history: leaving still deletes nothing, departures are still
recorded, and people known to have left stay out. Both versions of the application work with it.
Old rules come back with their gaps, so use it only if `074` refuses something people have to do.

Undo `074` before `064`, `068`, `069`, `070` or `073`. Those files, and the preflights `988` to
`993`, are from before `074` and do not know its functions: the preflights say `STOP` or
"unexpected", and undoing one of those migrations would put back functions that take an entry for
access, which lets everybody who left back in. If one of them ever has to be undone, plan it as a
change of its own and try it on a copy first.

## 17. What a retro decided stays as it was decided (`075`)

The pages always offered these changes only in their phase. Since `075` the database asks too
(error code `42501`):

| Request | Allowed for | When |
|---|---|---|
| Add an action item | the moderator, in their own name, for a member of the team or nobody, with a card of the same retro or none | `discuss` * |
| Delete one | the moderator | `review` (carried ones) and `discuss` * |
| Change the due date | the moderator | until the retro is finished * |
| Complete one, or open it again | every member of the team | any time, unless a review closed it (`062`) |
| Change its text, author, assignee, card or time | nobody | |
| Add, rename or delete a group, move a card | whoever takes part | `group` |
| Change or delete a card | its author | until voting starts |
| Reveal oneself as the author | the author | until the retro is finished |
| Change a finished retro | nobody | its creator can archive it |
| Change anything in an archived retro, or decide in its review | nobody | its creator can bring it back |
| Change or delete a template | who made it | while they are in the team |

\* **On its way:** also during the first 15 seconds of the next phase, like cards when writing ends
(section 15). `phase_started_at` comes from the clock of the application, hence 5 seconds of
tolerance. Moving cards has no such time: the others are voting already.

- Four guards, which only look at requests of the API, as in section 12. Reviews, foreign keys and the
  SQL editor still reach closed retros: a review carries over the actions of a finished retro, and
  an administrator can correct anything by hand.
- The guards compare the whole row, so **a new column of `action_items`, `retro_groups` or a finished
  retro can only be changed by an administrator until a migration allows it**.
- The phase is asked when a request holds its row, so one that waited for another change does not
  slip through with an old answer. A request that is being saved in the same moment as the phase
  change still counts.
- A refusal because the retro has moved on carries `HINT 'phase'`. The application then shows the message
  of the database (`src/lib/refusal.ts`), and what is saved instead of what was tried.
- `dissolve_group_if_empty()` still tidies up a group of one card while people vote and discuss, which
  changes no result. In a finished or archived retro it does nothing.
- Rows from before that do not follow the rules stay as they are.
- A template of somebody who left stays usable. Only an administrator can change or delete it.

### Order

0. Run `supabase/checks/990_activity.sql` twice, five minutes apart. Both have to say `QUIET`.
1. Run `supabase/checks/986_closed_retros_preflight.sql`. Go on only if `Q-00` says `GO`.
2. Apply `075` as a whole. It works with the application from before it. It waits at most 5 seconds
   for a change that is being saved; after a lock timeout nothing was changed: run it again.
3. Run the preflight again (`IN PLACE`) and the readiness check. Stop on a required `FAIL` and on a
   required `UNKNOWN`.
4. Release the application. It only adds the clearer messages.

| `Q-00` | Meaning |
|---|---|
| `GO` | `075` is not there, and everything it needs is as the migrations create it. |
| `WAIT` | Somebody is saving (`Q-03`). Run it again. |
| `STOP` | A rule, trigger or function is different (`Q-01`) or unknown (`Q-02`), or the time zone is not UTC (`Q-04`). `details` names it. |
| `IN PLACE` | `075` is there completely. |
| `UNDONE` | `rollback_075` was run. `075` can be applied again. |

`I-01` to `I-06` are for information.

**After `075`** the preflight `987` says `STOP`: it does not know the new guards. **Do not run `074` again**:
it would bring back its version of `dissolve_group_if_empty()`. If that happened, run `075` again.

To undo it, run `supabase/operations/rollback_075_closed_retros.sql`. Both versions of the application work
with it. Closed retros can then be changed through the API again, and what is changed or deleted that way
is lost. The rule for templates stays. Undo `075` before `074` or anything earlier.

## 18. Mood check-in, card designs, reactions and polls (`076`–`080`)

| Migration | What people can do | What is kept |
|---|---|---|
| `076` | say in the lobby how the sprint felt, one of eight, or skip it | while the lobby is open: one answer per person, for less than 24 hours. When it closes: only the totals |
| `077` | give their own card one of eight designs | `retro_cards.theme` |
| `078` | react to a card once writing is over, up to 5 different of 22 reactions | who used which reaction on which card |
| `079` | answer a poll of the moderator, 2 to 6 options, one poll at a time | while it is open: one answer per person, for less than 24 hours. When it closes: only the totals |
| `080` | nothing new: a page reads the check-in, the polls and the reactions in one request (`playful_state()`), and learns which of them this database has (`playful_offers()`) | nothing |

Live reactions, which float over the screen, are not in the database (`realtime-access.md`).

**Who learns what.** The API roles have no right on the new tables. They only call functions, which
find out themselves who asks:

- Everybody in the retro learns how many answered, and their own answer. Nobody learns whose the others
  are, the moderator neither.
- The totals of a check-in or a poll appear **once, when it closes, and only from 3 answers on**. A total
  that changes while people answer would tell what the last one said. At closing the single answers are
  deleted, so that nobody can look them up later, an administrator neither. With fewer than 3 answers only
  their number is kept.
- The design of a card is hidden like its text: during review and writing `board_cards_themed()` gives it only
  to the author, together with the text of `board_cards()`, and the table and the change feed do not give it to anybody.
- Reactions on cards are readable as totals, and only in the phases in which the texts are.

**How long single answers are kept.** Until the lobby or the poll closes, and never for 24 hours. Every
answer carries `expires_at`: the full hour in which it was given plus 23 hours. (Not the exact time: with who
was online it would tell who answered what.) So an answer counts for 22 to 23 hours. From then on no read and no
total has it, whether it is deleted already or not, and the person can answer again. Another answer starts a new
period, the same answer again does not.

Two jobs of `pg_cron`, `delete-expired-moods` and `delete-expired-poll-answers`, delete such answers **at every full hour (UTC)**.
They need no open page and no application. An answer that ends at 10:00 is deleted by the run of 10:00, at most 23 hours
after it was given; if a run is missed, by the next one, within 24 hours. If `pg_cron` stands still for longer, answers
stay in the table until it runs again, but still count for nothing. The jobs pass over an answer that somebody
is changing at that moment and never wait. Totals that were kept before, and polls themselves, are not touched. A poll
without answers stays open until somebody closes it. A backup made before a deletion still has the answers.

Look at the last runs, or run one by hand:

```sql
SELECT j.jobname, d.status, d.return_message, d.start_time FROM cron.job j JOIN cron.job_run_details d USING (jobid)
WHERE j.jobname LIKE 'delete-expired-%' ORDER BY d.start_time DESC LIMIT 6;
SELECT public.delete_expired_moods(), public.delete_expired_poll_answers();
```

`pg_cron` keeps a row for each run in `cron.job_run_details` and never deletes them: 48 a day for these two.

**What it cannot do.** With 3 or 4 answers people can still conclude something: if all answers are the
same, everybody knows them, and two who tell each other theirs know the third. Reactions on cards have
no lower limit: whoever watches a total while somebody clicks may guess who it was. An
administrator can read answers in the database until they are deleted, and who reacted
as long as the retro exists.

**Rules the database keeps.** The check-in can be answered only in the lobby. A card changes its design
only through its author, until voting starts. Polls are started and closed by the moderator of that moment, also after a hand-over,
and never change the phase. An open poll closes with the retro. Finished and archived retros take nothing
more. A refusal carries a `HINT` (`open`, `limit`, `phase`, `moderator`).

### Order

1. Run `supabase/checks/985_engagement_preflight.sql`. Do not go on with a `STOP`.
2. Apply `076`, `077`, `078`, `079`, `080`, one after the other. All need `074`, `077` also `070`
   and `075`; otherwise each stands alone. `080` gives what is there: without `078`, for example, everything but the
   reactions. Each works with the application from before it and waits at most
   5 seconds for a change that is being saved; after a lock timeout nothing was changed: run it again.
3. Run the preflight again and the readiness check. Stop on a required `FAIL`.
4. Release the application. Without a migration it hides the part that belongs to it, without `080` all of them.

**Nothing here replaces a function of an earlier migration.** `board_cards()` stays the one of `074`:
`board_cards_themed()` calls it and adds the design, so the rule for the texts exists once. That is why
`074` and `075` can be run again at any time, before or after `076` to `080`. (`074` always together with
`075` after it, because `075` replaces `dissolve_group_if_empty()`; that was so before.) A later migration
that changes `board_cards()` without changing its columns is followed by `board_cards_themed()` at once.
`supabase/tests/engagement-rollout.test.ts` runs these orders. Deleting an account takes the single
answers and reactions of the person along (`ON DELETE CASCADE`); totals stay, they name nobody.

### Undoing it

First the application, then `rollback_080`, `rollback_079`, `rollback_078`, `rollback_077`, `rollback_076` in
`supabase/operations/`, as many as needed. Each says at its beginning how to save what it deletes.
`rollback_076` and `rollback_079` also remove their job; `pg_cron` stays, because `072` uses it.
**They delete** the polls, the reactions, the designs of the cards, and the totals of the check-ins; cards, votes, groups and
actions stay. Usually it is enough to undo the application: the old one works with the new database.

## 19. A team with retros stays (`081`)

Before `081`, deleting a team deleted all its retros, with every card, vote, group and action of everybody,
also while a retro was running (`retros.team_id` was `ON DELETE CASCADE`). No page offers to delete a team, but
where the rule "Owners can delete teams" exists, one request of the owner to the API was enough. No migration
creates that rule; a database that was changed by hand can have it.

| Who deletes a team | with a retro, in any phase, finished or archived | without a retro |
|---|---|---|
| its owner, where the rule exists | refused | deleted, with its members, invitations, templates and settings, as before |
| its owner, where it does not | nothing happens, as before | nothing happens, as before |
| anybody else through the API | nothing happens | nothing happens |
| an administrator, `service_role` | refused | deleted, as before |

- **The foreign key refuses**, with `ON DELETE RESTRICT` (error `23503`, `retros_team_id_fkey`). So it is
  the same for everybody, and it holds while a retro is being created: creating one locks its team, so
  one of the two waits for the other. Either the retro is saved and the team stays, or the team is gone and
  the retro is refused. A rule that looks for retros could not do this: it does not see a retro that is not saved yet.
- A retro cannot be moved to another team or to none first (`062`), and no rule lets anybody delete a retro
  through the API. The readiness check watches both (`POL-16` for the second).
- **`081` changes nobody's permissions.** Row level security is on, so without a rule for deleting nobody can
  delete a team through the API. Creating the rule where it is missing would give owners a new right; so `081`
  leaves it as it is, there or not there, and so does undoing it. `createTeam()` uses the right to remove its new team
  if adding the owner as a member fails: that works where the rule exists; elsewhere such a team stays, empty, as before.
- **Accounts.** An account that owns a team, or took part in a retro, could not be deleted before (`teams.owner_id`
  and others have no `ON DELETE`), and cannot be now. Should that change one day, a team with a retro
  still stops it. Who owns a team is changed only by an administrator; the rules follow the new owner.
- Retros without a team are not concerned.

To remove a team with its retros on purpose, an administrator deletes its retros first, in the SQL editor, after a backup.

### Order

1. Run `supabase/checks/984_team_deletion_preflight.sql`. Go on only if `Q-00` says `GO`. Keep the numbers `N-01` to `N-12`.
   It needs a database with `075`. Of `076` to `080` everything may be there or nothing (`details` says which).
2. Apply `081` as a whole. It is one transaction: for others there is only before and after, never a moment
   without a foreign key. It waits less than a second for requests that are being saved. After a lock timeout
   (`55P03`) nothing was changed: run it again. It also stops, with a text that begins with "Nothing was changed",
   when something is not as it expects.
3. Run the preflight again (`IN PLACE`, the same numbers) and the readiness check (`FK-04` and `POL-16` PASS).

The application needs no release; the one from before `081` and the one after it are the same.

| `Q-00` | Meaning |
|---|---|
| `GO` | Everything is as the migrations create it, with or without the rule for owners (`details` says which). `081` can run, also again after `rollback_081`. |
| `WAIT` | Somebody is saving (`Q-05`). Run it again. |
| `STOP` | A rule, trigger or foreign key is different (`Q-01`) or unknown (`Q-02`), a retro points to no team (`Q-03`), or this role cannot change the tables (`Q-04`). `details` names it. |
| `IN PLACE` | `081` is there completely. |

### Undoing it

Run `supabase/operations/rollback_081_team_deletion.sql`. It restores exactly what was there before `081`, and so
**opens the old gap again** where the rule for owners exists. The file says how to take that right away first, for
the time being, and how to give it back. `081` can be applied again at any time. No data is changed in either direction.

## 20. Looking back leaves no trace (`083`)

The page made every member of the team a participant of any retro they opened for the first time, also of one
that ended long ago. So the list of who took part, and the number of participants on the health page, grew by
looking. It could not do otherwise: groups, votes and the results of moods, polls and reactions were only given
to people with an entry.

"Closed" means the same as in section 17: the phase is `summary`, or the retro is archived.

| Who | Running retro | Closed retro |
|---|---|---|
| Took part | as before | as before |
| In the team, did not take part | becomes a participant by opening it, as before | sees it as participants do; no entry, no vote, no change. Completing an action of a finished retro stays possible for the whole team (section 17) |
| Comes with an invitation | joins the team and takes part | joins the team, does not take part |
| Not in the team, or left it | nothing | nothing |

- The database decides, not only the page: `guard_new_participant` leaves out a new entry of a closed retro,
  whichever way the request comes, without an error. Requests from before the release therefore go on.
- Whoever joins at the moment a retro ends, and the change that ends it, wait for each other.
- Nobody sees more than before. Until now, opening the retro was enough to see all of it.
- The SQL editor and a restored backup are not affected: they are no requests of a person.
- **Entries that came from looking stay.** Nothing tells them from people who took part without writing or voting.

Order: **first the migration, then the application.** The application from before `083` works with it. The new
one without it shows members who did not take part a closed retro without groups, votes and results.

1. Backup, then the readiness check (section 5).
2. Apply `083` as a whole. It is one transaction. It waits up to 5 seconds for entries that are being saved; if
   that is not enough it stops, changes nothing, and can be run again.
3. The readiness check again: `FN-31`, `FN-45`, `FN-49`, `FN-51`, `FN-60`, `FN-64`, `FN-65`, `TRG-21` and `POL-07` pass.
4. Release the application.

To undo it: the application first, then `supabase/operations/rollback_083_looking_back.sql`. After one of `074`,
`076`, `078`, `079` or `080` was run again, run `083` again as well.

## 21. Card looks, "Same here", secret votes and volunteers (`086`–`088`)

| Migration | What people can do | What is kept |
|---|---|---|
| `086` | give their own card a text effect, a sticker and the label "Unpopular opinion"; say "Same here!" on a card that is discussed; show their own name on a card for the length of the discussion | `retro_cards.effect`, `sticker`, `kind`; who said "Same here" in `retro_card_same`, the totals on the card; the name in `shown_author` until the phase ends |
| `087` | vote without seeing the votes of others. The end of voting sets the first topic | nothing new |
| `088` | take an open action that nobody has | `action_items.assigned_to_user_id`, as before |

**Who learns what.**

- A look is hidden like the text of its card: during review and writing `board_cards_styled()` gives it only to the author.
  Neither the table nor the change feed gives it to anybody.
- "Same here" is readable as a total and as one's own part in it, never as a list of people. Whoever watches a total while
  somebody clicks may guess who it was; with two people in the room there is nothing to guess.
- `shown_author` is set only by the author, only on a card that is being discussed, and only for the visit of the discussion
  that the author saw. Leaving the phase takes it off, also when the moderator goes back. It never reaches the summary
  or a file. `author_revealed` is something else: for good, and unchanged.
- While a retro votes, everybody reads only their own votes, the moderator too. When it discusses, and afterwards, all of
  them are readable as before. The change feed asks the same rule for a new vote. For a vote that is taken back it cannot ask
  (Supabase Realtime): subscribers learn the id of the vote, which says neither the card nor the person.

**The end of voting.** The request that moves the retro on waits for votes that are being saved and refuses later ones (`068`).
`087` counts exactly those and writes the topic with the most votes into `current_discussion_card_id`, in the same transaction.
Equal totals: groups first, then the older one, then the id. `src/lib/topics.ts` orders the same way, so every page shows the same.

### Order

1. Release the application first. It works without the three migrations and hides what belongs to them. The other way round
   pages of the old application that stay open over the end of a voting show wrong totals until they are loaded again.
2. Run `supabase/checks/975_card_moments_preflight.sql`. Do not go on with a `STOP`. `H-05` should say that no retro is voting.
3. Apply `086`, `087`, `088`, one after the other. Each is one transaction and waits at most 5 seconds; after a lock timeout
   nothing was changed: run it again. `087` and `088` do not need `086`.
4. Run the preflight again and the readiness check. Stop on a required `FAIL`.

After running `077` or `080` again, run `086` again: it narrows a right that `077` gives, and adds to `playful_offers()`.

### Undoing it

`rollback_088`, `rollback_087`, `rollback_086` in `supabase/operations/`, as many as needed, each alone. The application may
stay. `rollback_087` makes the votes readable for everybody again while a retro votes. **`rollback_086` deletes** the
looks, everything said with "Same here" and the names shown at that moment; it says at its beginning how to save them first.
Cards, votes, groups and actions stay.


## 22. The lobby's stories and the rocket (`089`, `090`)

| Migration | What people see | What is kept |
|---|---|---|
| `089` | while a retro is written, a rocket that is built by the number of **people** who wrote a card | `retro_builds`: how many people took part when writing began, and the step reached (0 to 4) |
| `090` | in the lobby: one word for the sprint out of twelve, and up to three things from the team's last retro | `retro_words`: one row per person until the retro starts, 24 hours at most; the totals in `retros.words`. Nothing for the last retro: it is read when somebody asks |

**Who learns what.**

- The rocket: nobody can read `retro_builds`. `playful_state()` gives the step to people who take part, and so does `build_step`, a
  computed column of `retros` that pages ask for in their regular read of the row (every 10 seconds, no request of its own). Others
  in the team can read the row and get nothing in that column; realtime does not deliver it. There is a step only while the retro is
  written, only if at least five people took part when it began, and never a step before three people wrote. Several cards of one
  person count once. A step never goes back. It says neither who wrote nor how many.
- One word: `retro_words` cannot be read by anybody through the API; `my_word()` gives people their own. The totals can be read
  by everybody who can read the retro. The page therefore says "not who chose what" and does not promise anonymity: in a small
  room a total that grows while somebody clicks can be guessed. The first choice counts, also from two windows. When the retro
  leaves the lobby the single choices are deleted and only the totals stay.
- `retros.words` is written by a trigger that counts again whatever a request says; a moderator cannot set it.
- The last retro: `team_recap()` chooses the last finished retro of the team that is not archived, and says nothing unless
  the person may read exactly that one (`may_see_retro()`). Topics need votes and at most two of them may share the first place.
  Texts are cut at 120 characters. No names.

Neither trigger can stop a card or a phase move: they answer an error with a warning.

### Order

1. Release the application first: it hides both until the database offers them.
2. Run `supabase/checks/974_lobby_and_build_preflight.sql`. Do not go on with a `STOP`.
3. Apply `089`, then `090`. Each is one transaction and waits at most 5 seconds; after a lock timeout nothing was changed.
4. Run the preflight again and the readiness check. Stop on a required `FAIL`.

`090` contains `playful_offers()` and `playful_state()` as a whole. **After running `080`, `083` or `086` again, run `090` again**;
the readiness check says so (`FN-60`, `FN-61`). `090` needs `074`, `080` and `083` and works without `086` to `088`. `089` needs
only `074`, but nothing shows its step before `090`.

`delete-expired-words` runs every hour with `pg_cron`, for retros that never start. Without `pg_cron`, `090` refuses and changes
nothing. A choice whose time has passed is not given out or counted any more, even before the job has deleted it.

### Undoing it

`rollback_090`, then `rollback_089`, in `supabase/operations/`. The application may stay. They delete the words, their totals and
the steps of the rockets. Retros, cards and actions stay.
