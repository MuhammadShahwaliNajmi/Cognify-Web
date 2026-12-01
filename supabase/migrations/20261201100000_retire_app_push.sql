-- The Concept Lab app was retired (2026-12-01): remove its phone notifications.
-- Emails are unaffected (email_outbox, send-emails keep running).
select cron.unschedule(jobname) from cron.job where jobname in ('send-pushes', 'push-cleanup');

drop trigger if exists email_also_push on public.email_outbox;

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (
      ('private', 'queue_push_from_email'), ('private', 'dispatch_pushes'),
      ('public', 'push_vapid'), ('public', 'save_push_vapid'), ('public', 'register_push'),
      ('public', 'unregister_push'), ('public', 'push_public_key'), ('public', 'claim_pushes'))
  loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;

drop table if exists public.push_outbox;
drop table if exists public.push_subscriptions;
drop table if exists private.push_keys;
