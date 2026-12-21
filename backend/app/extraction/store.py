from __future__ import annotations

from datetime import datetime
from uuid import UUID

from supabase import Client

from ..schemas import ChunkMetadata, ChunkVisibility, SourceType


def course_chunk_metadata(row: dict[str, object], project_id: str) -> ChunkMetadata:
    ingested_at = row.get("ingested_at")
    if isinstance(ingested_at, str):
        ingested_at = datetime.fromisoformat(ingested_at.replace("Z", "+00:00"))
    elif not isinstance(ingested_at, datetime):
        ingested_at = datetime.now()
    document_format = str(row.get("document_format") or "unknown")
    return ChunkMetadata(
        source_type=SourceType.COURSE,
        source_id=str(row["course_id"]),
        project_id=project_id,
        doc_version=f"{document_format}-v1",
        page_number=row.get("page_number") if isinstance(row.get("page_number"), int) else None,
        chunk_index=row.get("chunk_index") if isinstance(row.get("chunk_index"), int) else None,
        locator_type=row.get("locator_type"),
        locator=str(row["locator"]) if row.get("locator") is not None else None,
        source_order=row.get("source_order") if isinstance(row.get("source_order"), int) else None,
        ingested_at=ingested_at,
    )


def project_course_chunks(client: Client, project_id: str) -> list[tuple[str, ChunkMetadata]]:
    try:
        project_uuid = str(UUID(project_id))
    except ValueError:
        return []

    result: list[tuple[str, ChunkMetadata]] = []
    offset = 0
    batch_size = 500
    while True:
        response = (
            client.rpc("project_course_chunks", {"target_project_id": project_uuid})
            .order("course_id").order("source_order").order("chunk_index")
            .range(offset, offset + batch_size - 1)
            .execute()
        )
        rows = response.data or []
        result.extend(
            (str(row["text"]), course_chunk_metadata(row, project_id))
            for row in rows
        )
        if len(rows) < batch_size:
            return result
        offset += batch_size


def project_document_chunks(
    client: Client,
    project_id: str,
    owner_id: str,
) -> list[tuple[str, ChunkMetadata]]:
    result: list[tuple[str, ChunkMetadata]] = []
    offset = 0
    batch_size = 500
    while True:
        response = (
            client.table("project_document_chunks")
            .select(
                "text,project_document_id,document_format,page_number,chunk_index,"
                "locator_type,locator,source_order,ingested_at"
            )
            .eq("project_id", project_id)
            .eq("owner_id", owner_id)
            .order("project_document_id")
            .order("source_order")
            .order("chunk_index")
            .range(offset, offset + batch_size - 1)
            .execute()
        )
        rows = response.data or []
        for row in rows:
            ingested_at = row.get("ingested_at")
            if isinstance(ingested_at, str):
                ingested_at = datetime.fromisoformat(ingested_at.replace("Z", "+00:00"))
            elif not isinstance(ingested_at, datetime):
                ingested_at = datetime.now()
            document_format = str(row["document_format"])
            result.append((
                str(row["text"]),
                ChunkMetadata(
                    source_type=SourceType.PROJECT_DOCUMENT,
                    source_id=str(row["project_document_id"]),
                    project_id=project_id,
                    doc_version=f"{document_format}-v1",
                    page_number=row.get("page_number") if isinstance(row.get("page_number"), int) else None,
                    chunk_index=row.get("chunk_index") if isinstance(row.get("chunk_index"), int) else None,
                    locator_type=row.get("locator_type"),
                    locator=str(row["locator"]) if row.get("locator") is not None else None,
                    source_order=row.get("source_order") if isinstance(row.get("source_order"), int) else None,
                    ingested_at=ingested_at,
                    visibility=ChunkVisibility.PRIVATE,
                ),
            ))
        if len(rows) < batch_size:
            return result
        offset += batch_size