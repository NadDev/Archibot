create extension if not exists vector with schema extensions;

alter table public.course_chunks
  add column if not exists embedding extensions.vector(384),
  add column if not exists embedding_model text,
  add column if not exists search_vector tsvector
    generated always as (to_tsvector('french', text)) stored;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'course_chunks_embedding_model_check'
      and conrelid = 'public.course_chunks'::regclass
  ) then
    alter table public.course_chunks
      add constraint course_chunks_embedding_model_check
      check (
        (embedding is null and embedding_model is null)
        or (embedding is not null and nullif(btrim(embedding_model), '') is not null)
      );
  end if;
end;
$$;

create index if not exists course_chunks_search_vector_idx
  on public.course_chunks using gin (search_vector);
create index if not exists course_chunks_embedding_filter_idx
  on public.course_chunks (owner_id, course_id, embedding_model);
create index if not exists course_chunks_embedding_hnsw_idx
  on public.course_chunks using hnsw (embedding extensions.vector_cosine_ops)
  where embedding is not null;

create or replace function public.save_course_extraction(
  target_course_id uuid,
  result_status text,
  result_error text,
  result_chunks jsonb
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  course_content_type text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select content_type into course_content_type from public.user_courses
    where id = target_course_id and owner_id = auth.uid() for update;
  if not found then
    raise exception 'Course not found' using errcode = '42501';
  end if;
  if result_status is null or result_status not in ('extracted', 'failed', 'unsupported', 'image_only')
    or result_chunks is null or jsonb_typeof(result_chunks) <> 'array' then
    raise exception 'Invalid extraction result' using errcode = '22023';
  end if;
  if (result_status = 'extracted' and (jsonb_array_length(result_chunks) = 0 or result_error is not null))
    or (result_status = 'image_only' and (
      course_content_type not in ('image/png', 'image/jpeg', 'image/webp')
      or jsonb_array_length(result_chunks) <> 0 or result_error is not null
    ))
    or (result_status not in ('extracted', 'image_only') and (
      jsonb_array_length(result_chunks) <> 0 or nullif(btrim(result_error), '') is null
    )) then
    raise exception 'Inconsistent extraction result' using errcode = '22023';
  end if;

  delete from public.course_chunks
    where course_id = target_course_id and owner_id = auth.uid();
  insert into public.course_chunks (
    course_id, owner_id, text, page_number, chunk_index, locator_type, locator,
    source_order, document_format, embedding, embedding_model
  )
    select target_course_id, auth.uid(), chunk.text, chunk.page_number, chunk.chunk_index,
      chunk.locator_type, chunk.locator, chunk.source_order, chunk.document_format,
      chunk.embedding, nullif(btrim(chunk.embedding_model), '')
    from jsonb_to_recordset(result_chunks) as chunk(
      text text, page_number integer, chunk_index integer, locator_type text, locator text,
      source_order integer, document_format text, embedding extensions.vector(384), embedding_model text
    );
  update public.user_courses
    set extraction_status = result_status, extraction_error = result_error,
        extracted_at = now()
    where id = target_course_id and owner_id = auth.uid();
end;
$$;

revoke all on function public.save_course_extraction(uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_course_extraction(uuid, text, text, jsonb)
  to authenticated;

create or replace function public.save_course_chunk_embeddings(
  target_course_id uuid,
  result_embeddings jsonb,
  query_model text
) returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  updated_count integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if nullif(btrim(query_model), '') is null
    or result_embeddings is null
    or jsonb_typeof(result_embeddings) <> 'array'
    or jsonb_array_length(result_embeddings) > 128 then
    raise exception 'Invalid embedding batch' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.user_courses
    where id = target_course_id and owner_id = auth.uid()
  ) then
    raise exception 'Course not found' using errcode = '42501';
  end if;

  update public.course_chunks as chunks
    set embedding = batch.embedding, embedding_model = btrim(query_model)
    from jsonb_to_recordset(result_embeddings) as batch(chunk_id uuid, embedding extensions.vector(384))
    where chunks.id = batch.chunk_id
      and chunks.course_id = target_course_id
      and chunks.owner_id = auth.uid();
  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

revoke all on function public.save_course_chunk_embeddings(uuid, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.save_course_chunk_embeddings(uuid, jsonb, text)
  to authenticated;

drop policy if exists course_chunks_owner_embedding_update on public.course_chunks;
create policy course_chunks_owner_embedding_update on public.course_chunks
for update to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));
revoke update on table public.course_chunks from anon, authenticated;
grant update (embedding, embedding_model) on table public.course_chunks to authenticated;

create or replace function public.search_project_course_chunks(
  target_project_id uuid,
  query_text text,
  query_embedding extensions.vector(384),
  query_model text,
  match_count integer,
  min_similarity real default 0.35
) returns table (
  text text,
  course_id uuid,
  page_number integer,
  chunk_index integer,
  locator_type text,
  locator text,
  source_order integer,
  document_format text,
  ingested_at timestamptz,
  score double precision
)
language sql stable security invoker
set search_path = public, extensions, pg_catalog
as $$
  with params as (
    select
      least(greatest(coalesce(match_count, 20), 1), 100) as candidate_limit,
      least(greatest(coalesce(min_similarity, 0.35), -1.0), 1.0) as similarity_threshold,
      websearch_to_tsquery('french', coalesce(query_text, '')) as fts_query
  ),
  accessible_chunks as materialized (
    select chunks.*
    from public.project_course_chunks(target_project_id) as chunks
  ),
  lexical_ranked as (
    select ranked.id, ranked.rank
    from (
      select
        chunks.id,
        row_number() over (
          order by ts_rank_cd(chunks.search_vector, params.fts_query) desc, chunks.id
        ) as rank
      from accessible_chunks as chunks
      cross join params
      where chunks.search_vector @@ params.fts_query
    ) as ranked
    order by ranked.rank
    limit (select candidate_limit from params)
  ),
  semantic_ranked as (
    select ranked.id, ranked.rank
    from (
      select
        chunks.id,
        row_number() over (order by chunks.embedding <=> query_embedding, chunks.id) as rank
      from accessible_chunks as chunks
      cross join params
      where chunks.embedding is not null
        and chunks.embedding_model = query_model
        and 1 - (chunks.embedding <=> query_embedding) >= params.similarity_threshold
    ) as ranked
    order by ranked.rank
    limit (select candidate_limit from params)
  ),
  fused_scores as (
    select candidates.id, sum(1.0 / (60 + candidates.rank)) as rrf_score
    from (
      select id, rank from lexical_ranked
      union all
      select id, rank from semantic_ranked
    ) as candidates
    group by candidates.id
  ),
  active_sources as (
    select (
      case when exists (select 1 from lexical_ranked) then 1 else 0 end
      + case when exists (select 1 from semantic_ranked) then 1 else 0 end
    )::double precision as source_count
  )
  select
    chunks.text,
    chunks.course_id,
    chunks.page_number,
    chunks.chunk_index,
    chunks.locator_type,
    chunks.locator,
    chunks.source_order,
    chunks.document_format,
    chunks.ingested_at,
    least(1.0, fused.rrf_score * 61.0 / nullif(active.source_count, 0)) as score
  from fused_scores as fused
  join accessible_chunks as chunks on chunks.id = fused.id
  cross join active_sources as active
  order by fused.rrf_score desc, chunks.id
  limit (select candidate_limit from params);
$$;

revoke all on function public.search_project_course_chunks(
  uuid, text, extensions.vector, text, integer, real
) from public, anon, authenticated;
grant execute on function public.search_project_course_chunks(
  uuid, text, extensions.vector, text, integer, real
) to authenticated;