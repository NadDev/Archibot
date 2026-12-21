from datetime import UTC, datetime
from types import SimpleNamespace

from app import main as main_module
from app.auth import AuthenticatedUser
from app.chunk_store import SupabaseChunkStore
from app.retrieval import reciprocal_rank_fusion, retrieve_chunks
from app.schemas import ChunkMetadata, ChunkVisibility, RetrievedChunk, RetrievalQuery, SourceType


def _chunk(
    text: str,
    source_type: SourceType,
    locality: str | None,
    source_id: str | None = None,
    project_id: str = "p1",
) -> tuple[str, ChunkMetadata]:
    return (
        text,
        ChunkMetadata(
            source_type=source_type,
            source_id=source_id or f"{source_type.value}-1",
            project_id=project_id,
            doc_version="v1",
            locality=locality,
            ingested_at=datetime(2026, 9, 28, tzinfo=UTC),
        ),
    )


def test_retrieval_filters_locality_for_local_regulation() -> None:
    chunks = [
        _chunk("PLU Lyon hauteur", SourceType.LOCAL_REGULATION, "lyon"),
        _chunk("PLU Nantes hauteur", SourceType.LOCAL_REGULATION, "nantes"),
        _chunk("Cours plan masse", SourceType.COURSE, None),
    ]

    result = retrieve_chunks(
        RetrievalQuery(
            question="hauteur plan",
            project_id="p1",
            top_k=5,
            locality="lyon",
        ),
        chunks,
    )

    localities = {item.metadata.locality for item in result if item.metadata.source_type == SourceType.LOCAL_REGULATION}
    assert localities == {"lyon"}


def test_retrieval_respects_top_k() -> None:
    chunks = [
        _chunk("cours site", SourceType.COURSE, None),
        _chunk("regle generale site", SourceType.GENERAL, None),
        _chunk("plu site", SourceType.LOCAL_REGULATION, "lyon"),
    ]

    result = retrieve_chunks(
        RetrievalQuery(question="site", project_id="p1", top_k=2, locality="lyon"),
        chunks,
    )

    assert len(result) == 2


def test_retrieval_applies_min_score_and_orders_results() -> None:
    chunks = [
        _chunk("hauteur zone UAb et gabarit", SourceType.LOCAL_REGULATION, "lyon"),
        _chunk("hauteur", SourceType.GENERAL, None),
        _chunk("atelier maquette", SourceType.COURSE, None),
    ]

    result = retrieve_chunks(
        RetrievalQuery(
            question="hauteur zone UAb",
            project_id="p1",
            top_k=5,
            locality="lyon",
            min_score=0.2,
        ),
        chunks,
    )

    assert len(result) >= 1
    assert result[0].metadata.source_type == SourceType.LOCAL_REGULATION
    assert all(item.score >= 0.2 for item in result)


def test_retrieval_ranks_matching_course_before_decoy_and_filters_other_project() -> None:
    chunks = [
        _chunk(
            "Le contreventement triangule stabilise la structure de la toiture.",
            SourceType.COURSE,
            None,
            source_id="course-structure",
        ),
        _chunk(
            "La structure organise les espaces et la lumiere naturelle.",
            SourceType.COURSE,
            None,
            source_id="course-light",
        ),
        _chunk(
            "Le contreventement stabilise la structure de la toiture.",
            SourceType.COURSE,
            None,
            source_id="course-other-project",
            project_id="p2",
        ),
    ]

    result = retrieve_chunks(
        RetrievalQuery(question="contreventement structure", project_id="p1", top_k=5),
        chunks,
    )

    assert [item.metadata.source_id for item in result] == ["course-structure", "course-light"]


def test_shared_architecture_chunk_is_visible_across_projects() -> None:
    shared_chunk = (
        "La lumière naturelle structure la perception des espaces.",
        ChunkMetadata(
            source_type=SourceType.GENERAL,
            source_id="architecture-light",
            project_id="architecture-global",
            doc_version="v1",
            ingested_at=datetime(2026, 10, 21, tzinfo=UTC),
            visibility=ChunkVisibility.SHARED,
        ),
    )

    results = retrieve_chunks(
        RetrievalQuery(question="lumière naturelle espaces", project_id="unrelated-project"),
        [shared_chunk],
    )

    assert [item.metadata.source_id for item in results] == ["architecture-light"]


def test_reciprocal_rank_fusion_prioritizes_chunks_ranked_by_both_searches() -> None:
    lexical_first = _chunk("match exact", SourceType.COURSE, None)[1]
    shared_best = _chunk("match semantically and lexically", SourceType.COURSE, None)[1]
    vector_second = _chunk("semantic only", SourceType.COURSE, None)[1]
    lexical = [
        RetrievedChunk(text="match exact", metadata=lexical_first, score=0.9),
        RetrievedChunk(text="match semantically and lexically", metadata=shared_best, score=0.8),
    ]
    semantic = [
        RetrievedChunk(text="match semantically and lexically", metadata=shared_best, score=0.95),
        RetrievedChunk(text="semantic only", metadata=vector_second, score=0.7),
    ]

    results = reciprocal_rank_fusion([lexical, semantic], top_k=5)

    assert [item.text for item in results] == [
        "match semantically and lexically",
        "match exact",
        "semantic only",
    ]
    assert results[0].score > 0.9
    assert all(0.0 <= item.score <= 1.0 for item in results)


def test_hybrid_retrieval_fuses_lexical_and_vector_results(monkeypatch) -> None:
    query = RetrievalQuery(question="lumière naturelle", project_id="p1", top_k=3)
    lexical_chunks = [
        _chunk("lumière naturelle", SourceType.COURSE, None, source_id="shared"),
        _chunk("lumière des ateliers", SourceType.COURSE, None, source_id="lexical"),
    ]
    semantic_items = [
        RetrievedChunk(text="lumière naturelle", metadata=lexical_chunks[0][1], score=0.9),
        RetrievedChunk(text="éclairage des espaces", metadata=_chunk(
            "éclairage des espaces", SourceType.COURSE, None, source_id="semantic"
        )[1], score=0.8),
    ]

    class FakeSupabaseChunkStore(SupabaseChunkStore):
        def __init__(self):
            self.search_arguments: dict[str, object] | None = None

        def list_chunks(self, **kwargs):
            return lexical_chunks

        def search_hybrid_course_chunks(self, project_id, question, query_embedding, embedding_model, limit):
            self.search_arguments = {
                "project_id": project_id,
                "question": question,
                "query_embedding": query_embedding,
                "embedding_model": embedding_model,
                "limit": limit,
            }
            return semantic_items

    store = FakeSupabaseChunkStore()
    embedded_questions = []

    class FakeEmbeddingProvider:
        def embed(self, texts):
            embedded_questions.extend(texts)
            return [[0.1, 0.2]]

    monkeypatch.setattr(main_module, "settings", SimpleNamespace(
        hybrid_search_enabled=True,
        embedding_model="test-model",
    ))
    monkeypatch.setattr(main_module, "_chunk_store_for", lambda user: store)
    monkeypatch.setattr(main_module, "get_embedding_provider", lambda model: FakeEmbeddingProvider())

    results = main_module._retrieve_for_user(query, AuthenticatedUser(id="user-a", access_token="token"))

    assert [item.metadata.source_id for item in results] == ["shared", "lexical", "semantic"]
    assert embedded_questions == ["lumière naturelle"]
    assert store.search_arguments is not None
    assert store.search_arguments["project_id"] == "p1"
    assert store.search_arguments["embedding_model"] == "test-model"


def test_hybrid_retrieval_falls_back_to_lexical_results_on_search_error(monkeypatch) -> None:
    query = RetrievalQuery(question="lumière naturelle", project_id="p1", top_k=3)
    lexical_chunks = [_chunk("lumière naturelle", SourceType.COURSE, None, source_id="lexical")]

    class FakeSupabaseChunkStore(SupabaseChunkStore):
        def __init__(self):
            pass

        def list_chunks(self, **kwargs):
            return lexical_chunks

        def search_hybrid_course_chunks(self, project_id, question, query_embedding, embedding_model, limit):
            raise RuntimeError("vector RPC unavailable")

    monkeypatch.setattr(main_module, "settings", SimpleNamespace(
        hybrid_search_enabled=True,
        embedding_model="test-model",
    ))
    monkeypatch.setattr(main_module, "_chunk_store_for", lambda user: FakeSupabaseChunkStore())
    monkeypatch.setattr(main_module, "get_embedding_provider", lambda model: SimpleNamespace(
        embed=lambda texts: [[0.1, 0.2]],
    ))

    results = main_module._retrieve_for_user(query, AuthenticatedUser(id="user-a", access_token="token"))

    assert [item.metadata.source_id for item in results] == ["lexical"]
