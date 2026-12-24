from __future__ import annotations

import base64
import binascii
from datetime import datetime
from enum import Enum
from typing import List, Literal, Optional

from pydantic import BaseModel, Field, field_validator


class SourceType(str, Enum):
    COURSE = "course"
    PROJECT_DOCUMENT = "project_document"
    GENERAL = "general"
    LOCAL_REGULATION = "local_regulation"


class ChunkVisibility(str, Enum):
    PRIVATE = "private"
    SHARED = "shared"


class ChunkMetadata(BaseModel):
    source_type: SourceType
    source_id: str = Field(min_length=1)
    project_id: str = Field(min_length=1)
    doc_version: str = Field(min_length=1)
    locality: Optional[str] = None
    page_number: Optional[int] = Field(default=None, ge=1)
    chunk_index: Optional[int] = Field(default=None, ge=1)
    locator_type: Optional[Literal["page", "slide", "section", "chapter", "image"]] = None
    locator: Optional[str] = Field(default=None, min_length=1, max_length=500)
    source_order: Optional[int] = Field(default=None, ge=1)
    ingested_at: datetime
    visibility: ChunkVisibility = ChunkVisibility.PRIVATE


class Citation(BaseModel):
    source_id: str = Field(min_length=1)
    excerpt: str = Field(min_length=1)
    score: float = Field(ge=0.0, le=1.0)
    page_number: Optional[int] = Field(default=None, ge=1)
    locator_type: Optional[Literal["page", "slide", "section", "chapter", "image"]] = None
    locator: Optional[str] = Field(default=None, min_length=1, max_length=500)


class ResponseSection(BaseModel):
    text: str = Field(min_length=1)
    citations: List[Citation] = Field(default_factory=list)


class AssistantResponse(BaseModel):
    schema_version: str = Field(default="v1")
    cours: ResponseSection
    regle_generale: ResponseSection
    source_reglementaire_locale: ResponseSection
    documents_projet: ResponseSection = Field(
        default_factory=lambda: ResponseSection(text="Aucun document de projet pertinent n'a été retrouvé.")
    )
    warning_no_source: Optional[str] = None
    generation_status: Literal["generated", "retrieval_only", "no_sources"] = "retrieval_only"


class RetrievalQuery(BaseModel):
    question: str = Field(min_length=3)
    project_id: str = Field(min_length=1)
    top_k: int = Field(default=5, ge=1, le=20)
    locality: Optional[str] = None
    min_score: float = Field(default=0.05, ge=0.0, le=1.0)


class RetrievedChunk(BaseModel):
    text: str = Field(min_length=1)
    metadata: ChunkMetadata
    score: float = Field(ge=0.0, le=1.0)


class RetrievalResponse(BaseModel):
    total: int = Field(ge=0)
    items: List[RetrievedChunk] = Field(default_factory=list)


class ProjectContext(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    project_type: str = Field(min_length=1, max_length=100)
    location: Optional[str] = Field(default=None, max_length=200)
    summary: str = Field(default="", max_length=1000)


class ProjectExerciseGenerateRequest(BaseModel):
    project_context: ProjectContext
    focus: str = Field(default="un enjeu du projet", min_length=3, max_length=200)
    topic: str = Field(default="", max_length=300)
    source_mode: Literal["project", "document", "question"] = "project"
    document_id: Optional[str] = Field(default=None, min_length=1, max_length=200)
    source_question: str = Field(default="", max_length=2000)
    include_documents: bool = True


class ProjectExerciseGenerateResponse(BaseModel):
    project_id: str
    title: str
    prompt: str
    objective: str
    difficulty: Literal["débutant", "intermédiaire", "avancé"]
    criteria: List[str]
    citations: List[Citation] = Field(default_factory=list)


class ProjectExerciseCorrectionRequest(BaseModel):
    project_context: ProjectContext
    exercise_prompt: str = Field(min_length=20, max_length=1200)
    criteria: List[str] = Field(min_length=2, max_length=5)
    student_answer: str = Field(min_length=1, max_length=4000)
    source_mode: Literal["project", "document", "question"] = "project"
    document_id: Optional[str] = Field(default=None, min_length=1, max_length=200)
    source_question: str = Field(default="", max_length=2000)
    include_documents: bool = True


class ProjectExerciseCorrectionResponse(BaseModel):
    feedback: str
    strengths: List[str] = Field(default_factory=list)
    next_steps: List[str] = Field(default_factory=list)
    citations: List[Citation] = Field(default_factory=list)


class ImageAttachment(BaseModel):
    content_type: Literal["image/jpeg", "image/png", "image/webp"]
    data: str = Field(min_length=1, max_length=7_000_000)

    @field_validator("data")
    @classmethod
    def validate_image_data(cls, value: str) -> str:
        try:
            decoded = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("Image data must be valid base64.") from exc
        if not decoded or len(decoded) > 5 * 1024 * 1024:
            raise ValueError("Image must be no larger than 5 MiB.")
        return value


class ConversationMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class AskRequest(BaseModel):
    question: str = Field(min_length=3)
    project_id: str = Field(min_length=1)
    top_k: int = Field(default=5, ge=1, le=20)
    locality: Optional[str] = None
    project_context: Optional[ProjectContext] = None
    image_attachments: List[ImageAttachment] = Field(default_factory=list, max_length=3)
    conversation_history: List[ConversationMessage] = Field(default_factory=list, max_length=16)


class IngestChunk(BaseModel):
    text: str = Field(min_length=1)
    metadata: ChunkMetadata


class IngestRequest(BaseModel):
    chunks: List[IngestChunk] = Field(min_length=1)


class IngestResponse(BaseModel):
    inserted: int = Field(ge=0)
