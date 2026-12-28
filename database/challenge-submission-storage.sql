-- Buddy: create the private Storage bucket used by challenge photo/video submissions.
-- Run this once in Supabase SQL Editor as the project owner.

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'buddy-challenge-submissions',
  'buddy-challenge-submissions',
  false,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'video/mp4',
    'video/webm',
    'video/ogg',
    'video/quicktime',
    'video/x-m4v'
  ]::text[]
)
on conflict (id) do update set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Members can upload, view, and remove files only inside their own user-id folder.
drop policy if exists "Members can upload own challenge media" on storage.objects;
create policy "Members can upload own challenge media"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'buddy-challenge-submissions'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Members can view own challenge media" on storage.objects;
create policy "Members can view own challenge media"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'buddy-challenge-submissions'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Members can delete own challenge media" on storage.objects;
create policy "Members can delete own challenge media"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'buddy-challenge-submissions'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

notify pgrst, 'reload schema';
