-- Adding a one-off class at a time where a cancelled class still sits failed
-- on sessions_cohort_starts_uniq. Cancelled classes keep their row (so the
-- timetable doesn't recreate them), so a new class at that time now brings the
-- cancelled one back instead. A live class at that time gets a plain message.

create or replace function public.add_session(
  p_cohort bigint,
  p_title text,
  p_strand text,
  p_unit text,
  p_start timestamptz,
  p_duration integer,
  p_meet_url text default null
)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  clash public.sessions;
  v_id bigint;
begin
  if not private.teaches(p_cohort) then
    raise exception 'Only this student''s teacher can do this' using errcode = '42501';
  end if;
  if p_duration not between 5 and 720 then
    raise exception 'Class length must be between 5 minutes and 12 hours';
  end if;

  select * into clash from public.sessions
  where cohort_id = p_cohort and starts_at = p_start
  for update;

  if found and not clash.cancelled then
    raise exception 'This student already has a class at that time';
  elsif found then
    update public.sessions
    set title = p_title,
        strand = p_strand,
        unit = nullif(btrim(coalesce(p_unit, '')), ''),
        duration_min = p_duration,
        meet_url = p_meet_url,
        cancelled = false,
        auto = false,
        reminded_at = null,
        reminded_day_at = null
    where id = clash.id
    returning id into v_id;
  else
    insert into public.sessions (cohort_id, title, strand, unit, starts_at, duration_min, meet_url)
    values (p_cohort, p_title, p_strand, nullif(btrim(coalesce(p_unit, '')), ''), p_start, p_duration, p_meet_url)
    returning id into v_id;
  end if;

  return v_id;
end $$;

revoke all on function public.add_session(bigint, text, text, text, timestamptz, integer, text) from public, anon;
grant execute on function public.add_session(bigint, text, text, text, timestamptz, integer, text) to authenticated;
