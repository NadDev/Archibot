from __future__ import annotations

import logging
from time import perf_counter
from typing import Any, Protocol
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..auth import AuthenticatedUser, get_current_user
from ..config import get_settings
from .client import create_user_supabase_client
from .document_processing import process_document_bytes, should_download_document


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v1/projects", tags=["project documents"])


class ProjectDocumentExtractionResult(BaseModel):
    project_id: UUID
    document_id: UUID
    status: str
    chunk_count: int
    error: str | None = None
    report: dict[str, Any]


class ProjectDocumentExtractionClient(Protocol):
    @property
    def storage(self) -> Any: ...

    def table(self, table_name: str) -> Any: ...

    def rpc(self, fn: str, params: dict[str, Any] | None = None) -> Any: ...


class ProjectDocumentExtractionService:
    def __init__(self, client: ProjectDocumentExtractionClient, owner_id: str) -> None:
        self.client = client
        self.owner_id = owner_id

    def extract(self, project_id: UUID, document_id: UUID) -> ProjectDocumentExtractionResult:
        started_at = perf_counter()
        response = (
            self.client.table("project_documents")
            .select("id,project_id,storage_path,content_type,file_size")
            .eq("id", str(document_id))
            .eq("project_id", str(project_id))
            .eq("owner_id", self.owner_id)
            .execute()
        )
        if not response.data:
            raise HTTPException(status_code=404, detail="Document de projet introuvable.")
        document = response.data[0]
        storage_path = document["storage_path"]
        expected_prefix = f"{self.owner_id}/{project_id}/"
        if not storage_path.startswith(expected_prefix) or ".." in storage_path.split("/"):
            raise HTTPException(status_code=403, detail="Chemin de document non autorise.")

        document_bytes = b""
        if should_download_document(document["content_type"], document["file_size"]):
            try:
                document_bytes = self.client.storage.from_("project-documents").download(storage_path)
            except Exception as exc:
                raise HTTPException(
                    status_code=502,
                    detail="Lecture du fichier impossible. Reessayez.",
                ) from exc

        processed = process_document_bytes(
            document["content_type"],
            document["file_size"],
            document_bytes,
        )
        processed.report["duration_ms"] = max(0, round((perf_counter() - started_at) * 1000))
        self.client.rpc("save_project_document_extraction", {
            "target_project_id": str(project_id),
            "target_document_id": str(document_id),
            "result_status": processed.status,
            "result_error": processed.error,
            "result_report": processed.report,
            "result_chunks": [
                {
                    "text": chunk.text,
                    "page_number": chunk.page_number,
                    "chunk_index": chunk.chunk_index,
                    "locator_type": chunk.locator_type,
                    "locator": chunk.locator,
                    "source_order": chunk.source_order,
                    "document_format": processed.document_format,
                }
                for chunk in processed.chunks
            ],
        }).execute()
        return ProjectDocumentExtractionResult(
            project_id=project_id,
            document_id=document_id,
            status=processed.status,
            chunk_count=len(processed.chunks),
            error=processed.error,
            report=processed.report,
        )


def get_project_document_extraction_service(
    user: AuthenticatedUser = Depends(get_current_user),
) -> ProjectDocumentExtractionService:
    client = create_user_supabase_client(get_settings(), user)
    return ProjectDocumentExtractionService(client, owner_id=user.id)


@router.post(
    "/{project_id}/documents/{document_id}/extract",
    response_model=ProjectDocumentExtractionResult,
)
def extract_project_document(
    project_id: UUID,
    document_id: UUID,
    service: ProjectDocumentExtractionService = Depends(get_project_document_extraction_service),
) -> ProjectDocumentExtractionResult:
    try:
        return service.extract(project_id, document_id)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Project document extraction failed.")
        error_text = f"{getattr(exc, 'code', '')} {exc}".lower()
        if any(marker in error_text for marker in (
            "pgrst202", "pgrst204", "pgrst205", "42p01", "42703", "42883",
            "schema cache", "does not exist",
        )):
            raise HTTPException(
                status_code=503,
                detail=(
                    "La migration d’extraction des documents de projet manque dans Supabase. "
                    "Applique backend/sql/project_document_extraction.sql, puis réessaie."
                ),
            ) from exc
        raise HTTPException(
            status_code=502,
            detail="Enregistrement de l’extraction impossible. Reessayez.",
        ) from exc
