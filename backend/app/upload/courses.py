from __future__ import annotations

import logging
from functools import partial
from time import perf_counter
from datetime import UTC, datetime
from typing import Any, Literal, Protocol
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from supabase import Client, ClientOptions, create_client

from ..assistant import GeneratedCourseStudy, GenerationError, OpenAICompatibleAnswerGenerator
from ..auth import AuthenticatedUser, get_current_user
from ..config import get_settings
from ..embeddings import get_embedding_provider
from ..extraction import (
    DocumentProcessingError,
    extract_doc_chunks,
    extract_docx_chunks,
    extract_epub_chunks,
    extract_image_chunks,
    extract_pdf_chunks,
    extract_ppt_chunks,
    extract_pptx_chunks,
)
from ..schemas import ChunkMetadata, Citation, ChunkVisibility, RetrievedChunk, SourceType


MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
EMBEDDING_BACKFILL_BATCH_SIZE = 128
MAX_EMBEDDING_BACKFILL_CHUNKS = 1024
logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v1/courses", tags=["courses"])
EXTRACTORS = {
    "application/pdf": ("pdf", extract_pdf_chunks),
    "application/msword": ("doc", extract_doc_chunks),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ("docx", extract_docx_chunks),
    "application/vnd.ms-powerpoint": ("ppt", extract_ppt_chunks),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ("pptx", extract_pptx_chunks),
    "application/epub+zip": ("epub", extract_epub_chunks),
    "image/png": ("png", partial(extract_image_chunks, document_format="png")),
    "image/jpeg": ("jpeg", partial(extract_image_chunks, document_format="jpeg")),
    "image/webp": ("webp", partial(extract_image_chunks, document_format="webp")),
}


class ExtractionResult(BaseModel):
    course_id: UUID
    status: str
    chunk_count: int
    error: str | None = None
    report: dict[str, Any]


class EmbeddingBackfillResult(BaseModel):
    course_id: UUID
    embedding_model: str
    embedded_count: int
    has_more: bool
    next_offset: int | None


class CourseStudyRequest(BaseModel):
    mode: Literal["summary", "quiz"]


class CourseStudyQuestion(BaseModel):
    question: str
    choices: list[str]
    correct_index: int
    explanation: str
    citations: list[Citation]


class CourseStudyResponse(BaseModel):
    course_id: UUID
    mode: Literal["summary", "quiz"]
    summary: str
    summary_citations: list[Citation]
    questions: list[CourseStudyQuestion]


class CourseExtractionClient(Protocol):
    @property
    def storage(self) -> Any: ...

    def table(self, table_name: str) -> Any: ...

    def rpc(self, fn: str, params: dict[str, Any] | None = None) -> Any: ...


class CourseExtractionService:
    def __init__(
        self,
        client: CourseExtractionClient,
        owner_id: str,
        *,
        embedding_model: str = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
        embeddings_enabled: bool = False,
        embedding_provider: Any | None = None,
    ) -> None:
        self.client = client
        self.owner_id = owner_id
        self.embedding_model = embedding_model
        self.embeddings_enabled = embeddings_enabled
        self.embedding_provider = embedding_provider

    def extract(self, course_id: UUID) -> ExtractionResult:
        started_at = perf_counter()
        response = (
            self.client.table("user_courses")
            .select("id,storage_path,content_type,file_size")
            .eq("id", str(course_id))
            .eq("owner_id", self.owner_id)
            .execute()
        )
        if not response.data:
            raise HTTPException(status_code=404, detail="Cours introuvable.")
        course = response.data[0]
        path = course["storage_path"]
        if not path.startswith(f"{self.owner_id}/") or ".." in path.split("/"):
            raise HTTPException(status_code=403, detail="Chemin de document non autorise.")

        status = "extracted"
        error = None
        chunks = []
        report: dict[str, Any] = {
            "schema_version": 1,
            "duration_ms": 0,
            "source_count": 0,
            "ocr_page_count": 0,
            "average_ocr_confidence": None,
            "pages": [],
            "error": None,
        }
        document_format = "unsupported"
        extraction_format = EXTRACTORS.get(course["content_type"])
        if extraction_format is None:
            status = "unsupported"
            error = "Extraction non disponible pour ce format."
            document_format = "unsupported"
        else:
            document_format, extractor = extraction_format
            try:
                if not 0 < course["file_size"] <= MAX_DOCUMENT_BYTES:
                    raise DocumentProcessingError("Le document doit faire entre 1 octet et 50 Mo.")
                document_bytes = self.client.storage.from_("user-courses").download(path)
                if len(document_bytes) > MAX_DOCUMENT_BYTES:
                    raise DocumentProcessingError("Le document depasse 50 Mo.")
                if document_format in {"pdf", "png", "jpeg", "webp"}:
                    chunks = extractor(document_bytes, report=report)
                else:
                    chunks = extractor(document_bytes)
                if document_format in {"png", "jpeg", "webp"} and not chunks:
                    status = "image_only"
                    report["image_only"] = True
                if report["source_count"] == 0:
                    report["source_count"] = len({
                        (chunk.locator_type, chunk.source_order) for chunk in chunks
                    })
            except DocumentProcessingError as exc:
                status = "failed"
                error = str(exc)
            except Exception as exc:
                raise HTTPException(status_code=502, detail="Lecture du fichier impossible. Reessayez.") from exc

        report["duration_ms"] = max(0, round((perf_counter() - started_at) * 1000))
        report["error"] = error
        report_pages = report["pages"]
        report["ocr_page_count"] = len(report_pages)
        confidences = [page["confidence"] for page in report_pages if page["confidence"] is not None]
        if confidences:
            report["average_ocr_confidence"] = round(sum(confidences) / len(confidences), 3)
        embeddings: list[list[float] | None] = [None] * len(chunks)
        if chunks and self.embeddings_enabled:
            try:
                provider = self.embedding_provider or get_embedding_provider(self.embedding_model)
                generated_embeddings = provider.embed([chunk.text for chunk in chunks])
                if len(generated_embeddings) != len(chunks):
                    raise ValueError("Embedding count does not match extracted chunks.")
                for index, vector in enumerate(generated_embeddings):
                    embeddings[index] = vector
                report["embedding_status"] = "ready"
            except Exception:
                embeddings = [None] * len(chunks)
                report["embedding_status"] = "failed"
                report["embedding_error"] = "La génération des embeddings a échoué."
        else:
            report["embedding_status"] = "disabled" if chunks else "not_applicable"
        self.client.rpc("save_course_extraction", {
            "target_course_id": str(course_id),
            "result_status": status,
            "result_error": error,
            "result_report": report,
            "result_chunks": [
                {
                    "text": chunk.text,
                    "page_number": chunk.page_number,
                    "chunk_index": chunk.chunk_index,
                    "embedding": embeddings[index],
                    "embedding_model": self.embedding_model if embeddings[index] is not None else None,
                }
                | {
                    "locator_type": chunk.locator_type,
                    "locator": chunk.locator,
                    "source_order": chunk.source_order,
                    "document_format": document_format,
                }
                for index, chunk in enumerate(chunks)
            ],
        }).execute()
        return ExtractionResult(
            course_id=course_id, status=status, chunk_count=len(chunks), error=error, report=report
        )

    def study_sources(self, course_id: UUID) -> list[RetrievedChunk]:
        course_response = (
            self.client.table("user_courses")
            .select("id,extraction_status")
            .eq("id", str(course_id))
            .eq("owner_id", self.owner_id)
            .execute()
        )
        if not course_response.data:
            raise HTTPException(status_code=404, detail="Cours introuvable.")
        if course_response.data[0].get("extraction_status") != "extracted":
            raise HTTPException(status_code=409, detail="Le cours doit d'abord être extrait.")

        response = (
            self.client.table("course_chunks")
            .select("text,page_number,chunk_index,locator_type,locator,source_order,ingested_at")
            .eq("course_id", str(course_id))
            .eq("owner_id", self.owner_id)
            .order("source_order")
            .order("chunk_index")
            .execute()
        )
        rows = response.data or []
        if not rows:
            raise HTTPException(status_code=409, detail="Aucun extrait exploitable n'est disponible pour ce cours.")

        limit = 10
        if len(rows) > limit:
            indexes = [round(index * (len(rows) - 1) / (limit - 1)) for index in range(limit)]
            rows = [rows[index] for index in indexes]

        sources = []
        for row in rows:
            ingested_at = row.get("ingested_at") or datetime.now(UTC)
            sources.append(RetrievedChunk(
                text=str(row["text"]),
                metadata=ChunkMetadata(
                    source_type=SourceType.COURSE,
                    source_id=str(course_id),
                    project_id=f"course:{course_id}",
                    doc_version="extracted-v1",
                    page_number=row.get("page_number"),
                    chunk_index=row.get("chunk_index"),
                    locator_type=row.get("locator_type"),
                    locator=row.get("locator"),
                    source_order=row.get("source_order"),
                    ingested_at=ingested_at,
                    visibility=ChunkVisibility.PRIVATE,
                ),
                score=1.0,
            ))
        return sources

    def backfill_embeddings(self, course_id: UUID, offset: int = 0) -> EmbeddingBackfillResult:
        course_response = (
            self.client.table("user_courses")
            .select("id,extraction_status")
            .eq("id", str(course_id))
            .eq("owner_id", self.owner_id)
            .execute()
        )
        if not course_response.data:
            raise HTTPException(status_code=404, detail="Cours introuvable.")
        if course_response.data[0].get("extraction_status") != "extracted":
            raise HTTPException(status_code=409, detail="Le cours doit d'abord être extrait.")

        embedded_count = 0
        scanned_count = 0
        has_more = False
        while scanned_count < MAX_EMBEDDING_BACKFILL_CHUNKS:
            end = min(
                scanned_count + EMBEDDING_BACKFILL_BATCH_SIZE,
                MAX_EMBEDDING_BACKFILL_CHUNKS,
            )
            page_size = end - scanned_count
            response = (
                self.client.table("course_chunks")
                .select("id,text,embedding_model")
                .eq("course_id", str(course_id))
                .eq("owner_id", self.owner_id)
                .order("id")
                .range(offset + scanned_count, offset + end - 1)
                .execute()
            )
            rows = response.data or []
            if not rows:
                break

            pending_rows = [
                row for row in rows if row.get("embedding_model") != self.embedding_model
            ]
            if pending_rows:
                provider = self.embedding_provider or get_embedding_provider(self.embedding_model)
                vectors = provider.embed([str(row["text"]) for row in pending_rows])
                if len(vectors) != len(pending_rows):
                    raise RuntimeError("Embedding count does not match stored chunks.")
                saved = self.client.rpc("save_course_chunk_embeddings", {
                    "target_course_id": str(course_id),
                    "query_model": self.embedding_model,
                    "result_embeddings": [
                        {"chunk_id": str(row["id"]), "embedding": vector}
                        for row, vector in zip(pending_rows, vectors, strict=True)
                    ],
                }).execute().data
                if type(saved) is not int or saved != len(pending_rows):
                    raise RuntimeError("Le nombre de vecteurs enregistrés ne correspond pas aux chunks.")
                embedded_count += saved

            scanned_count += len(rows)
            if len(rows) < page_size:
                break

        if scanned_count >= MAX_EMBEDDING_BACKFILL_CHUNKS:
            next_response = (
                self.client.table("course_chunks")
                .select("id,embedding_model")
                .eq("course_id", str(course_id))
                .eq("owner_id", self.owner_id)
                .order("id")
                .range(
                    offset + scanned_count,
                    offset + scanned_count + EMBEDDING_BACKFILL_BATCH_SIZE - 1,
                )
                .execute()
            )
            has_more = bool(next_response.data)
        return EmbeddingBackfillResult(
            course_id=course_id,
            embedding_model=self.embedding_model,
            embedded_count=embedded_count,
            has_more=has_more,
            next_offset=offset + scanned_count if has_more else None,
        )


def get_course_extraction_service(
    user: AuthenticatedUser = Depends(get_current_user),
) -> CourseExtractionService:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_publishable_key:
        raise HTTPException(status_code=503, detail="Stockage documentaire non configure.")
    client = create_client(
        settings.supabase_url,
        settings.supabase_publishable_key,
        options=ClientOptions(headers={"Authorization": f"Bearer {user.access_token}"}),
    )
    return CourseExtractionService(
        client,
        owner_id=user.id,
        embedding_model=settings.embedding_model,
        embeddings_enabled=settings.hybrid_search_enabled,
    )


def get_course_study_generator() -> OpenAICompatibleAnswerGenerator:
    settings = get_settings()
    if settings.llm_provider == "disabled":
        raise HTTPException(status_code=503, detail="Le service IA n'est pas configuré.")
    if settings.llm_provider != "openai-compatible" or not settings.llm_base_url or not settings.llm_model:
        raise HTTPException(status_code=503, detail="Configuration du fournisseur IA incomplète.")
    return OpenAICompatibleAnswerGenerator(settings)


@router.post("/{course_id}/extract", response_model=ExtractionResult)
def extract_course(
    course_id: UUID,
    service: CourseExtractionService = Depends(get_course_extraction_service),
) -> ExtractionResult:
    try:
        return service.extract(course_id)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Enregistrement de l'extraction impossible. Reessayez.") from exc


def _citations_for_refs(refs: list[str], sources: list[RetrievedChunk]) -> list[Citation]:
    source_refs = {f"S{index}": source for index, source in enumerate(sources, start=1)}
    citations = []
    for reference in refs:
        source = source_refs.get(reference)
        if source is not None:
            citations.append(Citation(
                source_id=source.metadata.source_id,
                excerpt=source.text,
                score=source.score,
                page_number=source.metadata.page_number,
                locator_type=source.metadata.locator_type,
                locator=source.metadata.locator,
            ))
    return citations


@router.post("/{course_id}/study", response_model=CourseStudyResponse)
def study_course(
    course_id: UUID,
    request: CourseStudyRequest,
    service: CourseExtractionService = Depends(get_course_extraction_service),
    generator: OpenAICompatibleAnswerGenerator = Depends(get_course_study_generator),
) -> CourseStudyResponse:
    try:
        sources = service.study_sources(course_id)
        generated: GeneratedCourseStudy = generator.generate_course_study(request.mode, sources)
        if request.mode == "quiz" and len(generated.questions) != 5:
            raise HTTPException(status_code=502, detail="L'agent n'a pas produit les cinq questions attendues.")
        questions = [CourseStudyQuestion(
            question=question.question,
            choices=question.choices,
            correct_index=question.correct_index,
            explanation=question.explanation,
            citations=_citations_for_refs(question.citation_refs, sources),
        ) for question in generated.questions] if request.mode == "quiz" else []
        return CourseStudyResponse(
            course_id=course_id,
            mode=request.mode,
            summary=generated.summary,
            summary_citations=_citations_for_refs(generated.summary_citation_refs, sources),
            questions=questions,
        )
    except HTTPException:
        raise
    except GenerationError as exc:
        raise HTTPException(status_code=502, detail="L'agent n'a pas pu créer le support de révision.") from exc
    except Exception as exc:
        logger.exception("Course study generation failed.")
        raise HTTPException(status_code=502, detail="La génération du support de révision a échoué.") from exc


def _backfill_http_error(exc: Exception) -> HTTPException:
    logger.exception("Course embedding backfill failed.", exc_info=exc)
    error_text = f"{getattr(exc, 'code', '')} {exc}".lower()
    missing_schema_markers = (
        "pgrst202",
        "pgrst204",
        "pgrst205",
        "42p01",
        "42703",
        "42883",
        "schema cache",
        "does not exist",
    )
    if any(marker in error_text for marker in missing_schema_markers):
        return HTTPException(
            status_code=503,
            detail=(
                "La migration hybride manque dans Supabase. Applique "
                "backend/sql/course_hybrid_search.sql, puis réessaie."
            ),
        )
    return HTTPException(status_code=502, detail="Indexation hybride impossible. Réessaie.")


@router.post("/{course_id}/embeddings/backfill", response_model=EmbeddingBackfillResult)
def backfill_course_embeddings(
    course_id: UUID,
    offset: int = Query(default=0, ge=0),
    service: CourseExtractionService = Depends(get_course_extraction_service),
) -> EmbeddingBackfillResult:
    try:
        return service.backfill_embeddings(course_id, offset)
    except HTTPException:
        raise
    except Exception as exc:
        raise _backfill_http_error(exc) from exc