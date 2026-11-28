-- Run once in Supabase → SQL Editor, after class_schedules.sql,
-- user_progress.sql and pending_level_access.sql. Safe to re-run.
-- The daily Notion sync (src/lib/notion-sync-store.ts) reads Klassen
-- Datenbank, Schedule DB, Lehrer DB and Buchhaltung, then writes class
-- schedules and learner/teacher access here.
-- No anon/authenticated policies: only the service role (server) can read/write.

-- "notion" marks a class the sync owns. The admin schedule editor is
-- read-only for those rows. Null: entered by hand.
alter table public.class_schedules
  add column if not exists source text;

-- Two rows:
--   'last_run' – the report shown on the admin Classes page.
--   'rosters'  – paid emails per Notion class page from the last successful
--                run, so a student who drops off a page loses that level.
create table if not exists public.notion_sync_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.notion_sync_state enable row level security;

-- Every account change of one sync in a single call. Each element:
--   { user_id, level_access?, class_name?, set_class?, teacher?, teacher_classes? }
-- Missing fields leave the column alone; set_class = true writes class_name
-- (null clears it). Returns how many rows were updated.
create or replace function public.notion_apply_access(p_changes jsonb)
returns integer
language sql
security definer
set search_path = public
as $$
  with input as (
    select *
    from jsonb_to_recordset(p_changes) as x(
      user_id text,
      level_access text[],
      class_name text,
      set_class boolean,
      teacher boolean,
      teacher_classes text[]
    )
  ),
  updated as (
    update public.user_progress u
    set
      level_access = coalesce(i.level_access, u.level_access),
      class_name = case when coalesce(i.set_class, false) then i.class_name else u.class_name end,
      teacher = coalesce(i.teacher, u.teacher),
      teacher_classes = coalesce(i.teacher_classes, u.teacher_classes)
    from input i
    where u.user_id = i.user_id
    returning 1
  )
  select count(*)::integer from updated;
$$;

revoke all on function public.notion_apply_access(jsonb) from public, anon, authenticated;
grant execute on function public.notion_apply_access(jsonb) to service_role;
