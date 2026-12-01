-- Submitting a timed assessment ends it: the clock stops at the hand-in and the
-- answer can't be changed or handed in again (a teacher's "Allow retake" clears both).

-- only one hand-in for a timed assessment, inside the attempt (+2 min grace)
create or replace function private.can_submit(p_assignment bigint)
returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when a.time_limit_min is null then true
    else exists (
      select 1 from public.assessment_attempts t
      where t.assignment_id = a.id
        and t.member_id = private.member_id()
        and now() <= t.ends_at + interval '2 minutes'
    ) and not exists (
      select 1 from public.submissions s
      where s.assignment_id = a.id and s.member_id = private.member_id()
    )
  end
  from public.assignments a
  where a.id = p_assignment
$$;

-- the clock stops when the work comes in
create or replace function private.finish_attempt()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.assessment_attempts t
  set ends_at = least(t.ends_at, now())
  where t.assignment_id = new.assignment_id and t.member_id = new.member_id;
  return null;
end $$;
revoke all on function private.finish_attempt() from public;

create trigger finish_attempt
  after insert on public.submissions
  for each row execute function private.finish_attempt();
