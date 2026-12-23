create table if not exists public.project_documents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 255),
  storage_path text not null unique,
  content_type text not null check (content_type in (
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/epub+zip',
    'image/png',
    'image/jpeg',
    'image/webp'
  )),
  file_size bigint not null check (file_size between 1 and 52428800),
  created_at timestamptz not null default now(),
  constraint project_documents_path_scope check (
    storage_path like owner_id::text || '/' || project_id::text || '/%'
  )
);

create index if not exists project_documents_owner_project_created_idx
  on public.project_documents (owner_id, project_id, created_at desc);

alter table public.project_documents enable row level security;

revoke all privileges on table public.project_documents from anon, authenticated;
grant select, insert, delete on table public.project_documents to authenticated;

drop policy if exists project_documents_owner_select on public.project_documents;
create policy project_documents_owner_select on public.project_documents
for select to authenticated
using (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.projects p
    where p.id = project_id and p.owner_id = (select auth.uid())
  )
);

drop policy if exists project_documents_owner_insert on public.project_documents;
create policy project_documents_owner_insert on public.project_documents
for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.projects p
    where p.id = project_id and p.owner_id = (select auth.uid())
  )
);

drop policy if exists project_documents_owner_delete on public.project_documents;
create policy project_documents_owner_delete on public.project_documents
for delete to authenticated
using (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.projects p
    where p.id = project_id and p.owner_id = (select auth.uid())
  )
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'project-documents',
  'project-documents',
  false,
  52428800,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/epub+zip',
    'image/png',
    'image/jpeg',
    'image/webp'
  ]::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists project_documents_storage_select on storage.objects;
create policy project_documents_storage_select on storage.objects
for select to authenticated
using (
  bucket_id = 'project-documents'
  and (storage.foldername(storage.objects.name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.projects p
    where p.id::text = (storage.foldername(storage.objects.name))[2]
      and p.owner_id = (select auth.uid())
  )
);

drop policy if exists project_documents_storage_insert on storage.objects;
create policy project_documents_storage_insert on storage.objects
for insert to authenticated
with check (
  bucket_id = 'project-documents'
  and (storage.foldername(storage.objects.name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.projects p
    where p.id::text = (storage.foldername(storage.objects.name))[2]
      and p.owner_id = (select auth.uid())
  )
);

drop policy if exists project_documents_storage_delete on storage.objects;
create policy project_documents_storage_delete on storage.objects
for delete to authenticated
using (
  bucket_id = 'project-documents'
  and (storage.foldername(storage.objects.name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.projects p
    where p.id::text = (storage.foldername(storage.objects.name))[2]
      and p.owner_id = (select auth.uid())
  )
);