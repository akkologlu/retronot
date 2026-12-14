# Database readiness

How the RetroNot database schema is built, how to check that an existing
database matches what the application expects, and how to change it safely.

This document describes the repository as of migration 058. It contains no
project identifiers or credentials; take those from the Supabase dashboard.

## 1. Migration structure

All schema changes live in `supabase/migrations/`, numbered `001` to `058`.

| Range | Content |
|---|---|
| `001`–`028` | The original, incremental history: schema, RLS fixes, realtime setup. |
| `029_baseline.sql` | A squash of `001`–`028` into one file, for fresh databases. |
| `030`–`058` | Incremental changes applied on top of either of the above. |

`supabase/checks/` holds ad-hoc SQL snippets and the readiness check
`995_verify_production_readiness.sql`. Nothing in `checks/` is a migration.

Migrations the current application code depends on most directly:

| Migration | Provides | Used by |
|---|---|---|
| `049` | `action_items.carried_over_from` | carrying action items over (`actions/retro.ts`) |
| `050`, `051` | `retro_cards.author_revealed`, reveal and edit guards | card reveal, write phase |
| `055` | `check_retro_access`, `join_team_via_retro`, `join_team_via_invite(p_token)` | retro layout, invite page |
| `056` | policy "Team members can view cards" | team members who are not participants |
| `057` | `review` in the `retros.phase` check; moderator-only action item INSERT and DELETE policies | review phase, action items |
| `058` | `retro_presence`, `touch_participant`, `mark_participant_away`, the current `claim_moderator`, `transfer_moderator`, trigger `guard_moderator_id` | moderator heartbeat and hand-over (`lib/heartbeat.ts`, `/api/retro/[id]/away`) |

The application also depends on names that are easy to miss:

- PostgREST calls functions with **named arguments**, so argument names
  (`p_retro_id`, `p_token`, `p_group_id`, `p_new_user_id`) are part of the API.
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

- Applying every file `001`–`058` in order **fails at `029`**
  (`relation "users" already exists`). The directory therefore cannot be
  replayed as-is, for example by `supabase db reset` or `supabase db push` on
  an empty database.
- The two histories produce **different** schemas. Both pass the readiness
  check, but they are not identical. Known differences:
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
**RN-031**. Until then, do not rename, move, delete or edit existing
migrations, and do not restructure the baseline.

`src/types/supabase.ts` is maintained by hand, not generated. It lists
`action_items.owner_id`, which exists only in the incremental history.

## 3. Installing a fresh database

**Canonical sequence (until RN-031):** `029_baseline.sql`, then `030` …
`058` in order. Applied end to end in the isolated environment described
above, it passes every required check of the readiness check.

The legacy sequence `001` … `028` followed by `030` … `058` (skipping `029`)
also applies without errors, but produces a different schema (section 2);
its only required finding is a WARN for `on_group_dissolution`. Use it only
to reproduce a database that was built that way.

Steps:

1. Create the Supabase project. Supabase provides the `anon` and
   `authenticated` roles, the `auth` and `storage` schemas and the
   `supabase_realtime` publication. Do not create them yourself.
2. Make sure the `uuid-ossp` extension is enabled (`029` also runs
   `CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`).
3. Apply the canonical sequence in order, one file at a time, stopping at
   the first error. In the SQL editor, run each file as a whole.
4. Reload the API schema cache (`NOTIFY pgrst, 'reload schema';`, or restart
   the API from the dashboard).
5. Run the readiness check (section 5). `SUM-00` should be PASS.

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
  history), `LIM-01` (runtime authorization) and `LIM-02` (API schema
  cache). They explain results but never change the overall status.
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
- `HIST-01` WARN or UNKNOWN: the CLI history does not record `056`–`058`, or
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
