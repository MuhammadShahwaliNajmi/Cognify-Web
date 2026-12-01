-- Proctoring stills now go to Google Drive (like all portal files):
-- <student>/Proctoring/<assessment — date>/… via the drive Edge Function.
-- proctor_events.path holds the Drive file id; older stills stay in the
-- "proctoring" bucket (paths with a "/") and remain readable by teachers.
alter table public.cohorts add column drive_proctoring_folder_id text;
alter table public.assessment_attempts add column drive_folder_id text;
grant update (drive_folder_id) on public.assessment_attempts to service_role;
grant update (drive_proctoring_folder_id) on public.cohorts to service_role;

-- no new stills in the bucket
drop policy "students upload own proctoring stills" on storage.objects;
