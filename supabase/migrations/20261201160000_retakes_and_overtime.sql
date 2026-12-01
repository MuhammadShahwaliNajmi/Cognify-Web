-- Retakes and resubmissions, and late hand-ins after a timed assessment's clock runs out.
--
-- assignments.retakes: for a timed assessment, how many extra attempts the student may
-- start themselves (null = 0); for an assignment, how many times work may be handed in
-- again after the first (null = as often as they like until it's marked).
alter table public.assignments add column retakes smallint check (retakes between 0 and 10);
alter table public.assessment_attempts add column attempt_no smallint not null default 1;
alter table public.submissions add column hand_ins smallint not null default 1;

-- timed: one hand-in per attempt, any time after starting (after the clock it counts as late)
create or replace function private.can_submit(p_assignment bigint)
returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when a.time_limit_min is null then true
    else exists (
      select 1 from public.assessment_attempts t
      where t.assignment_id = a.id and t.member_id = private.member_id()
    ) and not exists (
      select 1 from public.submissions s
      where s.assignment_id = a.id and s.member_id = private.member_id()
    )
  end
  from public.assignments a
  where a.id = p_assignment
$$;

-- camera/screen stills: while the attempt is open (not handed in), for up to 3 hours after the clock
create or replace function private.attempt_live(p_assignment bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select not private.is_parent() and exists (
    select 1 from public.assessment_attempts t
    where t.assignment_id = p_assignment
      and t.member_id = private.member_id()
      and now() <= t.ends_at + interval '3 hours'
  ) and not exists (
    select 1 from public.submissions s
    where s.assignment_id = p_assignment and s.member_id = private.member_id()
  )
$$;

-- assignments: count hand-ins and stop when the teacher's limit is reached
create or replace function private.count_hand_ins()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_retakes smallint;
begin
  if new.drive_file_id is not distinct from old.drive_file_id
     and new.answer_text is not distinct from old.answer_text
     and new.file_name is not distinct from old.file_name then
    return new;
  end if;
  select retakes into v_retakes from public.assignments where id = new.assignment_id;
  if v_retakes is not null and old.hand_ins > v_retakes then
    raise exception 'No more resubmissions are allowed for this assignment.';
  end if;
  new.hand_ins := old.hand_ins + 1;
  return new;
end $$;
revoke all on function private.count_hand_ins() from public;
create trigger count_hand_ins
  before update on public.submissions
  for each row execute function private.count_hand_ins();

-- student: start one of the retakes the teacher allowed (the last answer is replaced)
create or replace function public.retake_assessment(p_assignment bigint)
returns timestamptz language plpgsql security definer set search_path to '' as $function$
declare
  me bigint := private.member_id();
  a public.assignments;
  t public.assessment_attempts;
begin
  if private.is_parent() then raise exception 'Parents can view this but not change it.'; end if;
  select * into a from public.assignments
  where id = p_assignment and cohort_id = private.cohort_id() and time_limit_min is not null;
  if not found or me is null then raise exception 'Assessment not found'; end if;
  select * into t from public.assessment_attempts where assignment_id = a.id and member_id = me for update;
  if not found then raise exception 'Start the assessment first'; end if;
  if t.attempt_no >= 1 + coalesce(a.retakes, 0) then raise exception 'No retakes left for this assessment.'; end if;
  if exists (select 1 from public.submissions s join public.feedback f on f.submission_id = s.id
             where s.assignment_id = a.id and s.member_id = me) then
    raise exception 'This attempt has been marked. Ask your teacher about a retake.';
  end if;
  if now() < t.ends_at and not exists (select 1 from public.submissions where assignment_id = a.id and member_id = me) then
    raise exception 'Finish this attempt first.';
  end if;

  delete from public.submissions where assignment_id = a.id and member_id = me;
  delete from public.proctor_events where assignment_id = a.id and member_id = me;
  update public.assessment_attempts
  set started_at = now(), ends_at = now() + make_interval(mins => a.time_limit_min),
      attempt_no = t.attempt_no + 1, drive_folder_id = null
  where assignment_id = a.id and member_id = me
  returning ends_at into t.ends_at;
  return t.ends_at;
end $function$;
revoke all on function public.retake_assessment(bigint) from public, anon;
grant execute on function public.retake_assessment(bigint) to authenticated;

-- teacher email: a timed hand-in is late if started after the start-by time (first attempt)
-- or handed in after the clock ran out (2 minutes' grace)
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
    else coalesce((select (t.attempt_no = 1 and t.started_at > a.due_at) or new.submitted_at > t.ends_at + interval '2 minutes'
                   from public.assessment_attempts t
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

-- the portal needs the new columns
do $$
declare d text := pg_get_functiondef('public.portal_snapshot'::regproc);
begin
  d := replace(d, 'proctor_camera, proctor_screen,', 'proctor_camera, proctor_screen, retakes,');
  d := replace(d, 'select assignment_id, member_id, started_at, ends_at from public.assessment_attempts',
                  'select assignment_id, member_id, started_at, ends_at, attempt_no from public.assessment_attempts');
  d := replace(d, 's.answer_text, s.note, s.submitted_at,', 's.answer_text, s.note, s.submitted_at, s.hand_ins,');
  if position('retakes' in d) = 0 or position('attempt_no' in d) = 0 or position('hand_ins' in d) = 0 then
    raise exception 'portal_snapshot not patched';
  end if;
  execute d;
end $$;
