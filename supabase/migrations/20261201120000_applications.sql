-- Website applications (cognifypk.com/apply).
--
-- The form used to post only to a Google Form, whose reply the browser can't
-- read, so it showed "submitted" even when Google rejected the entry. Now each
-- application is saved here through submit_application(), which checks it and
-- emails the admins; the page only says "submitted" once this succeeds.
-- (The Google Form still gets a copy, so the linked Sheet keeps filling up.)

create table public.applications (
  id           bigint generated always as identity primary key,
  name         text not null check (char_length(name) between 1 and 100),
  email        text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 120),
  phone        text check (phone is null or phone ~ '^\+?[0-9 ()\-]{7,20}$'),
  board        text not null check (board in ('Cambridge', 'Pearson', 'IB')),
  subject      text not null check (subject in ('Economics', 'Business', 'Both')),
  level        text check (level is null or char_length(level) <= 40),
  plan         text check (plan is null or plan in ('Lab', 'Core', 'Elite', 'Not Sure')),
  scholarship  text check (scholarship is null or scholarship in ('Merit Based', 'Need Based', 'Not interested / None')),
  message      text check (message is null or char_length(message) <= 2000),
  created_at   timestamptz not null default now()
);
create index applications_email_created_idx on public.applications (lower(email), created_at);
create index applications_created_idx on public.applications (created_at);
alter table public.applications enable row level security;

-- admins can read and tidy applications; nobody writes them directly
grant select, delete on public.applications to authenticated;
create policy "admins read applications" on public.applications
  for select to authenticated using ((select private.is_admin()));
create policy "admins delete applications" on public.applications
  for delete to authenticated using ((select private.is_admin()));

create or replace function public.submit_application(
  p_name text, p_email text, p_phone text, p_board text, p_subject text,
  p_level text, p_plan text, p_scholarship text, p_message text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_row   public.applications;
begin
  -- the same address at most 3 times a day, and at most 30 applications an hour in all
  if (select count(*) from public.applications a where lower(a.email) = v_email and a.created_at > now() - interval '1 day') >= 3
     or (select count(*) from public.applications a where a.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'We already have your application. We will be in touch soon.' using errcode = 'P0001';
  end if;

  insert into public.applications (name, email, phone, board, subject, level, plan, scholarship, message)
  values (btrim(p_name), v_email, nullif(btrim(p_phone), ''), p_board, p_subject,
          nullif(btrim(p_level), ''), nullif(p_plan, ''), nullif(p_scholarship, ''), nullif(btrim(p_message), ''))
  returning * into v_row;

  insert into public.email_outbox (to_email, to_name, subject, heading, body, cta_label, cta_url)
  select m.email, m.full_name,
    'New application: ' || v_row.name,
    'New application from the website',
    v_row.name || E'\n' || v_row.email || coalesce(' · ' || v_row.phone, '')
      || E'\n' || v_row.board || ' · ' || v_row.subject || coalesce(' · ' || v_row.level, '')
      || coalesce(E'\nPlan: ' || v_row.plan, '') || coalesce(E'\nScholarship: ' || v_row.scholarship, '')
      || coalesce(E'\n\n' || v_row.message, ''),
    'Reply to ' || split_part(v_row.name, ' ', 1),
    'mailto:' || v_row.email
  from public.members m
  where m.role = 'teacher' and m.active and m.is_admin;
end $$;

revoke all on function public.submit_application(text, text, text, text, text, text, text, text, text) from public;
grant execute on function public.submit_application(text, text, text, text, text, text, text, text, text) to anon, authenticated;
