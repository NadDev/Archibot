from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.assistant import GeneratedProjectExercise, GeneratedProjectExerciseCorrection
from app.auth import AuthenticatedUser, get_current_user
from app.chunk_store import InMemoryChunkStore
from app.main import _memory_chunk_stores, app, get_project_exercise_generator
from app.schemas import ChunkMetadata, RetrievedChunk, SourceType

client = TestClient(app)
PROJECT_ID = "project-exercises-test"
USER_ID = "exercise-test-user"
DOCUMENT_ID = "project-document-1"


def _chunk(source_type: SourceType, project_id: str, source_id: str, text: str, page_number: int | None = None):
    return text, ChunkMetadata(
        source_type=source_type,
        source_id=source_id,
        project_id=project_id,
        doc_version="extracted-v1",
        page_number=page_number,
        ingested_at=datetime(2026, 12, 1, tzinfo=UTC),
    )


@pytest.fixture
def exercise_client():
    previous_overrides = app.dependency_overrides.copy()
    _memory_chunk_stores[USER_ID] = InMemoryChunkStore(
        [
            _chunk(SourceType.PROJECT_DOCUMENT, PROJECT_ID, DOCUMENT_ID, "Le projet prévoit une cour centrale plantée.", 3),
            _chunk(SourceType.COURSE, PROJECT_ID, "course-1", "Un cours sur la cour centrale plantée."),
            _chunk(SourceType.PROJECT_DOCUMENT, "another-project", "other-document", "Document privé d'un autre projet."),
        ],
        default_owner_id=USER_ID,
    )
    app.dependency_overrides.clear()
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        id=USER_ID,
        access_token="test-token",
    )
    yield client
    app.dependency_overrides.clear()
    app.dependency_overrides.update(previous_overrides)
    _memory_chunk_stores.pop(USER_ID, None)


def _project_context() -> dict[str, object]:
    return {
        "name": "Maison des associations",
        "project_type": "Équipement public",
        "location": "Lyon",
        "summary": "Un lieu de rencontre organisé autour d'une cour plantée.",
    }


def test_generate_project_exercise_uses_only_project_documents_and_valid_citations(exercise_client) -> None:
    captured_sources: list[RetrievedChunk] = []
    captured_focus = ""
    captured_topic = ""

    class FakeGenerator:
        def generate_project_exercise(self, context, focus, sources, topic="", source_question=""):
            nonlocal captured_focus, captured_topic
            captured_focus = focus
            captured_topic = topic
            captured_sources.extend(sources)
            return GeneratedProjectExercise(
                title="Concevoir autour de la cour",
                prompt="Comment la cour plantée peut-elle organiser les usages du projet ?",
                objective="Relier les espaces communs au cœur du projet.",
                difficulty="intermédiaire",
                criteria=["Justifier un usage", "Relier cet usage au document"],
                citation_refs=["S1", "S99"],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/generate",
        json={
            "project_context": _project_context(),
            "focus": "Programme et usages",
            "topic": "Concevoir sur un terrain en pente",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["title"] == "Concevoir autour de la cour"
    assert [source.metadata.source_id for source in captured_sources] == [DOCUMENT_ID]
    assert captured_focus == "Programme et usages"
    assert captured_topic == "Concevoir sur un terrain en pente"
    assert len(body["citations"]) == 1
    assert body["citations"][0]["source_id"] == DOCUMENT_ID
    assert body["citations"][0]["page_number"] == 3


def test_generate_project_exercise_uses_project_context_when_no_documents_are_extracted(exercise_client) -> None:
    _memory_chunk_stores[USER_ID] = InMemoryChunkStore(
        [_chunk(SourceType.COURSE, PROJECT_ID, "course-1", "Cours sur les cours plantées.")],
        default_owner_id=USER_ID,
    )

    captured_sources: list[RetrievedChunk] = []

    class FakeGenerator:
        def generate_project_exercise(self, context, focus, sources, topic="", source_question=""):
            captured_sources.extend(sources)
            return GeneratedProjectExercise(
                title="Développer une idée de projet",
                prompt="Comment organiser les espaces pour répondre aux usages du projet ?",
                objective="Relier les besoins aux décisions de conception.",
                difficulty="débutant",
                criteria=["Décrire un besoin", "Justifier une proposition"],
                citation_refs=[],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()

    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/generate",
        json={"project_context": _project_context(), "focus": "Programme et usages"},
    )

    assert response.status_code == 200
    assert captured_sources == []
    assert response.json()["citations"] == []


def test_generate_document_mode_uses_only_the_selected_document(exercise_client) -> None:
    second_document_id = "project-document-2"
    _memory_chunk_stores[USER_ID] = InMemoryChunkStore(
        [
            _chunk(SourceType.PROJECT_DOCUMENT, PROJECT_ID, DOCUMENT_ID, "Le projet prévoit une cour centrale plantée.", 3),
            _chunk(SourceType.PROJECT_DOCUMENT, PROJECT_ID, second_document_id, "Le projet prévoit une structure en bois.", 5),
        ],
        default_owner_id=USER_ID,
    )
    captured_sources: list[RetrievedChunk] = []

    class FakeGenerator:
        def generate_project_exercise(self, context, focus, sources, topic="", source_question=""):
            captured_sources.extend(sources)
            return GeneratedProjectExercise(
                title="Étudier la structure bois",
                prompt="Comment la structure en bois peut-elle organiser les espaces du projet ?",
                objective="Relier une stratégie structurelle aux usages.",
                difficulty="intermédiaire",
                criteria=["Décrire le principe", "Relier structure et espace"],
                citation_refs=["S1"],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/generate",
        json={
            "project_context": _project_context(),
            "source_mode": "document",
            "document_id": second_document_id,
        },
    )

    assert response.status_code == 200
    assert [source.metadata.source_id for source in captured_sources] == [second_document_id]
    assert response.json()["citations"][0]["source_id"] == second_document_id


def test_question_mode_passes_selected_question_without_document_sources(exercise_client) -> None:
    captured_sources: list[RetrievedChunk] = []
    captured_question = ""

    class FakeGenerator:
        def generate_project_exercise(self, context, focus, sources, topic="", source_question=""):
            nonlocal captured_question
            captured_question = source_question
            captured_sources.extend(sources)
            return GeneratedProjectExercise(
                title="Transformer une question en exercice",
                prompt="Comment répondre aux besoins associés à la question de départ ?",
                objective="Structurer une réponse argumentée.",
                difficulty="débutant",
                criteria=["Reformuler le besoin", "Justifier une piste"],
                citation_refs=[],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/generate",
        json={
            "project_context": _project_context(),
            "source_mode": "question",
            "source_question": "Comment organiser les circulations de la maison ?",
            "include_documents": False,
        },
    )

    assert response.status_code == 200
    assert captured_question == "Comment organiser les circulations de la maison ?"
    assert captured_sources == []
    assert response.json()["citations"] == []


def test_question_mode_uses_documents_when_enabled(exercise_client) -> None:
    captured_sources: list[RetrievedChunk] = []

    class FakeGenerator:
        def generate_project_exercise(self, context, focus, sources, topic="", source_question=""):
            captured_sources.extend(sources)
            return GeneratedProjectExercise(
                title="Étudier la cour",
                prompt="Comment la cour peut-elle organiser les usages du projet ?",
                objective="Relier les usages aux espaces communs.",
                difficulty="intermédiaire",
                criteria=["Décrire un usage", "Justifier un choix"],
                citation_refs=["S1"],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/generate",
        json={
            "project_context": _project_context(),
            "source_mode": "question",
            "source_question": "Comment la cour peut-elle organiser les usages ?",
            "include_documents": True,
        },
    )

    assert response.status_code == 200
    assert [source.metadata.source_id for source in captured_sources] == [DOCUMENT_ID]
    assert response.json()["citations"][0]["source_id"] == DOCUMENT_ID


def test_question_correction_does_not_retrieve_documents_when_disabled(exercise_client) -> None:
    captured_sources: list[RetrievedChunk] = []

    class FakeGenerator:
        def correct_project_exercise(self, context, prompt, criteria, answer, sources):
            captured_sources.extend(sources)
            return GeneratedProjectExerciseCorrection(
                feedback="Ta réponse répond directement à la question.",
                strengths=["Tu justifies ton idée."],
                next_steps=[],
                citation_refs=[],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/correction",
        json={
            "project_context": _project_context(),
            "exercise_prompt": "Comment organiser les circulations de la maison ?",
            "criteria": ["Proposer une organisation", "Justifier les choix"],
            "student_answer": "Je sépare les circulations principales et secondaires.",
            "source_mode": "question",
            "source_question": "Comment organiser les circulations de la maison ?",
            "include_documents": False,
        },
    )

    assert response.status_code == 200
    assert captured_sources == []
    assert response.json()["citations"] == []


def test_question_mode_rejects_social_greetings_before_generation(exercise_client) -> None:
    class FakeGenerator:
        def generate_project_exercise(self, *args, **kwargs):
            raise AssertionError("A social greeting must not be sent to the exercise generator.")

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/generate",
        json={
            "project_context": _project_context(),
            "source_mode": "question",
            "source_question": "yo ça va ?",
        },
    )

    assert response.status_code == 422
    assert "Pose une question sur ton projet" in response.json()["detail"]


def test_correct_project_exercise_uses_project_documents(exercise_client) -> None:
    captured_sources: list[RetrievedChunk] = []
    captured_answer = ""

    class FakeGenerator:
        def correct_project_exercise(self, context, prompt, criteria, answer, sources):
            nonlocal captured_answer
            captured_sources.extend(sources)
            captured_answer = answer
            return GeneratedProjectExerciseCorrection(
                feedback="Tu relies correctement le jardin aux usages collectifs.",
                strengths=["Tu identifies un usage partagé."],
                next_steps=["Explique comment les accès rendent cet usage possible."],
                citation_refs=["S1"],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/correction",
        json={
            "project_context": _project_context(),
            "exercise_prompt": "Comment la cour plantée peut-elle organiser les usages du projet ?",
            "criteria": ["Justifier un usage", "Relier cet usage au document"],
            "student_answer": "La cour est un lieu de rencontre pour les habitants.",
            "source_mode": "document",
            "document_id": DOCUMENT_ID,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert captured_answer == "La cour est un lieu de rencontre pour les habitants."
    assert [source.metadata.source_id for source in captured_sources] == [DOCUMENT_ID]
    assert body["strengths"] == ["Tu identifies un usage partagé."]
    assert body["citations"][0]["source_id"] == DOCUMENT_ID


def test_correct_project_exercise_works_without_extracted_documents(exercise_client) -> None:
    _memory_chunk_stores[USER_ID] = InMemoryChunkStore([], default_owner_id=USER_ID)
    captured_sources: list[RetrievedChunk] = []

    class FakeGenerator:
        def correct_project_exercise(self, context, prompt, criteria, answer, sources):
            captured_sources.extend(sources)
            return GeneratedProjectExerciseCorrection(
                feedback="Ta réponse propose une piste et la relie correctement au contexte annoncé.",
                strengths=["Tu pars du besoin formulé."],
                next_steps=["Décris une conséquence concrète de ton choix."],
                citation_refs=[],
            )

    app.dependency_overrides[get_project_exercise_generator] = lambda: FakeGenerator()
    response = exercise_client.post(
        f"/v1/projects/{PROJECT_ID}/exercises/correction",
        json={
            "project_context": _project_context(),
            "exercise_prompt": "Comment organiser les espaces pour répondre aux usages du projet ?",
            "criteria": ["Décrire un besoin", "Justifier une proposition"],
            "student_answer": "Je place les espaces communs autour de la cour.",
            "source_mode": "project",
        },
    )

    assert response.status_code == 200
    assert captured_sources == []
    assert response.json()["citations"] == []


def test_structured_generator_sends_project_sources_and_parses_both_responses(monkeypatch: pytest.MonkeyPatch) -> None:
    import io
    import json
    from dataclasses import replace

    from app import assistant as assistant_module
    from app.assistant import OpenAICompatibleAnswerGenerator
    from app.config import get_settings
    from app.schemas import RetrievedChunk

    responses = iter([
        {
            "title": "Faire vivre la cour",
            "prompt": "Comment la cour plantée peut-elle organiser les usages du projet ?",
            "objective": "Relier les usages aux espaces communs.",
            "difficulty": "intermédiaire",
            "criteria": ["Justifier un usage", "S'appuyer sur un document"],
            "citation_refs": ["S1"],
        },
        {
            "feedback": "Ta réponse identifie un usage collectif pertinent.",
            "strengths": ["Tu identifies un usage partagé."],
            "next_steps": ["Relie cet usage à l'organisation du projet."],
            "citation_refs": ["S1"],
        },
    ])
    captured_payloads: list[dict[str, Any]] = []

    def fake_urlopen(request, timeout):
        captured_payloads.append(json.loads(request.data))
        body = {"choices": [{"message": {"content": json.dumps(next(responses), ensure_ascii=False)}}]}
        return io.BytesIO(json.dumps(body).encode("utf-8"))

    monkeypatch.setattr(assistant_module, "urlopen", fake_urlopen)
    settings = replace(
        get_settings(),
        llm_base_url="https://llm.example/v1",
        llm_model="test-model",
        llm_api_key="test-key",
    )
    text, metadata = _chunk(
        SourceType.PROJECT_DOCUMENT,
        PROJECT_ID,
        DOCUMENT_ID,
        "Le projet prévoit une cour centrale plantée.",
        3,
    )
    source = RetrievedChunk(text=text, metadata=metadata, score=1.0)
    generator = OpenAICompatibleAnswerGenerator(settings)

    exercise = generator.generate_project_exercise(
        "Projet: maison des associations",
        "Programme et usages",
        [source],
        topic="Concevoir sur un terrain en pente",
        source_question="Comment la cour est-elle utilisée ?",
    )
    correction = generator.correct_project_exercise(
        "Projet: maison des associations",
        exercise.prompt,
        exercise.criteria,
        "La cour est un lieu de rencontre.",
        [source],
    )

    assert exercise.citation_refs == ["S1"]
    assert correction.citation_refs == ["S1"]
    assert captured_payloads[0]["response_format"]["json_schema"]["name"] == "archiprof_project_exercise"
    assert captured_payloads[0]["response_format"]["json_schema"]["schema"]["properties"]["citation_refs"]["minItems"] == 1
    assert captured_payloads[0]["response_format"]["json_schema"]["schema"]["properties"]["citation_refs"]["items"]["enum"] == ["S1"]
    assert captured_payloads[1]["response_format"]["json_schema"]["schema"]["properties"]["citation_refs"]["minItems"] == 1
    assert captured_payloads[1]["response_format"]["json_schema"]["schema"]["properties"]["citation_refs"]["items"]["enum"] == ["S1"]
    assert "La question de départ est le sujet obligatoire et prioritaire." in captured_payloads[0]["messages"][0]["content"]
    assert "Le type d'exercice détermine la méthode, jamais le sujet." in captured_payloads[0]["messages"][0]["content"]
    assert "source_id=project-document-1" in captured_payloads[0]["messages"][1]["content"]
    assert "Concevoir sur un terrain en pente" in captured_payloads[0]["messages"][1]["content"]
    assert "Comment la cour est-elle utilisée ?" in captured_payloads[0]["messages"][1]["content"]
    assert "La cour est un lieu de rencontre." in captured_payloads[1]["messages"][1]["content"]