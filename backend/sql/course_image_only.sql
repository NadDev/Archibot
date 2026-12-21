alter table public.user_courses
  drop constraint if exists user_courses_extraction_status_check,
  add constraint user_courses_extraction_status_check
    check (extraction_status in ('pending', 'extracted', 'failed', 'unsupported', 'image_only'));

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
    course_id, owner_id, text, page_number, chunk_index, locator_type, locator, source_order, document_format
  )
    select target_course_id, auth.uid(), chunk.text, chunk.page_number, chunk.chunk_index,
      chunk.locator_type, chunk.locator, chunk.source_order, chunk.document_format
    from jsonb_to_recordset(result_chunks) as chunk(
      text text, page_number integer, chunk_index integer, locator_type text, locator text,
      source_order integer, document_format text
    );
  update public.user_courses
    set extraction_status = result_status, extraction_error = result_error,
        extracted_at = now()
    where id = target_course_id and owner_id = auth.uid();
end;
$$;

revoke all on function public.save_course_extraction(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_course_extraction(uuid, text, text, jsonb) to authenticated;