-- Several teachers per student / group class.
-- public.cohort_teachers is the list; cohorts.teacher_id stays as the main (first) teacher.

create table public.cohort_teachers (
  cohort_id bigint not null references public.cohorts(id) on delete cascade,
  teacher_id bigint not null references public.members(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (cohort_id, teacher_id)
);
create index cohort_teachers_teacher_idx on public.cohort_teachers (teacher_id);

insert into public.cohort_teachers (cohort_id, teacher_id)
select id, teacher_id from public.cohorts where teacher_id is not null;

alter table public.cohort_teachers enable row level security;
grant select on public.cohort_teachers to authenticated;
grant select on public.cohort_teachers to service_role;

-- The main teacher is always on the list (covers add_student and any direct update).
create or replace function private.keep_main_teacher()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.teacher_id is not null then
    insert into public.cohort_teachers (cohort_id, teacher_id) values (new.id, new.teacher_id)
    on conflict do nothing;
  end if;
  return null;
end $$;
create trigger keep_main_teacher after insert or update of teacher_id on public.cohorts
for each row execute function private.keep_main_teacher();

-- Only an admin changes who teaches a class (a teacher can't hand a class to someone else).
create or replace function private.guard_main_teacher()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.teacher_id is not null and new.teacher_id is distinct from old.teacher_id and not private.is_admin() then
    raise exception 'Only an admin can change a student''s teachers.';
  end if;
  return new;
end $$;
create trigger guard_main_teacher before update of teacher_id on public.cohorts
for each row execute function private.guard_main_teacher();

-- Who teaches what: the admin everything, a teacher every class they are on.
create or replace function private.taught_cohorts()
returns bigint[] language sql stable security definer set search_path to '' as $$
  select coalesce(array_agg(distinct c.id), '{}'::bigint[])
  from public.members m
  join public.cohorts c on m.is_admin
    or exists (select 1 from public.cohort_teachers ct where ct.cohort_id = c.id and ct.teacher_id = m.id)
  where m.email = private.current_email() and m.active and m.role = 'teacher';
$$;

create or replace function private.teaches(p_cohort bigint)
returns boolean language sql stable security definer set search_path to '' as $$
  select private.is_admin() or exists (
    select 1
    from public.cohort_teachers ct
    join public.members m on m.id = ct.teacher_id
    where ct.cohort_id = p_cohort and m.email = private.current_email() and m.active and m.role = 'teacher'
  )
$$;

create policy "teachers read their classes' teachers" on public.cohort_teachers
for select to authenticated
using (cohort_id = any ((select private.taught_cohorts())::bigint[]));

drop policy "teachers manage own classes" on public.cohorts;
create policy "teachers manage own classes" on public.cohorts
for all to authenticated
using (
  (select private.is_admin())
  or id = any ((select private.taught_cohorts())::bigint[])
  or (teacher_id = (select private.member_id()) and (select private.is_teacher()))
)
with check (
  (select private.is_admin())
  or id = any ((select private.taught_cohorts())::bigint[])
  or (teacher_id = (select private.member_id()) and (select private.is_teacher()))
);

-- Admin sets the whole list; the first teacher becomes the main one.
create or replace function public.set_cohort_teachers(p_cohort bigint, p_teachers bigint[])
returns void language plpgsql security definer set search_path to '' as $$
declare
  v_list bigint[];
begin
  if not private.is_admin() then
    raise exception 'Only an admin can change a student''s teachers.';
  end if;
  if not exists (select 1 from public.cohorts where id = p_cohort) then
    raise exception 'That student was not found.';
  end if;
  select coalesce(array_agg(t order by ord), '{}') into v_list
  from (
    select t, min(ord) ord from unnest(coalesce(p_teachers, '{}')) with ordinality u(t, ord)
    where exists (select 1 from public.members m where m.id = u.t and m.role = 'teacher' and m.active)
    group by t
  ) x;
  if cardinality(v_list) = 0 then
    raise exception 'Choose at least one teacher.';
  end if;
  delete from public.cohort_teachers where cohort_id = p_cohort and teacher_id <> all (v_list);
  insert into public.cohort_teachers (cohort_id, teacher_id) select p_cohort, t from unnest(v_list) t
  on conflict do nothing;
  update public.cohorts set teacher_id = v_list[1] where id = p_cohort and teacher_id is distinct from v_list[1];
end $$;
revoke all on function public.set_cohort_teachers(bigint, bigint[]) from public, anon;
grant execute on function public.set_cohort_teachers(bigint, bigint[]) to authenticated;

-- Emails to "the teacher" now go to every teacher of the class (admins when there is none).
create or replace function private.email_staff(p_cohort bigint, p_subject text, p_heading text, p_body text, p_cta text, p_url text)
returns void language sql security definer set search_path to '' as $$
  insert into public.email_outbox (to_email, to_name, subject, heading, body, cta_label, cta_url)
  select m.email, m.full_name, p_subject, p_heading, p_body, p_cta, p_url
  from public.members m
  where m.role = 'teacher' and m.active
    and (
      exists (select 1 from public.cohort_teachers ct where ct.cohort_id = p_cohort and ct.teacher_id = m.id)
      or (m.is_admin and not exists (
        select 1 from public.cohort_teachers ct join public.members t on t.id = ct.teacher_id
        where ct.cohort_id = p_cohort and t.active and t.role = 'teacher'))
    )
$$;

create or replace function private.notify_work_comment()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_title text;
  v_cohort bigint;
  v_author text;
  v_snip text := left(regexp_replace(new.body, '\s+', ' ', 'g'), 200);
  v_url text := 'https://cognifypk.com/app/?go=/comments/' || new.assignment_id || '/' || new.student_id;
begin
  select a.title, a.cohort_id into v_title, v_cohort from public.assignments a where a.id = new.assignment_id;
  select m.full_name into v_author from public.members m where m.id = new.author_id;
  if new.author_id = new.student_id then
    if exists (select 1 from public.cohort_teachers ct join public.members m on m.id = ct.teacher_id
               where ct.cohort_id = v_cohort and m.active and m.role = 'teacher') then
      perform private.email_member(m.id, 'Comment from ' || v_author || ': ' || v_title, 'New comment on ' || v_title,
        v_author || ': ' || v_snip, 'Reply', v_url)
      from public.cohort_teachers ct join public.members m on m.id = ct.teacher_id
      where ct.cohort_id = v_cohort and m.active and m.role = 'teacher';
    else
      perform private.email_member(m.id, 'Comment from ' || v_author || ': ' || v_title, 'New comment on ' || v_title,
        v_author || ': ' || v_snip, 'Reply', v_url)
      from public.members m where m.role = 'teacher' and m.is_admin and m.active;
    end if;
  else
    perform private.email_member(new.student_id, 'Your teacher commented on ' || v_title, 'New comment on ' || v_title,
      v_author || ': ' || v_snip, 'Reply', v_url);
  end if;
  return null;
end $$;

create or replace function private.teacher_weekly_summary()
returns void language plpgsql security definer set search_path to '' as $$
declare
  t record;
  v_mine bigint[];
  v_classes int;
  v_mark int;
  v_missing int;
  v_requests int;
  v_body text;
begin
  for t in select m.id, m.full_name from public.members m where m.role = 'teacher' and m.active loop
    select coalesce(array_agg(ct.cohort_id), '{}') into v_mine from public.cohort_teachers ct where ct.teacher_id = t.id;
    select count(*) into v_classes from public.sessions s join public.cohorts c on c.id = s.cohort_id
      where c.id = any (v_mine) and c.archived_at is null and not s.cancelled and s.starts_at >= now() and s.starts_at < now() + interval '7 days';
    select count(*) into v_mark from public.submissions x join public.assignments a on a.id = x.assignment_id
      where a.cohort_id = any (v_mine) and not exists (select 1 from public.feedback f where f.submission_id = x.id);
    select count(*) into v_missing from public.assignments a join public.cohorts c on c.id = a.cohort_id
      join public.members st on st.cohort_id = c.id and st.role = 'student' and st.active
      where c.id = any (v_mine) and c.archived_at is null and a.due_at < now() and a.due_at >= now() - interval '7 days'
        and not exists (select 1 from public.submissions x where x.assignment_id = a.id and x.member_id = st.id);
    select count(*) into v_requests from public.class_requests r join public.sessions s on s.id = r.session_id
      where s.cohort_id = any (v_mine) and r.status = 'pending';
    continue when v_classes + v_mark + v_missing + v_requests = 0;
    v_body := concat_ws(' · ',
      v_classes || ' class' || case when v_classes = 1 then '' else 'es' end || ' this week',
      case when v_mark > 0 then v_mark || ' hand-in' || case when v_mark = 1 then '' else 's' end || ' waiting to be marked' end,
      case when v_missing > 0 then v_missing || ' piece' || case when v_missing = 1 then '' else 's' end || ' of work missing from last week' end,
      case when v_requests > 0 then v_requests || ' class request' || case when v_requests = 1 then '' else 's' end || ' to answer' end);
    perform private.email_member(t.id, 'Your week at Concept Lab', 'Your week', v_body, 'Open the app', 'https://cognifypk.com/app/?go=/t');
  end loop;
end $$;

create or replace function public.calendar_feed(p_token text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare m record; v_cohorts bigint[];
begin
  select mb.* into m from private.calendar_tokens t join public.members mb on mb.id = t.member_id where t.token = p_token and mb.active;
  if m.id is null then return null; end if;
  if m.role = 'student' then
    v_cohorts := array[m.cohort_id];
  else
    select coalesce(array_agg(c.id), '{}') into v_cohorts from public.cohorts c
    join public.cohort_teachers ct on ct.cohort_id = c.id and ct.teacher_id = m.id
    where c.archived_at is null;
  end if;
  return jsonb_build_object(
    'name', m.full_name,
    'role', m.role,
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'unit', s.unit, 'start', s.starts_at, 'minutes', s.duration_min,
        'meet', coalesce(s.meet_url, c.meet_url), 'cohort', c.name) order by s.starts_at)
      from public.sessions s join public.cohorts c on c.id = s.cohort_id
      where s.cohort_id = any (v_cohorts) and not s.cancelled and s.starts_at > now() - interval '30 days' and s.starts_at < now() + interval '180 days'), '[]'::jsonb),
    'deadlines', case when m.role = 'student' then coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'due', a.due_at, 'timed', a.time_limit_min is not null) order by a.due_at)
      from public.assignments a
      where a.cohort_id = any (v_cohorts) and a.due_at > now() - interval '30 days'
        and not exists (select 1 from public.submissions x where x.assignment_id = a.id and x.member_id = m.id)), '[]'::jsonb) else '[]'::jsonb end
  );
end $$;

-- Snapshot: each class carries its teachers (main teacher first).
create or replace function public.portal_snapshot()
returns jsonb language sql stable set search_path to '' as $function$
  select jsonb_build_object(
    'me', (select private.member_id()),

    'members', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.full_name), '[]'::jsonb)
      from (
        select id, email, role, full_name, title, plan, cohort_id, predicted, target, is_admin, active
        from public.members
        where active or role = 'student'
      ) x),

    'cohorts', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb)
      from (
        select c.id, c.name, c.board, c.subject, c.meet_url, c.join_code, c.teacher_id, c.archived_at, c.exam_on, c.is_group,
               (select coalesce(jsonb_agg(ct.teacher_id order by (ct.teacher_id = c.teacher_id) desc, ct.added_at, ct.teacher_id), '[]'::jsonb)
                from public.cohort_teachers ct where ct.cohort_id = c.id) as teacher_ids
        from public.cohorts c
      ) x),

    'timetable', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.weekday, x.start_time), '[]'::jsonb)
      from (select id, cohort_id, series_id, weekday, start_time, duration_min, title, unit, starts_on, ends_on, every_weeks from public.timetable) x),

    'sessions', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.starts_at), '[]'::jsonb)
      from (
        select s.id, s.cohort_id, s.title, s.strand, s.unit, s.starts_at, s.duration_min, s.meet_url, s.recording_url, s.timetable_id, s.notes,
               coalesce(att.present, '{}'::jsonb) as attendance
        from public.sessions s
        left join (
          select a.session_id, jsonb_object_agg(a.member_id::text, a.present) as present
          from public.attendance a
          group by a.session_id
        ) att on att.session_id = s.id
        where not s.cancelled and s.starts_at >= now() - interval '180 days'
      ) x),

    'resources', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
      from (
        select id, cohort_id, folder_id, session_id, title, type, strand, unit, drive_url, drive_file_id, mime_type, size_bytes, created_at
        from public.resources
      ) x),

    'folders', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.name), '[]'::jsonb)
      from (select id, cohort_id, parent_id, name from public.folders) x),

    'assignments', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.due_at), '[]'::jsonb)
      from (
        select id, cohort_id, title, kind, strand, unit, brief, due_at, max_marks, time_limit_min, grading,
               attachment_url, attachment_file_id, attachment_name, attachment_mime
        from public.assignments
      ) x),

    'submissions', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.submitted_at), '[]'::jsonb)
      from (
        select s.id, s.assignment_id, s.member_id, s.file_name, s.file_size, s.file_path, s.drive_file_id, s.mime_type,
               s.answer_text, s.note, s.submitted_at,
               f.marks, f.feedback, f.strengths, f.improvements, f.marked_at, f.seen_at, f.reflection,
               (select coalesce(jsonb_agg(jsonb_build_object('id', ff.id, 'name', ff.file_name, 'mime', ff.mime_type, 'size', ff.size_bytes) order by ff.id), '[]'::jsonb)
                from public.feedback_files ff where ff.submission_id = s.id) as feedback_files
        from public.submissions s
        left join public.feedback f on f.submission_id = s.id
      ) x),

    'announcements', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
      from (select id, cohort_id, title, body, created_at from public.announcements) x),

    'mastery', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.unit), '[]'::jsonb)
      from (select member_id, unit, strand, score, fix from public.mastery) x),

    'requests', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
      from (
        select id, session_id, member_id, kind, proposed_start, note, status, created_at
        from public.class_requests
      ) x),

    -- timed assessments: a student's own attempts, and questions only once started
    'attempts', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.started_at), '[]'::jsonb)
      from (select assignment_id, member_id, started_at, ends_at from public.assessment_attempts) x),

    'questions', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.assignment_id), '[]'::jsonb)
      from (select assignment_id, body from public.assessment_questions) x)
  );
$function$;
