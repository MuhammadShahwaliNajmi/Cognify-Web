-- Daily backup of the portal's data to the school Google Drive.
--
-- The Supabase Free plan keeps no backups. Every night private.request_backup()
-- issues a one-time token and calls the `backup` Edge Function with it; the
-- function trades the token for a full export (public.backup_export, service
-- role only) and saves it as "Concept Lab Portal/Backups/backup-<date>.json",
-- keeping the last 30. Drive sign-in keys and the email queue are left out.

create table private.backup_tokens (
  token       text primary key,
  created_at  timestamptz not null default now()
);
alter table private.backup_tokens enable row level security;

alter table public.drive_auth add column if not exists backups_folder_id text;

create or replace function private.request_backup()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  delete from private.backup_tokens where created_at < now() - interval '1 day';
  insert into private.backup_tokens (token) values (v_token);
  perform net.http_post(
    url := 'https://shrgjfevwjbqlzpqqfck.supabase.co/functions/v1/backup',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('token', v_token),
    timeout_milliseconds := 60000
  );
end $$;

-- every table in public, as JSON rows, for a valid token (used once, within 10 minutes)
create or replace function public.backup_export(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t record;
  v_rows jsonb;
  v_out jsonb := '{}'::jsonb;
begin
  delete from private.backup_tokens where token = p_token and created_at > now() - interval '10 minutes';
  if not found then
    raise exception 'Invalid backup token' using errcode = '42501';
  end if;
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname not in ('drive_auth', 'drive_oauth_states', 'email_outbox')
    order by c.relname
  loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x', t.relname) into v_rows;
    v_out := v_out || jsonb_build_object(t.relname, v_rows);
  end loop;
  return jsonb_build_object('taken_at', now(), 'project', 'Concept Lab Portal', 'tables', v_out);
end $$;

revoke all on function private.request_backup() from public, anon, authenticated;
revoke all on function public.backup_export(text) from public, anon, authenticated;
grant execute on function public.backup_export(text) to service_role;

select cron.schedule('daily-backup', '30 21 * * *', 'select private.request_backup()'); -- 02:30 in Pakistan
