alter table public.project_documents
  add column if not exists extraction_status text not null default 'pending',
  add column if not exists extraction_error text,
  add column if not exists extraction_report jsonb,
  add column if not exists extracted_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'project_documents_extraction_status_check'
      and conrelid = 'public.project_documents'::regclass
  ) then
    alter table public.project_documents
      add constraint project_documents_extraction_status_check
      check (extraction_status in ('pending', 'extracted', 'failed', 'unsupported', 'image_only'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'project_documents_id_project_owner_key'
      and conrelid = 'public.project_documents'::regclass
  ) then
    alter table public.project_documents
      add constraint project_documents_id_project_owner_key unique (id, project_id, owner_id);
  end if;
end;
$$;

create index if not exists project_documents_project_extraction_idx
  on public.project_documents (owner_id, project_id, extraction_status, created_at desc);

alter table public.project_documents enable row level security;
grant update (extraction_status, extraction_error, extraction_report, extracted_at)
  on table public.project_documents to authenticated;

drop policy if exists project_documents_owner_update on public.project_documents;
create policy project_documents_owner_update on public.project_documents
for update to authenticated
using (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.projects p
    where p.id = project_id and p.owner_id = (select auth.uid())
  )
)
with check (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.projects p
    where p.id = project_id and p.owner_id = (select auth.uid())
  )
);

create table if not exists public.project_document_chunks (
  id uuid primary key default gen_random_uuid(),
  project_document_id uuid not null,
  project_id uuid not null,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  text text not null check (length(btrim(text)) between 1 and 1200),
  page_number integer check (page_number is null or page_number >= 1),
  chunk_index integer not null check (chunk_index >= 1),
  locator_type text not null check (locator_type in ('page', 'slide', 'section', 'chapter', 'image')),
  locator text not null check (length(btrim(locator)) between 1 and 500),
  source_order integer not null check (source_order >= 1),
  document_format text not null check (document_format in ('pdf', 'doc', 'docx', 'ppt', 'pptx', 'epub', 'png', 'jpeg', 'webp')),
  ingested_at timestamptz not null default now(),
  constraint project_document_chunks_document_scope_fk
    foreign key (project_document_id, project_id, owner_id)
    references public.project_documents (id, project_id, owner_id)
    on delete cascade,
  constraint project_document_chunks_page_locator_check
    check ((locator_type = 'page' and page_number = source_order)
      or (locator_type <> 'page' and page_number is null)),
  constraint project_document_chunks_document_locator_chunk_key
    unique (project_document_id, locator_type, locator, chunk_index)
);

create index if not exists project_document_chunks_owner_project_order_idx
  on public.project_document_chunks (owner_id, project_id, project_document_id, source_order, chunk_index);

alter table public.project_document_chunks enable row level security;
revoke all privileges on table public.project_document_chunks from anon, authenticated;
grant select, insert, delete on table public.project_document_chunks to authenticated;

drop policy if exists project_document_chunks_owner_select on public.project_document_chunks;
create policy project_document_chunks_owner_select on public.project_document_chunks
for select to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists project_document_chunks_owner_insert on public.project_document_chunks;
create policy project_document_chunks_owner_insert on public.project_document_chunks
for insert to authenticated
with check (
  owner_id = (select auth.uid())
  and exists (
    select 1 from public.project_documents d
    where d.id = project_document_id
      and d.project_id = project_id
      and d.owner_id = (select auth.uid())
  )
);

drop policy if exists project_document_chunks_owner_delete on public.project_document_chunks;
create policy project_document_chunks_owner_delete on public.project_document_chunks
for delete to authenticated
using (owner_id = (select auth.uid()));

create or replace function public.save_project_document_extraction(
  target_project_id uuid,
  target_document_id uuid,
  result_status text,
  result_error text,
  result_report jsonb,
  result_chunks jsonb
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  document_content_type text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select content_type into document_content_type
  from public.project_documents
  where id = target_document_id
    and project_id = target_project_id
    and owner_id = auth.uid()
  for update;
  if not found then
    raise exception 'Project document not found' using errcode = '42501';
  end if;
  if result_status is null
    or result_status not in ('extracted', 'failed', 'unsupported', 'image_only')
    or result_report is null
    or jsonb_typeof(result_report) <> 'object'
    or result_chunks is null
    or jsonb_typeof(result_chunks) <> 'array' then
    raise exception 'Invalid extraction result' using errcode = '22023';
  end if;
  if (result_status = 'extracted' and (jsonb_array_length(result_chunks) = 0 or result_error is not null))
    or (result_status = 'image_only' and (
      document_content_type not in ('image/png', 'image/jpeg', 'image/webp')
      or jsonb_array_length(result_chunks) <> 0 or result_error is not null
    ))
    or (result_status not in ('extracted', 'image_only') and (
      jsonb_array_length(result_chunks) <> 0 or nullif(btrim(result_error), '') is null
    )) then
    raise exception 'Inconsistent extraction result' using errcode = '22023';
  end if;

  delete from public.project_document_chunks
  where project_document_id = target_document_id
    and project_id = target_project_id
    and owner_id = auth.uid();
  insert into public.project_document_chunks (
    project_document_id, project_id, owner_id, text, page_number, chunk_index,
    locator_type, locator, source_order, document_format
  )
  select target_document_id, target_project_id, auth.uid(), chunk.text, chunk.page_number,
    chunk.chunk_index, chunk.locator_type, chunk.locator, chunk.source_order, chunk.document_format
  from jsonb_to_recordset(result_chunks) as chunk(
    text text, page_number integer, chunk_index integer, locator_type text, locator text,
    source_order integer, document_format text
  );
  update public.project_documents
  set extraction_status = result_status,
      extraction_error = result_error,
      extraction_report = result_report,
      extracted_at = now()
  where id = target_document_id
    and project_id = target_project_id
    and owner_id = auth.uid();
end;
$$;

revoke all on function public.save_project_document_extraction(uuid, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_project_document_extraction(uuid, uuid, text, text, jsonb, jsonb)
  to authenticated;
