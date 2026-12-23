from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from app.auth import AuthenticatedUser, get_current_user
from app.assistant import GeneratedCourseStudy, GeneratedStudyQuestion
from app.chunk_store import InMemoryChunkStore
from app.main import _memory_chunk_stores, app
from app.schemas import ChunkMetadata, RetrievedChunk, SourceType
from app.upload.courses import CourseExtractionService, get_course_extraction_service, get_course_study_generator
from app.upload.project_documents import ProjectDocumentExtractionService, get_project_document_extraction_service
from test_document_processing import FakeCourseClient, FakeProjectDocumentClient, _pdf_with_text

client = TestClient(app)


@pytest.fixture(autouse=True)
def authenticate_test_client():
    demo_chunks = [
        (
            "Le plan masse organise les volumes et les retraits selon le contexte du site.",
            ChunkMetadata(
                source_type=SourceType.COURSE,
                source_id="course-archi-01",
                project_id="demo-project",
                doc_version="v1",
                ingested_at=datetime(2026, 9, 28, tzinfo=UTC),
            ),
        ),
        (
            "En regle generale, la relation site-programme-usages doit rester coherente.",
            ChunkMetadata(
                source_type=SourceType.GENERAL,
                source_id="general-knowledge-01",
                project_id="demo-project",
                doc_version="v1",
                ingested_at=datetime(2026, 9, 28, tzinfo=UTC),
            ),
        ),
        (
            "Le PLU de Lyon impose des hauteurs maximales selon la zone UAb.",
            ChunkMetadata(
                source_type=SourceType.LOCAL_REGULATION,
                source_id="plu-lyon-uab",
                project_id="demo-project",
                doc_version="v1",
                locality="lyon",
                ingested_at=datetime(2026, 9, 28, tzinfo=UTC),
            ),
        ),
        (
            "Le PLU de Nantes fixe des regles d'implantation en limite separative.",
            ChunkMetadata(
                source_type=SourceType.LOCAL_REGULATION,
                source_id="plu-nantes-limite",
                project_id="demo-project",
                doc_version="v1",
                locality="nantes",
                ingested_at=datetime(2026, 9, 28, tzinfo=UTC),
            ),
        ),
    ]
    _memory_chunk_stores["test-user"] = InMemoryChunkStore(
        demo_chunks,
        default_owner_id="test-user",
    )
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        id="test-user",
        access_token="test-token",
    )
    yield
    app.dependency_overrides.clear()
    _memory_chunk_stores.pop("test-user", None)


def test_health() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_api_allows_configured_frontend_preflight() -> None:
    response = client.options(
        "/v1/retrieval/search",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "authorization" in response.headers["access-control-allow-headers"].lower()


def test_retrieval_requires_authentication() -> None:
    app.dependency_overrides.clear()

    response = client.post(
        "/v1/retrieval/search",
        json={"question": "plan masse", "project_id": "demo-project"},
    )

    assert response.status_code == 401


def test_course_extraction_requires_authentication() -> None:
    app.dependency_overrides.clear()
    response = client.post("/v1/courses/00000000-0000-0000-0000-000000000001/extract")
    assert response.status_code == 401


def test_project_document_extraction_requires_authentication() -> None:
    app.dependency_overrides.clear()
    response = client.post(
        "/v1/projects/00000000-0000-0000-0000-000000000010/"
        "documents/00000000-0000-0000-0000-000000000011/extract"
    )
    assert response.status_code == 401


def test_project_document_extraction_endpoint_returns_saved_result() -> None:
    storage_client = FakeProjectDocumentClient(_pdf_with_text("project document content"), owner_id="test-user")
    app.dependency_overrides[get_project_document_extraction_service] = lambda: ProjectDocumentExtractionService(
        storage_client,
        "test-user",
    )

    response = client.post(
        "/v1/projects/00000000-0000-0000-0000-000000000010/"
        "documents/00000000-0000-0000-0000-000000000011/extract"
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "extracted"
    assert body["chunk_count"] == 1
    assert body["document_id"] == "00000000-0000-0000-0000-000000000011"
    assert storage_client.saved["target_project_id"] == "00000000-0000-0000-0000-000000000010"


def test_course_study_endpoint_uses_only_valid_course_citations() -> None:
    course_id = "00000000-0000-0000-0000-000000000001"
    source = RetrievedChunk(
        text="La ventilation traversante améliore le confort thermique.",
        metadata=ChunkMetadata(
            source_type=SourceType.COURSE,
            source_id=course_id,
            project_id=f"course:{course_id}",
            doc_version="extracted-v1",
            page_number=2,
            locator_type="page",
            locator="Page 2",
            ingested_at=datetime(2026, 11, 5, tzinfo=UTC),
        ),
        score=1.0,
    )

    class FakeStudyService:
        def study_sources(self, requested_course_id):
            assert str(requested_course_id) == course_id
            return [source]

    class FakeStudyGenerator:
        def generate_course_study(self, mode, sources):
            assert sources == [source]
            question = GeneratedStudyQuestion(
                question="Quel effet produit la ventilation traversante ?",
                choices=["Rafraîchir l’espace", "Augmenter l’humidité", "Bloquer la lumière", "Réduire la portée"],
                correct_index=0,
                explanation="Le passage cite une amélioration du confort thermique.",
                citation_refs=["S1", "S99"],
            )
            return GeneratedCourseStudy(
                summary="La ventilation traversante améliore le confort thermique.",
                summary_citation_refs=["S1", "S99"],
                questions=[question] * 5 if mode == "quiz" else [],
            )

    app.dependency_overrides[get_course_extraction_service] = lambda: FakeStudyService()
    app.dependency_overrides[get_course_study_generator] = lambda: FakeStudyGenerator()

    response = client.post(f"/v1/courses/{course_id}/study", json={"mode": "quiz"})

    assert response.status_code == 200
    body = response.json()
    assert body["mode"] == "quiz"
    assert len(body["questions"]) == 5
    assert body["summary_citations"][0]["page_number"] == 2
    assert len(body["summary_citations"]) == 1
    assert len(body["questions"][0]["citations"]) == 1


def test_course_study_endpoint_rejects_incomplete_quiz() -> None:
    course_id = "00000000-0000-0000-0000-000000000001"

    class FakeStudyService:
        def study_sources(self, requested_course_id):
            return [RetrievedChunk(
                text="Extrait de cours.",
                metadata=ChunkMetadata(
                    source_type=SourceType.COURSE,
                    source_id=course_id,
                    project_id=f"course:{course_id}",
                    doc_version="extracted-v1",
                    ingested_at=datetime(2026, 11, 5, tzinfo=UTC),
                ),
                score=1.0,
            )]

    class FakeStudyGenerator:
        def generate_course_study(self, mode, sources):
            return GeneratedCourseStudy(summary="Objectif de révision.", questions=[])

    app.dependency_overrides[get_course_extraction_service] = lambda: FakeStudyService()
    app.dependency_overrides[get_course_study_generator] = lambda: FakeStudyGenerator()

    response = client.post(f"/v1/courses/{course_id}/study", json={"mode": "quiz"})

    assert response.status_code == 502
    assert "cinq questions" in response.json()["detail"]


def test_course_extraction_endpoint_returns_persisted_result() -> None:
    storage_client = FakeCourseClient(_pdf_with_text("first page", "second page"))
    app.dependency_overrides[get_course_extraction_service] = lambda: CourseExtractionService(storage_client, "user-a")
    course_id = storage_client.rows[0]["id"]

    response = client.post(f"/v1/courses/{course_id}/extract")

    assert response.status_code == 200
    body = response.json()
    assert body["course_id"] == course_id
    assert body["status"] == "extracted"
    assert body["chunk_count"] == 2
    assert body["error"] is None
    assert body["report"]["duration_ms"] >= 0
    assert body["report"]["source_count"] == 2
    assert storage_client.saved["result_report"] == body["report"]
    assert len(storage_client.saved["result_chunks"]) == 2


def test_course_extraction_endpoint_masks_persistence_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    storage_client = FakeCourseClient(_pdf_with_text("first page"))

    def fail_save(*args):
        raise RuntimeError("private infrastructure details")

    monkeypatch.setattr(storage_client, "rpc", fail_save)
    app.dependency_overrides[get_course_extraction_service] = lambda: CourseExtractionService(storage_client, "user-a")
    response = client.post(f"/v1/courses/{storage_client.rows[0]['id']}/extract")
    assert response.status_code == 502
    assert "private infrastructure" not in response.text


def test_private_course_chunks_are_not_visible_to_another_user() -> None:
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        id="another-user",
        access_token="another-token",
    )

    response = client.post(
        "/v1/retrieval/search",
        json={"question": "plan masse", "project_id": "demo-project"},
    )

    assert response.status_code == 200
    assert response.json()["total"] == 0


def test_user_cannot_ingest_into_shared_architecture_corpus() -> None:
    response = client.post(
        "/v1/ingestion/chunks",
        json={
            "chunks": [
                {
                    "text": "Connaissance générale de l'architecture",
                    "metadata": {
                        "source_type": "general",
                        "source_id": "architecture-general",
                        "project_id": "architecture-global",
                        "doc_version": "v1",
                        "ingested_at": "2026-10-21T00:00:00Z",
                        "visibility": "shared",
                    },
                }
            ]
        },
    )

    assert response.status_code == 403


def test_retrieval_endpoint_returns_items() -> None:
    payload = {
        "question": "plan masse hauteur",
        "project_id": "demo-project",
        "top_k": 3,
        "locality": "lyon",
    }
    response = client.post("/v1/retrieval/search", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert body["total"] >= 1
    assert len(body["items"]) >= 1


def test_assistant_answer_structure() -> None:
    payload = {
        "question": "hauteur zone UAb",
        "project_id": "demo-project",
        "top_k": 5,
        "locality": "lyon",
    }
    response = client.post("/v1/assistant/answer", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert body["schema_version"] == "v1"
    assert "cours" in body
    assert "regle_generale" in body
    assert "source_reglementaire_locale" in body
    assert "documents_projet" in body
    assert [item["source_id"] for item in body["source_reglementaire_locale"]["citations"]] == ["plu-lyon-uab"]


def test_assistant_generates_general_answer_without_relevant_sources() -> None:
    from app.assistant import GeneratedAssistantAnswer, GeneratedSection
    from app.main import get_answer_generator

    captured: dict[str, object] = {}

    class GeneralAnswerGenerator:
        def generate(self, question, sources, image_attachments=None):
            captured["question"] = question
            captured["sources"] = sources
            return GeneratedAssistantAnswer(
                cours=GeneratedSection(text="Aucun passage de cours pertinent.", citation_refs=[]),
                regle_generale=GeneratedSection(
                    text="Pour réduire les apports solaires, combinez protections extérieures et ventilation.",
                    citation_refs=[],
                ),
                source_reglementaire_locale=GeneratedSection(
                    text="Aucune source réglementaire locale fournie.",
                    citation_refs=[],
                ),
                documents_projet=GeneratedSection(
                    text="Aucun document de projet pertinent.",
                    citation_refs=[],
                ),
            )

    app.dependency_overrides[get_answer_generator] = lambda: GeneralAnswerGenerator()
    response = client.post(
        "/v1/assistant/answer",
        json={
            "question": "Comment réduire la surchauffe estivale d'une maison ?",
            "project_id": "empty-project",
            "conversation_history": [
                {"role": "user", "content": "Je travaille sur une maison à Lyon."},
                {"role": "assistant", "content": "Tu peux étudier les protections solaires."},
            ],
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert "maison à Lyon" in captured["question"]
    assert "Question actuelle" in captured["question"]
    assert captured["sources"] == []
    assert body["generation_status"] == "generated"
    assert "protections extérieures" in body["regle_generale"]["text"]
    assert body["regle_generale"]["citations"] == []


def test_assistant_rejects_oversized_conversation_history() -> None:
    response = client.post(
        "/v1/assistant/answer",
        json={
            "question": "Question actuelle",
            "project_id": "demo-project",
            "conversation_history": [
                {"role": "user", "content": f"Message {index}"}
                for index in range(17)
            ],
        },
    )

    assert response.status_code == 422


def test_project_document_chunks_are_retrieved_and_cited_in_their_section() -> None:
    from app.assistant import GeneratedAssistantAnswer, GeneratedSection
    from app.main import get_answer_generator

    document_id = "00000000-0000-0000-0000-000000000123"
    _memory_chunk_stores["test-user"].add_chunks(
        [
            (
                "The orbital skylight illuminates the west wing of the project.",
                ChunkMetadata(
                    source_type=SourceType.PROJECT_DOCUMENT,
                    source_id=document_id,
                    project_id="demo-project",
                    doc_version="pdf-v1",
                    page_number=2,
                    locator_type="page",
                    locator="Page 2",
                    source_order=2,
                    ingested_at=datetime(2026, 12, 21, tzinfo=UTC),
                ),
            )
        ],
        "test-user",
    )

    class ProjectDocumentGenerator:
        def generate(self, question, sources):
            reference = next(
                f"S{index}"
                for index, source in enumerate(sources, start=1)
                if source.metadata.source_type == SourceType.PROJECT_DOCUMENT
            )
            return GeneratedAssistantAnswer(
                cours=GeneratedSection(text="Aucun extrait de cours pertinent.", citation_refs=[]),
                regle_generale=GeneratedSection(text="Aucune règle générale citée.", citation_refs=[]),
                source_reglementaire_locale=GeneratedSection(text="Aucune règle locale citée.", citation_refs=[]),
                documents_projet=GeneratedSection(
                    text="Le puits de lumière éclaire l’aile ouest.",
                    citation_refs=[reference],
                ),
            )

    app.dependency_overrides[get_answer_generator] = lambda: ProjectDocumentGenerator()
    response = client.post(
        "/v1/assistant/answer",
        json={"question": "orbital skylight west wing", "project_id": "demo-project"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["documents_projet"]["citations"][0]["source_id"] == document_id
    assert body["documents_projet"]["citations"][0]["page_number"] == 2
    assert body["documents_projet"]["citations"][0]["locator"] == "Page 2"


def test_assistant_image_request_requires_vision_configuration(monkeypatch: pytest.MonkeyPatch) -> None:
    from dataclasses import replace

    import app.main as main_module

    monkeypatch.setattr(main_module, "settings", replace(main_module.settings, llm_vision_enabled=False))
    response = client.post(
        "/v1/assistant/answer",
        json={
            "question": "Analyse ce plan",
            "project_id": "demo-project",
            "image_attachments": [{"content_type": "image/png", "data": "aW1hZ2U="}],
        },
    )

    assert response.status_code == 503
    assert "n’est pas activée" in response.json()["detail"]


def test_assistant_image_request_forwards_attachment(monkeypatch: pytest.MonkeyPatch) -> None:
    from dataclasses import replace

    import app.main as main_module
    from app.assistant import GeneratedAssistantAnswer, GeneratedSection
    from app.main import get_answer_generator

    monkeypatch.setattr(main_module, "settings", replace(main_module.settings, llm_vision_enabled=True))
    captured: dict[str, object] = {}

    class ImageGenerator:
        def generate(self, question, sources, image_attachments=None):
            captured["question"] = question
            captured["images"] = image_attachments
            return GeneratedAssistantAnswer(
                cours=GeneratedSection(text="Aucun passage de cours.", citation_refs=[]),
                regle_generale=GeneratedSection(text="Le plan contient une cour centrale.", citation_refs=[]),
                source_reglementaire_locale=GeneratedSection(text="Aucune source locale.", citation_refs=[]),
                documents_projet=GeneratedSection(text="Aucun document de projet pertinent.", citation_refs=[]),
            )

    app.dependency_overrides[get_answer_generator] = lambda: ImageGenerator()
    response = client.post(
        "/v1/assistant/answer",
        json={
            "question": "Analyse ce plan",
            "project_id": "demo-project",
            "image_attachments": [{"content_type": "image/png", "data": "aW1hZ2U="}],
        },
    )

    assert response.status_code == 200
    assert len(captured["images"]) == 1
    assert captured["images"][0].data == "aW1hZ2U="


def test_assistant_answer_cites_course_matching_keywords() -> None:
    response = client.post(
        "/v1/assistant/answer",
        json={
            "question": "plan masse organise volumes retraits",
            "project_id": "demo-project",
            "top_k": 5,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert [item["source_id"] for item in body["cours"]["citations"]] == ["course-archi-01"]
    assert "Le plan masse organise les volumes" in body["cours"]["citations"][0]["excerpt"]
    assert body["regle_generale"]["citations"] == []
    assert body["source_reglementaire_locale"]["citations"] == []


def test_assistant_answer_warns_when_no_local_source() -> None:
    payload = {
        "question": "hauteur zone UAb",
        "project_id": "demo-project",
        "top_k": 5,
        "locality": "marseille",
    }
    response = client.post("/v1/assistant/answer", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert body["source_reglementaire_locale"]["text"]
    assert body["warning_no_source"] is not None


def test_assistant_answer_multi_source_sections_present() -> None:
    payload = {
        "question": "plan masse relation site hauteurs",
        "project_id": "demo-project",
        "top_k": 5,
        "locality": "lyon",
    }
    response = client.post("/v1/assistant/answer", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert body["cours"]["text"]
    assert body["regle_generale"]["text"]
    assert body["source_reglementaire_locale"]["text"]
    assert [item["source_id"] for item in body["cours"]["citations"]] == ["course-archi-01"]
    assert [item["source_id"] for item in body["regle_generale"]["citations"]] == ["general-knowledge-01"]


def test_ingestion_then_retrieval_flow() -> None:
    ingest_payload = {
        "chunks": [
            {
                "text": "Le PLU de Marseille impose des contraintes de hauteur en secteur dense.",
                "metadata": {
                    "source_type": "local_regulation",
                    "source_id": "plu-marseille-hauteur",
                    "project_id": "demo-project",
                    "doc_version": "v1",
                    "page_number": 4,
                    "chunk_index": 1,
                    "locality": "marseille",
                    "ingested_at": "2026-09-28T00:00:00Z",
                },
            }
        ]
    }

    ingest_response = client.post("/v1/ingestion/chunks", json=ingest_payload)
    assert ingest_response.status_code == 200
    assert ingest_response.json()["inserted"] == 1

    retrieval_payload = {
        "question": "hauteur secteur dense",
        "project_id": "demo-project",
        "top_k": 5,
        "locality": "marseille",
    }
    retrieval_response = client.post("/v1/retrieval/search", json=retrieval_payload)
    assert retrieval_response.status_code == 200
    body = retrieval_response.json()
    assert body["total"] >= 1
    assert any(item["metadata"]["locality"] == "marseille" for item in body["items"])
    cited_chunk = next(
        item for item in body["items"] if item["metadata"]["source_id"] == "plu-marseille-hauteur"
    )
    assert cited_chunk["metadata"]["page_number"] == 4
    assert cited_chunk["metadata"]["chunk_index"] == 1


def test_generated_answer_validates_source_refs_and_includes_slide_locator() -> None:
    from app.assistant import GeneratedAssistantAnswer, GeneratedSection
    from app.main import get_answer_generator

    class FixedGenerator:
        def generate(self, question, sources):
            return GeneratedAssistantAnswer(
                cours=GeneratedSection(text="Le pavillon articule ses espaces autour de l'atrium.", citation_refs=["S1", "S99"]),
                regle_generale=GeneratedSection(text="Aucune règle générale ne peut être déduite.", citation_refs=["S1"]),
                source_reglementaire_locale=GeneratedSection(text="Aucune source locale.", citation_refs=[]),
                documents_projet=GeneratedSection(text="Aucun document de projet pertinent.", citation_refs=[]),
            )

    app.dependency_overrides[get_answer_generator] = lambda: FixedGenerator()
    ingest_response = client.post(
        "/v1/ingestion/chunks",
        json={
            "chunks": [
                {
                    "text": "Le pavillon unique articule ses espaces autour d'un atrium central.",
                    "metadata": {
                        "source_type": "course",
                        "source_id": "course-slide-unique",
                        "project_id": "demo-project",
                        "doc_version": "v1",
                        "locator_type": "slide",
                        "locator": "12",
                        "source_order": 12,
                        "ingested_at": "2026-10-28T00:00:00Z",
                    },
                }
            ]
        },
    )
    assert ingest_response.status_code == 200

    response = client.post(
        "/v1/assistant/answer",
        json={"question": "pavillon unique atrium central", "project_id": "demo-project"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["generation_status"] == "generated"
    citations = body["cours"]["citations"]
    assert len(citations) == 1
    assert citations[0]["source_id"] == "course-slide-unique"
    assert citations[0]["locator_type"] == "slide"
    assert citations[0]["locator"] == "12"
    assert body["regle_generale"]["citations"] == []


def test_generated_answer_uses_project_context_without_course_sources() -> None:
    from app.assistant import GeneratedAssistantAnswer, GeneratedSection
    from app.main import get_answer_generator

    captured: dict[str, object] = {}

    class FakeGenerator:
        def generate(self, question, sources):
            captured["question"] = question
            captured["sources"] = sources
            return GeneratedAssistantAnswer(
                cours=GeneratedSection(
                    text="Aucun passage de cours ne permet de répondre.",
                    citation_refs=[],
                ),
                regle_generale=GeneratedSection(
                    text="Pour ce pavillon, privilégie des ouvertures au sud avec une protection solaire adaptée.",
                    citation_refs=[],
                ),
                source_reglementaire_locale=GeneratedSection(
                    text="Aucune règle locale ne peut être vérifiée sans source.",
                    citation_refs=[],
                ),
                documents_projet=GeneratedSection(
                    text="Aucun document de projet pertinent.",
                    citation_refs=[],
                ),
                warning_no_source=None,
            )

    app.dependency_overrides[get_answer_generator] = lambda: FakeGenerator()
    response = client.post(
        "/v1/assistant/answer",
        json={
            "question": "qzxv plmokn",
            "project_id": "demo-project",
            "project_context": {
                "name": "Pavillon des étudiants",
                "project_type": "Équipement public",
                "location": "Lyon",
                "summary": "Un lieu de travail partagé au bord du Rhône.",
            },
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["generation_status"] == "generated"
    assert captured["sources"] == []
    assert "Pavillon des étudiants" in captured["question"]
    assert "Lyon" in captured["question"]
    assert body["regle_generale"]["text"].startswith("Pour ce pavillon")
    assert body["regle_generale"]["citations"] == []
    assert body["cours"]["citations"] == []


def test_openai_compatible_generator_sends_sources_and_parses_structured_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import io
    import json
    from dataclasses import replace

    from app import assistant as assistant_module
    from app.assistant import OpenAICompatibleAnswerGenerator
    from app.config import get_settings
    from app.schemas import ChunkMetadata, RetrievedChunk, SourceType

    answer_json = json.dumps(
        {
            "cours": {"text": "Le plan organise les volumes.", "citation_refs": ["S1"]},
            "regle_generale": {"text": "Aucune règle générale étayée.", "citation_refs": []},
            "source_reglementaire_locale": {"text": "Aucune source locale.", "citation_refs": []},
            "documents_projet": {"text": "Aucun document de projet pertinent.", "citation_refs": []},
            "warning_no_source": None,
        }
    )
    response_body = json.dumps(
        {"choices": [{"message": {"content": answer_json}}]}
    ).encode("utf-8")
    captured: dict[str, object] = {}

    def fake_urlopen(request, timeout):
        captured["url"] = request.full_url
        captured["timeout"] = timeout
        captured["headers"] = request.headers
        captured["payload"] = json.loads(request.data)
        return io.BytesIO(response_body)

    monkeypatch.setattr(assistant_module, "urlopen", fake_urlopen)
    settings = replace(
        get_settings(),
        llm_base_url="https://llm.example/v1",
        llm_api_key="test-key",
        llm_model="test-model",
        llm_timeout_seconds=7,
    )
    source = RetrievedChunk(
        text="Le plan masse organise les volumes.",
        metadata=ChunkMetadata(
            source_type=SourceType.COURSE,
            source_id="course-1",
            project_id="project-1",
            doc_version="v1",
            ingested_at=datetime(2026, 10, 28, tzinfo=UTC),
            page_number=3,
        ),
        score=0.8,
    )

    answer = OpenAICompatibleAnswerGenerator(settings).generate("plan masse", [source])

    assert captured["url"] == "https://llm.example/v1/chat/completions"
    assert captured["timeout"] == 7
    assert captured["headers"]["Authorization"] == "Bearer test-key"
    assert captured["payload"]["model"] == "test-model"
    assert captured["payload"]["max_completion_tokens"] == 1200
    assert captured["payload"]["reasoning_effort"] == "none"
    assert captured["payload"]["response_format"]["type"] == "json_schema"
    assert "[S1]" in captured["payload"]["messages"][1]["content"]
    assert answer.cours.text == "Le plan organise les volumes."


def test_openai_compatible_generator_logs_provider_status_without_error_message(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    import io
    import json
    import logging
    from dataclasses import replace
    from urllib.error import HTTPError

    from app import assistant as assistant_module
    from app.assistant import GenerationError, OpenAICompatibleAnswerGenerator
    from app.config import get_settings

    def fake_urlopen(request, timeout):
        body = json.dumps({
            "error": {
                "message": "Sensitive provider detail must not be logged.",
                "type": "authentication_error",
                "code": "invalid_api_key",
            },
        }).encode("utf-8")
        raise HTTPError(request.full_url, 401, "Unauthorized", None, io.BytesIO(body))

    monkeypatch.setattr(assistant_module, "urlopen", fake_urlopen)
    settings = replace(
        get_settings(),
        llm_base_url="https://llm.example/v1",
        llm_api_key="test-key",
        llm_model="test-model",
    )

    with caplog.at_level(logging.WARNING, logger="app.assistant"):
        with pytest.raises(GenerationError):
            OpenAICompatibleAnswerGenerator(settings).generate("private question", [])

    assert "status=401" in caplog.text
    assert "error_type=authentication_error" in caplog.text
    assert "error_code=invalid_api_key" in caplog.text
    assert "Sensitive provider detail" not in caplog.text
    assert "private question" not in caplog.text
    assert "test-key" not in caplog.text


def test_openai_compatible_generator_sends_image_data(monkeypatch: pytest.MonkeyPatch) -> None:
    import io
    import json
    from dataclasses import replace

    from app import assistant as assistant_module
    from app.assistant import OpenAICompatibleAnswerGenerator
    from app.config import get_settings
    from app.schemas import ImageAttachment

    answer_json = json.dumps({
        "cours": {"text": "Aucun passage de cours.", "citation_refs": []},
        "regle_generale": {"text": "Le plan montre une cour centrale.", "citation_refs": []},
        "source_reglementaire_locale": {"text": "Aucune source locale.", "citation_refs": []},
        "documents_projet": {"text": "Aucun document de projet pertinent.", "citation_refs": []},
        "warning_no_source": None,
    })
    captured: dict[str, object] = {}

    def fake_urlopen(request, timeout):
        captured["payload"] = json.loads(request.data)
        return io.BytesIO(json.dumps({"choices": [{"message": {"content": answer_json}}]}).encode())

    monkeypatch.setattr(assistant_module, "urlopen", fake_urlopen)
    settings = replace(
        get_settings(),
        llm_base_url="https://llm.example/v1",
        llm_model="vision-model",
    )
    image = ImageAttachment(content_type="image/png", data="aW1hZ2U=")

    OpenAICompatibleAnswerGenerator(settings).generate("Analyse ce plan", [], [image])

    user_content = captured["payload"]["messages"][1]["content"]
    assert user_content[0]["type"] == "text"
    assert user_content[1] == {
        "type": "image_url",
        "image_url": {"url": "data:image/png;base64,aW1hZ2U="},
    }


def test_openai_compatible_generator_builds_course_quiz(monkeypatch: pytest.MonkeyPatch) -> None:
    import io
    import json
    from dataclasses import replace

    from app import assistant as assistant_module
    from app.assistant import OpenAICompatibleAnswerGenerator
    from app.config import get_settings
    from app.schemas import ChunkMetadata, RetrievedChunk, SourceType

    quiz_json = json.dumps({
        "summary": "Objectif : comprendre le confort thermique.",
        "summary_citation_refs": ["S1"],
        "questions": [{
            "question": "Quel effet produit la ventilation traversante ?",
            "choices": ["Rafraîchir l’espace", "Augmenter l’humidité", "Bloquer la lumière", "Réduire la portée"],
            "correct_index": 0,
            "explanation": "Le passage indique une amélioration du confort thermique.",
            "citation_refs": ["S1"],
        }],
    })
    response_body = json.dumps({"choices": [{"message": {"content": quiz_json}}]}).encode("utf-8")
    captured: dict[str, object] = {}

    def fake_urlopen(request, timeout):
        captured["payload"] = json.loads(request.data)
        return io.BytesIO(response_body)

    monkeypatch.setattr(assistant_module, "urlopen", fake_urlopen)
    settings = replace(
        get_settings(),
        llm_base_url="https://llm.example/v1",
        llm_api_key="",
        llm_model="test-model",
    )
    source = RetrievedChunk(
        text="La ventilation traversante améliore le confort thermique.",
        metadata=ChunkMetadata(
            source_type=SourceType.COURSE,
            source_id="course-1",
            project_id="course:course-1",
            doc_version="extracted-v1",
            ingested_at=datetime(2026, 11, 5, tzinfo=UTC),
            page_number=2,
        ),
        score=1.0,
    )

    result = OpenAICompatibleAnswerGenerator(settings).generate_course_study("quiz", [source])

    payload = captured["payload"]
    assert payload["response_format"]["json_schema"]["name"] == "archiprof_course_study"
    assert payload["max_completion_tokens"] == 1800
    assert "exactement cinq QCM" in payload["messages"][1]["content"]
    assert result.questions[0].correct_index == 0
    assert result.questions[0].citation_refs == ["S1"]
