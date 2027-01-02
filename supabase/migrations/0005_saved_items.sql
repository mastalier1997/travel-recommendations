-- Links and notes saved with a plan (the "Links & notes" tab). Part of the plan
-- document: written by the same version-conditional save as places and route, and
-- covered by the existing "own plans" policy.
--
-- Apply BEFORE deploying the code that writes it: savePlan sends this column on every
-- save, so without it no plan change can be saved at all.
alter table plans add column saved_items jsonb not null default '[]'::jsonb;
