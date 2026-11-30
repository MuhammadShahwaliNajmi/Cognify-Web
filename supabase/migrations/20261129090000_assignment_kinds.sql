-- Allow every work type the portal and the phone app offer.
-- The type list grew to 15 in the app code, but the database still only
-- accepted Essay / Past paper / Problem set / Assessment, so the other 12
-- (e.g. "Exam-style questions") failed with a constraint error on save.
-- Keep this list in step with ASSIGNMENT_KINDS in src/lib/portal/types.ts
-- and concept-lab-app/src/shared/types.ts.

alter table public.assignments drop constraint assignments_kind_check;
alter table public.assignments add constraint assignments_kind_check check (kind in (
  'Essay',
  'Past paper',
  'Exam-style questions',
  'Problem set',
  'Data response',
  'Case study',
  'Worksheet',
  'Quiz',
  'Reading',
  'Research',
  'Presentation',
  'Project',
  'Coursework',
  'Revision',
  'Other',
  'Assessment'  -- timed assessments and older work
));
