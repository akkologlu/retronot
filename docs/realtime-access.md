# Migrations 063 and 064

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
