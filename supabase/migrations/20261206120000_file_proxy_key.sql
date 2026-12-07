-- Key the Cloudflare proxy (cloudflare/supabase-proxy.js) sends to the drive function's
-- /grant route. With it, the proxy streams portal files straight from Google, so file
-- downloads stop counting against Supabase bandwidth. Server-only: drive_auth has RLS on
-- and no policies.
alter table public.drive_auth
  add column if not exists proxy_key text
  default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
