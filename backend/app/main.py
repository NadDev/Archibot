from __future__ import annotations

import logging
import re
import unicodedata
from datetime import UTC, datetime

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from .assistant import (
    AnswerGenerator,
    GenerationError,
    GeneratedAssistantAnswer,
    GeneratedProjectExercise,
    GeneratedProjectExerciseCorrection,
    GeneratedSection,
    OpenAICompatibleAnswerGenerator,
)
from .auth import AuthenticatedUser, get_current_user
from .chunk_store import InMemoryChunkStore, SupabaseChunkStore
from .config import get_settings
from .embeddings import get_embedding_provider
from .retrieval import reciprocal_rank_fusion, retrieve_chunks
from .upload.courses import router as courses_router
from .upload.project_documents import router as project_documents_router
from .schemas import (
    AskRequest,
    IngestRequest,
    IngestResponse,
    AssistantResponse,
    Citation,
    ProjectExerciseCorrectionRequest,
    ProjectExerciseCorrectionResponse,
    ProjectExerciseGenerateRequest,
    ProjectExerciseGenerateResponse,
    ProjectContext,
    ChunkVisibility,
    ResponseSection,
    RetrievedChunk,
    RetrievalQuery,
    RetrievalResponse,
    SourceType,
)

app = FastAPI(title="Archibot API", version="0.1.0")
app.include_router(courses_router)
app.include_router(project_documents_router)
settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins),
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


_memory_chunk_stores: dict[str, InMemoryChunkStore] = {}
logger = logging.getLogger(__name__)


def _chunk_store_for(user: AuthenticatedUser) -> InMemoryChunkStore | SupabaseChunkStore:
    if settings.supabase_url and settings.supabase_publishable_key:
        return SupabaseChunkStore(settings, access_token=user.access_token)
    if user.id not in _memory_chunk_stores:
        _memory_chunk_stores[user.id] = InMemoryChunkStore([])
    return _memory_chunk_stores[user.id]


def _retrieve_for_user(query: RetrievalQuery, user: AuthenticatedUser) -> list[RetrievedChunk]:
    store = _chunk_store_for(user)
    chunks = store.list_chunks(
        project_id=query.project_id,
        owner_id=user.id,
        locality=query.locality,
    )
    lexical_items = retrieve_chunks(query=query, chunks=chunks)
    if not settings.hybrid_search_enabled or not isinstance(store, SupabaseChunkStore):
        return lexical_items

    try:
        query_embedding = get_embedding_provider(settings.embedding_model).embed([query.question])[0]
        hybrid_items = store.search_hybrid_course_chunks(
            project_id=query.project_id,
            question=query.question,
            query_embedding=query_embedding,
            embedding_model=settings.embedding_model,
            limit=max(query.top_k * 4, 20),
        )
    except Exception:
        logger.exception("Hybrid course retrieval failed; falling back to lexical retrieval.")
        return lexical_items
    return reciprocal_rank_fusion([lexical_items, hybrid_items], top_k=query.top_k)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/v1/demo-response", response_model=AssistantResponse)
def demo_response() -> AssistantResponse:
    now = datetime.now(UTC).isoformat()
    return AssistantResponse(
        schema_version="v1",
        cours=ResponseSection(
            text="Definition extraite des cours de l'etudiant.",
            citations=[
                Citation(
                    source_id="course-archi-01",
                    excerpt="Le plan masse organise les volumes sur la parcelle.",
                    score=0.91,
                )
            ],
        ),
        regle_generale=ResponseSection(
            text="En regle generale, la coherence site-programme-pratique guide les choix.",
            citations=[],
        ),
        source_reglementaire_locale=ResponseSection(
            text="Aucune source reglementaire locale disponible.",
            citations=[],
        ),
        warning_no_source=f"Aucune source locale disponible a {now}",
    )


@app.post("/v1/retrieval/search", response_model=RetrievalResponse)
def retrieval_search(
    query: RetrievalQuery,
    user: AuthenticatedUser = Depends(get_current_user),
) -> RetrievalResponse:
    items = _retrieve_for_user(query, user)
    return RetrievalResponse(total=len(items), items=items)


@app.post("/v1/ingestion/chunks", response_model=IngestResponse)
def ingestion_chunks(
    payload: IngestRequest,
    user: AuthenticatedUser = Depends(get_current_user),
) -> IngestResponse:
    chunks = [(chunk.text, chunk.metadata) for chunk in payload.chunks]
    if any(chunk.metadata.visibility.value != "private" for chunk in payload.chunks):
        raise HTTPException(status_code=403, detail="User ingestion is limited to private chunks.")
    if any(chunk.metadata.source_type == SourceType.PROJECT_DOCUMENT for chunk in payload.chunks):
        raise HTTPException(
            status_code=403,
            detail="Project document chunks can only be created by the extraction workflow.",
        )
    try:
        inserted = _chunk_store_for(user).add_chunks(chunks, owner_id=user.id)
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail="Echec d'insertion des chunks (table/policy Supabase a verifier).",
        ) from exc
    return IngestResponse(inserted=inserted)


def _first_by_source(items: list[RetrievedChunk], source_type: SourceType) -> RetrievedChunk | None:
    for item in items:
        if item.metadata.source_type == source_type:
            return item
    return None


def get_answer_generator() -> AnswerGenerator | None:
    if settings.llm_provider == "disabled":
        return None
    if settings.llm_provider != "openai-compatible":
        raise HTTPException(status_code=503, detail="Fournisseur IA non pris en charge.")
    if not settings.llm_base_url or not settings.llm_model:
        raise HTTPException(status_code=503, detail="Configuration du fournisseur IA incomplète.")
    return OpenAICompatibleAnswerGenerator(settings)


def _citation_for(item: RetrievedChunk) -> Citation:
    return Citation(
        source_id=item.metadata.source_id,
        excerpt=item.text,
        score=item.score,
        page_number=item.metadata.page_number,
        locator_type=item.metadata.locator_type,
        locator=item.metadata.locator,
    )


def _generated_section(
    section: GeneratedSection,
    source_type: SourceType,
    source_refs: dict[str, RetrievedChunk],
) -> ResponseSection:
    citations: list[Citation] = []
    for reference in section.citation_refs:
        item = source_refs.get(reference)
        if item and item.metadata.source_type == source_type:
            citations.append(_citation_for(item))
    if not citations and source_type is not SourceType.GENERAL:
        text = {
            SourceType.COURSE: "Aucun passage de cours pertinent ne permet d'etayer cette reponse.",
            SourceType.GENERAL: "Aucune source generale pertinente ne permet d'etayer cette reponse.",
            SourceType.LOCAL_REGULATION: "Aucune source reglementaire locale pertinente ne permet d'etayer cette reponse.",
            SourceType.PROJECT_DOCUMENT: "Aucun document de projet pertinent ne permet d'etayer cette reponse.",
        }[source_type]
        return ResponseSection(text=text, citations=[])
    return ResponseSection(text=section.text, citations=citations)


def _generated_response(
    items: list[RetrievedChunk], generated: GeneratedAssistantAnswer
) -> AssistantResponse:
    source_refs = {f"S{index}": item for index, item in enumerate(items[:10], start=1)}
    course = _generated_section(generated.cours, SourceType.COURSE, source_refs)
    general = _generated_section(generated.regle_generale, SourceType.GENERAL, source_refs)
    local = _generated_section(generated.source_reglementaire_locale, SourceType.LOCAL_REGULATION, source_refs)
    project_documents = _generated_section(generated.documents_projet, SourceType.PROJECT_DOCUMENT, source_refs)
    warnings = [generated.warning_no_source] if generated.warning_no_source else []
    if not course.citations:
        warnings.append("Aucun passage de cours ne source cette réponse.")
    if not local.citations:
        local = ResponseSection(
            text="Aucune source reglementaire locale pertinente n'a ete retrouvee.",
            citations=[],
        )
        warnings.append("Aucune source reglementaire locale disponible pour cette requete.")
    warning = " ".join(dict.fromkeys(warnings)) or None
    return AssistantResponse(
        schema_version="v1",
        cours=course,
        regle_generale=general,
        source_reglementaire_locale=local,
        documents_projet=project_documents,
        warning_no_source=warning,
        generation_status="generated",
    )


@app.post("/v1/assistant/answer", response_model=AssistantResponse)
def assistant_answer(
    request: AskRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    answer_generator: AnswerGenerator | None = Depends(get_answer_generator),
) -> AssistantResponse:
    if request.image_attachments and not settings.llm_vision_enabled:
        raise HTTPException(
            status_code=503,
            detail="L’analyse d’image n’est pas activée pour le fournisseur IA configuré.",
        )
    if request.image_attachments and answer_generator is None:
        raise HTTPException(
            status_code=503,
            detail="Un fournisseur IA compatible avec les images est requis pour cette demande.",
        )

    previous_questions = [
        message.content
        for message in request.conversation_history
        if message.role == "user"
    ][-2:]
    retrieval_question = " ".join([*previous_questions, request.question])
    items = _retrieve_for_user(
        RetrievalQuery(
            question=retrieval_question,
            project_id=request.project_id,
            top_k=request.top_k,
            locality=request.locality,
        ),
        user,
    )

    cours_item = _first_by_source(items, SourceType.COURSE)
    general_item = _first_by_source(items, SourceType.GENERAL)
    local_item = _first_by_source(items, SourceType.LOCAL_REGULATION)
    project_document_item = _first_by_source(items, SourceType.PROJECT_DOCUMENT)

    cours_section = ResponseSection(
        text=(cours_item.text if cours_item else "Aucun passage de cours pertinent trouve."),
        citations=([_citation_for(cours_item)] if cours_item else []),
    )
    project_documents_section = ResponseSection(
        text=(
            project_document_item.text
            if project_document_item
            else "Aucun document de projet pertinent n'a été retrouvé."
        ),
        citations=([_citation_for(project_document_item)] if project_document_item else []),
    )

    if answer_generator is not None:
        generation_question = request.question
        if request.conversation_history:
            history = "\n".join(
                f"{'Étudiant' if message.role == 'user' else 'ArchiProf'}: {message.content}"
                for message in request.conversation_history
            )
            generation_question = (
                "Historique récent de la conversation (contexte uniquement, pas une source):\n"
                f"{history}\n\nQuestion actuelle de l'étudiant: {request.question}"
            )
        if request.project_context:
            context = request.project_context
            generation_question = (
                "Contexte du projet:\n"
                f"Nom: {context.name}\nType: {context.project_type}\n"
                f"Lieu: {context.location or 'non précisé'}\nRésumé: {context.summary or 'non précisé'}\n\n"
                f"{generation_question}"
            )
        try:
            if request.image_attachments:
                generated = answer_generator.generate(
                    generation_question,
                    items,
                    request.image_attachments,
                )
            else:
                generated = answer_generator.generate(generation_question, items)
        except GenerationError as exc:
            raise HTTPException(
                status_code=502,
                detail="Le service de réponse IA est temporairement indisponible.",
            ) from exc
        return _generated_response(items, generated)

    general_section = ResponseSection(
        text=(
            general_item.text
            if general_item
            else "Aucune regle generale pertinente trouvee."
        ),
        citations=([_citation_for(general_item)] if general_item else []),
    )

    if local_item:
        local_section = ResponseSection(
            text=local_item.text,
            citations=[_citation_for(local_item)],
        )
        warning = None
    else:
        local_section = ResponseSection(
            text="Aucune source reglementaire locale disponible pour cette requete.",
            citations=[],
        )
        warning = "Aucune source reglementaire locale disponible pour cette requete."

    return AssistantResponse(
        schema_version="v1",
        cours=cours_section,
        regle_generale=general_section,
        source_reglementaire_locale=local_section,
        documents_projet=project_documents_section,
        warning_no_source=warning,
        generation_status="retrieval_only" if items else "no_sources",
    )


def get_project_exercise_generator() -> OpenAICompatibleAnswerGenerator | None:
    if settings.llm_provider == "disabled":
        return None
    if settings.llm_provider != "openai-compatible":
        raise HTTPException(status_code=503, detail="Fournisseur IA non pris en charge.")
    if not settings.llm_base_url or not settings.llm_model:
        return None
    return OpenAICompatibleAnswerGenerator(settings)


def _retrieve_project_document_chunks(
    project_id: str,
    question: str,
    user: AuthenticatedUser,
    document_id: str | None = None,
) -> list[RetrievedChunk]:
    query = RetrievalQuery(question=question, project_id=project_id, top_k=20, min_score=0.0)
    store = _chunk_store_for(user)
    chunks = store.list_chunks(project_id=project_id, owner_id=user.id)
    project_documents = [
        chunk for chunk in chunks
        if chunk[1].source_type == SourceType.PROJECT_DOCUMENT
        and chunk[1].project_id == project_id
        and chunk[1].visibility == ChunkVisibility.PRIVATE
        and (document_id is None or chunk[1].source_id == document_id)
    ]
    return retrieve_chunks(query=query, chunks=project_documents)[:10]


def _project_context_text(context: ProjectContext) -> str:
    return (
        f"Nom: {context.name}\nType: {context.project_type}\n"
        f"Lieu: {context.location or 'non précisé'}\nRésumé: {context.summary or 'non précisé'}"
    )


def _is_social_greeting(question: str) -> bool:
    normalized = unicodedata.normalize("NFKD", question.lower())
    normalized = "".join(character for character in normalized if not unicodedata.combining(character))
    normalized = " ".join(re.sub(r"[^\w\s]", " ", normalized).split())
    return re.fullmatch(
        r"(?:yo|salut|bonjour|bonsoir|coucou|hello|hey|hi)(?: (?:ca va|comment ca va|comment vas tu|comment allez vous))?"
        r"|(?:ca va|comment ca va|comment vas tu|comment allez vous)",
        normalized,
    ) is not None


def _exercise_citations(refs: list[str], sources: list[RetrievedChunk]) -> list[Citation]:
    citation_by_ref = {
        f"S{index}": _citation_for(source)
        for index, source in enumerate(sources, start=1)
    }
    return [citation_by_ref[ref] for ref in dict.fromkeys(refs) if ref in citation_by_ref]


@app.post(
    "/v1/projects/{project_id}/exercises/generate",
    response_model=ProjectExerciseGenerateResponse,
)
def generate_project_exercise(
    project_id: str,
    request: ProjectExerciseGenerateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    generator: OpenAICompatibleAnswerGenerator | None = Depends(get_project_exercise_generator),
) -> ProjectExerciseGenerateResponse:
    context_text = _project_context_text(request.project_context)
    topic = request.topic.strip()
    source_question = request.source_question.strip()
    if request.source_mode == "document" and not request.document_id:
        raise HTTPException(status_code=422, detail="Choisis un document extrait pour cet exercice.")
    if request.source_mode == "question" and len(source_question) < 3:
        raise HTTPException(status_code=422, detail="Choisis ou écris une question de départ.")
    if request.source_mode == "question" and _is_social_greeting(source_question):
        raise HTTPException(
            status_code=422,
            detail="Cette question ne permet pas de créer un exercice d’architecture. Pose une question sur ton projet, ses usages ou un choix de conception.",
        )
    use_documents = request.source_mode != "question" or request.include_documents
    sources = _retrieve_project_document_chunks(
        project_id,
        f"{context_text}\nObjectif: {request.focus}\nSujet: {topic}\nQuestion: {source_question}",
        user,
        document_id=request.document_id if request.source_mode == "document" else None,
    ) if use_documents else []
    if request.source_mode == "document" and not sources:
        raise HTTPException(
            status_code=409,
            detail="Le document choisi n'a pas encore de texte extrait. Lance son extraction dans Documents.",
        )
    if generator is None:
        raise HTTPException(status_code=503, detail="La génération des exercices n'est pas activée.")
    try:
        generated: GeneratedProjectExercise = generator.generate_project_exercise(
            context_text,
            request.focus,
            sources,
            topic=topic,
            source_question=source_question,
        )
    except GenerationError as exc:
        raise HTTPException(status_code=502, detail="L'agent n'a pas pu créer l'exercice.") from exc
    citations = _exercise_citations(generated.citation_refs, sources)
    if sources and not citations:
        raise HTTPException(status_code=502, detail="L'exercice généré ne cite aucun document du projet.")
    return ProjectExerciseGenerateResponse(
        project_id=project_id,
        title=generated.title,
        prompt=generated.prompt,
        objective=generated.objective,
        difficulty=generated.difficulty,
        criteria=generated.criteria,
        citations=citations,
    )


@app.post(
    "/v1/projects/{project_id}/exercises/correction",
    response_model=ProjectExerciseCorrectionResponse,
)
def correct_project_exercise(
    project_id: str,
    request: ProjectExerciseCorrectionRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    generator: OpenAICompatibleAnswerGenerator | None = Depends(get_project_exercise_generator),
) -> ProjectExerciseCorrectionResponse:
    context_text = _project_context_text(request.project_context)
    source_question = request.source_question.strip()
    if request.source_mode == "document" and not request.document_id:
        raise HTTPException(status_code=422, detail="Le document de l'exercice est manquant.")
    use_documents = request.source_mode != "question" or request.include_documents
    sources = _retrieve_project_document_chunks(
        project_id,
        f"{source_question}\n{request.exercise_prompt}\n{' '.join(request.criteria)}",
        user,
        document_id=request.document_id if request.source_mode == "document" else None,
    ) if use_documents else []
    if request.source_mode == "document" and not sources:
        raise HTTPException(
            status_code=409,
            detail="Le document de l'exercice n'est plus disponible pour corriger la réponse.",
        )
    if generator is None:
        raise HTTPException(status_code=503, detail="La génération des exercices n'est pas activée.")
    try:
        generated: GeneratedProjectExerciseCorrection = generator.correct_project_exercise(
            context_text,
            request.exercise_prompt,
            request.criteria,
            request.student_answer,
            sources,
        )
    except GenerationError as exc:
        raise HTTPException(status_code=502, detail="L'agent n'a pas pu corriger la réponse.") from exc
    return ProjectExerciseCorrectionResponse(
        feedback=generated.feedback,
        strengths=generated.strengths,
        next_steps=generated.next_steps,
        citations=_exercise_citations(generated.citation_refs, sources),
    )
