-- Late work: a timed assessment can still be started after its start-by time (full time limit);
-- the portal labels it late. Regular assignments already accept late hand-ins.
create or replace function public.start_assessment(p_assignment bigint)
returns timestamptz language plpgsql security definer set search_path to '' as $function$
declare
  me bigint := private.member_id();
  a public.assignments;
  t public.assessment_attempts;
begin
  if private.is_parent() then raise exception 'Parents can view this but not change it.'; end if;
  select * into a from public.assignments
  where id = p_assignment and cohort_id = private.cohort_id() and time_limit_min is not null;
  if not found or me is null then
    raise exception 'Assessment not found';
  end if;

  select * into t from public.assessment_attempts where assignment_id = a.id and member_id = me;
  if found then
    return t.ends_at;
  end if;

  insert into public.assessment_attempts (assignment_id, member_id, started_at, ends_at)
  values (a.id, me, now(), now() + make_interval(mins => a.time_limit_min))
  returning * into t;
  return t.ends_at;
end $function$;

-- The teacher's "new submission" email says when work came in late.
create or replace function private.notify_submission()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare
  who text;
  a public.assignments;
  v_late boolean;
begin
  select full_name into who from public.members where id = new.member_id;
  select * into a from public.assignments where id = new.assignment_id;
  v_late := case
    when a.time_limit_min is null then new.submitted_at > a.due_at
    else coalesce((select t.started_at > a.due_at from public.assessment_attempts t
                   where t.assignment_id = a.id and t.member_id = new.member_id), false)
  end;
  perform private.email_staff(a.cohort_id,
    who || ' submitted ' || a.title || case when v_late then ' (late)' else '' end,
    case when v_late then 'Late submission' else 'New submission' end,
    who || E' handed in\n' || a.title || case when v_late then E'\nLate: it was due ' || to_char(a.due_at at time zone 'Asia/Karachi', 'Dy DD Mon, HH12:MI AM') else '' end,
    'Mark it',
    'https://cognifypk.com/portal/teacher/submissions/?open=' || new.id);
  return null;
end $function$;
