from __future__ import annotations

from dataclasses import dataclass
from functools import partial
from typing import Any, Callable, Literal

from ..extraction import (
    DocumentChunk,
    DocumentProcessingError,
    extract_doc_chunks,
    extract_docx_chunks,
    extract_epub_chunks,
    extract_image_chunks,
    extract_pdf_chunks,
    extract_ppt_chunks,
    extract_pptx_chunks,
)


MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
EXTRACTORS: dict[str, tuple[str, Callable[..., list[DocumentChunk]]]] = {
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


@dataclass
class ProcessedDocument:
    status: Literal["extracted", "failed", "unsupported", "image_only"]
    error: str | None
    document_format: str
    chunks: list[DocumentChunk]
    report: dict[str, Any]


def should_download_document(content_type: str, file_size: int) -> bool:
    return content_type in EXTRACTORS and 0 < file_size <= MAX_DOCUMENT_BYTES


def process_document_bytes(
    content_type: str,
    file_size: int,
    document_bytes: bytes,
) -> ProcessedDocument:
    report: dict[str, Any] = {
        "schema_version": 1,
        "duration_ms": 0,
        "source_count": 0,
        "ocr_page_count": 0,
        "average_ocr_confidence": None,
        "pages": [],
        "error": None,
    }
    chunks: list[DocumentChunk] = []
    extraction_format = EXTRACTORS.get(content_type)
    if extraction_format is None:
        status: Literal["extracted", "failed", "unsupported", "image_only"] = "unsupported"
        error = "Extraction non disponible pour ce format."
        document_format = "unsupported"
    elif not 0 < file_size <= MAX_DOCUMENT_BYTES:
        status = "failed"
        error = "Le document doit faire entre 1 octet et 50 Mo."
        document_format = extraction_format[0]
    elif len(document_bytes) > MAX_DOCUMENT_BYTES:
        status = "failed"
        error = "Le document depasse 50 Mo."
        document_format = extraction_format[0]
    else:
        document_format, extractor = extraction_format
        try:
            if document_format in {"pdf", "png", "jpeg", "webp"}:
                chunks = extractor(document_bytes, report=report)
            else:
                chunks = extractor(document_bytes)
            if document_format in {"png", "jpeg", "webp"} and not chunks:
                status = "image_only"
                report["image_only"] = True
            else:
                status = "extracted"
            if report["source_count"] == 0:
                report["source_count"] = len({
                    (chunk.locator_type, chunk.source_order) for chunk in chunks
                })
            error = None
        except DocumentProcessingError as exc:
            status = "failed"
            error = str(exc)
            chunks = []

    report["error"] = error
    report["ocr_page_count"] = len(report["pages"])
    confidences = [
        page["confidence"]
        for page in report["pages"]
        if page["confidence"] is not None
    ]
    if confidences:
        report["average_ocr_confidence"] = round(sum(confidences) / len(confidences), 3)
    return ProcessedDocument(status, error, document_format, chunks, report)
