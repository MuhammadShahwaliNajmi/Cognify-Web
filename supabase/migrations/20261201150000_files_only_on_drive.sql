-- Every portal file lives in the school's Google Drive: nobody can upload to
-- Supabase Storage any more (both buckets keep read access for older files).
drop policy if exists "students upload own work" on storage.objects;
