-- Audit 2026-12-01: functions nothing calls any more (no code, policy, trigger,
-- scheduled job or other function refers to them).
drop function if exists public.stop_series(bigint);          -- replaced by end_series / update_series
drop function if exists private.email_teachers(text, text, text, text, text); -- replaced by email_staff (per class)
drop function if exists private.teaches_session(bigint);     -- policies use taught_cohorts()
drop function if exists private.teaches_submission(bigint);  -- policies use taught_cohorts()
