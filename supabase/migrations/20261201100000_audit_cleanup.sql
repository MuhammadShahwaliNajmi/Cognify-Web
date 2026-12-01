-- Audit cleanup (2026-12-01).
--
--  * Every file lives in Google Drive now: the old Supabase Storage path for
--    hand-ins (submissions.file_path) and the storage access rules go.
--    (Nothing used them: no hand-in has a storage path and both buckets are empty.)
--  * mastery: teacher-entered topic scores. Nothing in the portal ever wrote them;
--    topic scores are worked out from marked work instead.
--  * set_timetable(): replaced by create_series / update_series / end_series.
--  * Internal helpers: nothing outside signed-in RPCs needs to run them.

-- the snapshot, without file_path and mastery
create or replace function public.portal_snapshot()
returns jsonb
language sql
stable
set search_path = ''
as $$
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
        select id, cohort_id, title, kind, strand, unit, brief, due_at, max_marks, time_limit_min, grading, proctor_camera, proctor_screen, retakes,
               attachment_url, attachment_file_id, attachment_name, attachment_mime
        from public.assignments
      ) x),

    'submissions', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.submitted_at), '[]'::jsonb)
      from (
        select s.id, s.assignment_id, s.member_id, s.file_name, s.file_size, s.drive_file_id, s.mime_type,
               s.answer_text, s.note, s.submitted_at, s.hand_ins,
               f.marks, f.feedback, f.strengths, f.improvements, f.marked_at, f.seen_at, f.reflection,
               (select coalesce(jsonb_agg(jsonb_build_object('id', ff.id, 'name', ff.file_name, 'mime', ff.mime_type, 'size', ff.size_bytes) order by ff.id), '[]'::jsonb)
                from public.feedback_files ff where ff.submission_id = s.id) as feedback_files
        from public.submissions s
        left join public.feedback f on f.submission_id = s.id
      ) x),

    'announcements', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
      from (select id, cohort_id, title, body, created_at from public.announcements) x),

    'requests', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb)
      from (
        select id, session_id, member_id, kind, proposed_start, note, status, created_at
        from public.class_requests
      ) x),

    -- timed assessments: a student's own attempts, and questions only once started
    'attempts', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.started_at), '[]'::jsonb)
      from (select assignment_id, member_id, started_at, ends_at, attempt_no from public.assessment_attempts) x),

    'questions', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.assignment_id), '[]'::jsonb)
      from (select assignment_id, body from public.assessment_questions) x)
  );
$$;

-- hand-in time is the server's clock; a new file or answer restamps it
create or replace function private.stamp_submission()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT'
     or new.drive_file_id is distinct from old.drive_file_id
     or new.file_name is distinct from old.file_name
     or new.answer_text is distinct from old.answer_text then
    new.submitted_at := now();
  else
    new.submitted_at := old.submitted_at;
  end if;
  return new;
end $$;

alter table public.submissions drop column file_path;
drop table public.mastery;
drop function public.set_timetable(bigint, jsonb);

drop policy if exists "students read own work" on storage.objects;
drop policy if exists "teachers read own students work" on storage.objects;
drop policy if exists "teachers read own students proctoring stills" on storage.objects;
drop policy if exists "teachers clear own students proctoring stills" on storage.objects;

-- trigger functions run as the table owner: no caller needs EXECUTE
revoke all on function private.feedback_changed(), private.guard_main_teacher(), private.keep_main_teacher(), private.stamp_submission()
  from public, anon, authenticated;

-- helpers used inside signed-in RPCs (create_series & co. run as the caller): signed-in only
revoke all on function
  private.check_series_input(integer[], integer, integer, date, date),
  private.group_series(bigint),
  private.series_day_ok(public.timetable, date),
  private.series_rule_text(integer[], integer, time, integer),
  private.when_pkt(timestamptz)
from public, anon;
grant execute on function
  private.check_series_input(integer[], integer, integer, date, date),
  private.group_series(bigint),
  private.series_day_ok(public.timetable, date),
  private.series_rule_text(integer[], integer, time, integer),
  private.when_pkt(timestamptz)
to authenticated;

alter table private.request_log add column if not exists id bigint generated always as identity primary key;
