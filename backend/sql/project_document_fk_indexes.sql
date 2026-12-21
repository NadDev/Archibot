create index if not exists project_documents_project_id_idx
  on public.project_documents (project_id);

create index if not exists project_document_chunks_document_scope_fk_idx
  on public.project_document_chunks (project_document_id, project_id, owner_id);
