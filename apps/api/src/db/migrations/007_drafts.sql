-- Saving as you go.

-- Plan edits from the dashboard autosave here. Draft events apply them as soon as
-- they pass the plan checks; live events keep them until the organiser publishes.
alter table venues add column plan_draft jsonb;
alter table venues add column plan_draft_at timestamptz;

-- The new-event wizard step to resume at (0-4); null once setup is finished.
alter table venues add column setup_step int check (setup_step between 0 and 4);
