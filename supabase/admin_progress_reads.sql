-- Run once in Supabase → SQL Editor (free project is fine).
-- Overview totals, summed in Postgres so the admin dashboard reads one row
-- per learner instead of every award and listening run in the range.
-- Until this is applied, the app adds those rows up itself.

-- Listening, study, duels, lesson jumps, grammar world and quest claims.
-- create or replace only: re-running this does not drop tables or award rows.

create or replace function public.admin_range_xp_by_user(p_from text, p_to text)
returns table (user_id text, xp bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select awards.user_id, sum(awards.xp)::bigint
  from (
    select user_id, xp
    from public.xp_awards
    where day_key >= p_from and day_key <= p_to
    union all
    select user_id, xp
    from public.study_xp_awards
    where day_key >= p_from and day_key <= p_to
    union all
    select user_id, xp
    from public.duel_xp_awards
    where day_key >= p_from and day_key <= p_to
    union all
    select user_id, xp
    from public.lesson_jump_awards
    where day_key >= p_from and day_key <= p_to
    union all
    select user_id, xp
    from public.grammar_world_awards
    where day_key >= p_from and day_key <= p_to
    union all
    select user_id, xp
    from public.quest_claims
    where day_key >= p_from and day_key <= p_to
  ) as awards
  group by awards.user_id;
$$;

create or replace function public.admin_study_part_counts(p_from text, p_to text)
returns table (user_id text, parts bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select user_id, count(*)::bigint
  from public.study_xp_awards
  where day_key >= p_from and day_key <= p_to
  group by user_id;
$$;

create or replace function public.admin_practice_part_counts(
  p_from timestamptz,
  p_to timestamptz
)
returns table (user_id text, parts bigint, passed bigint, runs bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select
    user_id,
    count(*)::bigint,
    count(*) filter (where outcome = 'success')::bigint,
    count(*) filter (
      where outcome = 'success' and part_number = part_count
    )::bigint
  from public.listening_runs
  where created_at >= p_from and created_at < p_to
  group by user_id;
$$;

-- Activity → Continuation. One JSON document per call, read about once a day:
--   learners: one array per student who holds a course level:
--     [name, class_name, level_access, last course lesson_key, last part at,
--      distinct parts finished in that level, practice days as YYYYMMDD]
--   reached: lesson_key → students who ended at least one part there.
-- p_levels are the course level slugs. Staff, teachers, deleted accounts,
-- p_admin_emails and students without a course level (free trials) are left out.
-- An ended practice part counts as use even when it was failed; only passed
-- ones count as finished.
create or replace function public.admin_continuation_source(
  p_levels text[],
  p_admin_emails text[]
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with learners as materialized (
    select
      u.user_id,
      u.name,
      u.class_name,
      u.level_access,
      u.data -> 'practiceDates' as practice_dates
    from public.user_progress u
    where u.deleted_at is null
      and not u.staff
      and not u.teacher
      and u.level_access && p_levels
      and not (lower(btrim(coalesce(u.email, ''))) = any (p_admin_emails))
  ),
  events as materialized (
    select s.user_id, s.lesson_key, split_part(s.lesson_key, '/', 1) as level,
      'study' as kind, s.part_number, s.created_at, true as finished
    from public.study_xp_awards s
    join learners l on l.user_id = s.user_id
    union all
    select r.user_id, r.lesson_key, split_part(r.lesson_key, '/', 1),
      'practice', r.part_number, r.created_at, r.outcome = 'success'
    from public.listening_runs r
    join learners l on l.user_id = r.user_id
  ),
  last_any as materialized (
    select user_id, max(created_at) as last_at
    from events
    group by user_id
  ),
  -- Every level of every student in one pass. Joining events back to the last
  -- level instead makes Postgres rescan them per student.
  by_level as (
    select
      user_id,
      max(created_at) as last_at,
      (array_agg(lesson_key order by created_at desc, lesson_key desc))[1] as lesson_key,
      count(distinct (lesson_key, kind, part_number)) filter (where finished) as parts
    from events
    where level = any (p_levels)
    group by user_id, level
  ),
  last_course as materialized (
    select distinct on (user_id) user_id, lesson_key, parts
    from by_level
    order by user_id, last_at desc, lesson_key desc
  ),
  reached as (
    select lesson_key, count(distinct user_id) as students
    from events
    where level = any (p_levels)
    group by lesson_key
  )
  select jsonb_build_object(
    'learners', coalesce((
      select jsonb_agg(jsonb_build_array(
        l.name,
        l.class_name,
        l.level_access,
        c.lesson_key,
        a.last_at,
        coalesce(c.parts, 0),
        coalesce((
          select jsonb_agg(replace(day, '-', '')::int)
          from jsonb_array_elements_text(
            case when jsonb_typeof(l.practice_dates) = 'array' then l.practice_dates else '[]'::jsonb end
          ) as day
          where day ~ '^\d{4}-\d{2}-\d{2}$'
        ), '[]'::jsonb)
      ))
      from learners l
      left join last_any a on a.user_id = l.user_id
      left join last_course c on c.user_id = l.user_id
    ), '[]'::jsonb),
    'reached', coalesce((select jsonb_object_agg(lesson_key, students) from reached), '{}'::jsonb)
  );
$$;

revoke all on function public.admin_continuation_source(text[], text[]) from public, anon, authenticated;
grant execute on function public.admin_continuation_source(text[], text[]) to service_role;

revoke all on function public.admin_range_xp_by_user(text, text) from public, anon, authenticated;
revoke all on function public.admin_study_part_counts(text, text) from public, anon, authenticated;
revoke all on function public.admin_practice_part_counts(timestamptz, timestamptz) from public, anon, authenticated;

grant execute on function public.admin_range_xp_by_user(text, text) to service_role;
grant execute on function public.admin_study_part_counts(text, text) to service_role;
grant execute on function public.admin_practice_part_counts(timestamptz, timestamptz) to service_role;
