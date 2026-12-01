-- Proctored assessments: the teacher can require the student's camera and/or a
-- share of their whole screen while a timed assessment runs. The browser keeps
-- both on, takes a still from each every so often, and logs when the student
-- leaves the page or turns either off. Teachers review it on the attempt.
alter table public.assignments
  add column proctor_camera boolean not null default false,
  add column proctor_screen boolean not null default false;

-- true while the signed-in student's attempt is running (plus the 2-minute grace)
create or replace function private.attempt_live(p_assignment bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select not private.is_parent() and exists (
    select 1 from public.assessment_attempts t
    where t.assignment_id = p_assignment
      and t.member_id = private.member_id()
      and now() <= t.ends_at + interval '2 minutes'
  )
$$;
revoke all on function private.attempt_live(bigint) from public;
grant execute on function private.attempt_live(bigint) to authenticated;

create table public.proctor_events (
  id bigint generated always as identity primary key,
  assignment_id bigint not null references public.assignments (id) on delete cascade,
  member_id bigint not null references public.members (id) on delete cascade,
  at timestamptz not null default now(),
  -- camera / screen: a still (path in the "proctoring" bucket); the rest are events
  kind text not null check (kind in ('camera', 'screen', 'camera_on', 'camera_off', 'screen_on', 'screen_off', 'left', 'back')),
  path text check (path is null or length(path) <= 300)
);
create index proctor_events_attempt_idx on public.proctor_events (assignment_id, member_id, at);
create index proctor_events_member_id_idx on public.proctor_events (member_id);
alter table public.proctor_events enable row level security;
grant select, insert, delete on public.proctor_events to authenticated;

create policy "students log own live attempt" on public.proctor_events
  for insert to authenticated
  with check (member_id = (select private.member_id()) and private.attempt_live(assignment_id) and at > now() - interval '1 minute');

create policy "teachers read own students proctoring" on public.proctor_events
  for select to authenticated
  using (assignment_id in (select a.id from public.assignments a where a.cohort_id = any((select private.taught_cohorts())::bigint[])));

create policy "teachers clear own students proctoring" on public.proctor_events
  for delete to authenticated
  using (assignment_id in (select a.id from public.assignments a where a.cohort_id = any((select private.taught_cohorts())::bigint[])));

-- stills: <assignment_id>/<member_id>/<time>-camera.jpg; students write only
-- during their own attempt and can never read them back; teachers read and clear
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proctoring', 'proctoring', false, 2097152, array['image/jpeg', 'image/webp']);

create policy "students upload own proctoring stills" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'proctoring'
    and (storage.foldername(name))[2] = (select private.member_id())::text
    and private.attempt_live(case when (storage.foldername(name))[1] ~ '^\d+$' then ((storage.foldername(name))[1])::bigint end)
  );

create policy "teachers read own students proctoring stills" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'proctoring'
    and private.teaches_assignment(case when (storage.foldername(name))[1] ~ '^\d+$' then ((storage.foldername(name))[1])::bigint end)
  );

create policy "teachers clear own students proctoring stills" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'proctoring'
    and private.teaches_assignment(case when (storage.foldername(name))[1] ~ '^\d+$' then ((storage.foldername(name))[1])::bigint end)
  );

-- the portal needs the two settings on every assignment
do $$
declare d text := pg_get_functiondef('public.portal_snapshot'::regproc);
begin
  d := replace(d, 'max_marks, time_limit_min, grading,', 'max_marks, time_limit_min, grading, proctor_camera, proctor_screen,');
  if position('proctor_camera' in d) = 0 then raise exception 'portal_snapshot not patched'; end if;
  execute d;
end $$;
