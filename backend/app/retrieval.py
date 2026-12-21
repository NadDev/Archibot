from __future__ import annotations

import re
from typing import Iterable, List

from .schemas import ChunkMetadata, ChunkVisibility, RetrievedChunk, RetrievalQuery, SourceType


WORD_RE = re.compile(r"[a-zA-Z0-9_]+")


def _tokenize(text: str) -> set[str]:
    return {match.group(0).lower() for match in WORD_RE.finditer(text)}


def _score(question: str, chunk_text: str) -> float:
    q = _tokenize(question)
    c = _tokenize(chunk_text)
    if not q:
        return 0.0
    overlap = len(q.intersection(c))
    query_coverage = overlap / len(q)
    chunk_coverage = overlap / max(1, len(c))
    return min(1.0, (0.7 * query_coverage) + (0.3 * chunk_coverage))


def _source_priority(source_type: SourceType, locality: str | None) -> int:
    if locality:
        order = {
            SourceType.LOCAL_REGULATION: 3,
            SourceType.PROJECT_DOCUMENT: 2,
            SourceType.COURSE: 1,
            SourceType.GENERAL: 0,
        }
        return order[source_type]
    order = {
        SourceType.PROJECT_DOCUMENT: 3,
        SourceType.COURSE: 2,
        SourceType.GENERAL: 1,
        SourceType.LOCAL_REGULATION: 0,
    }
    return order[source_type]


def _locality_match(metadata: ChunkMetadata, locality: str | None) -> bool:
    if metadata.source_type != SourceType.LOCAL_REGULATION:
        return True
    if locality is None:
        return True
    if metadata.locality is None:
        return False
    return metadata.locality.strip().lower() == locality.strip().lower()


def retrieve_chunks(
    query: RetrievalQuery,
    chunks: Iterable[tuple[str, ChunkMetadata]],
) -> List[RetrievedChunk]:
    scored: list[RetrievedChunk] = []
    for chunk_text, metadata in chunks:
        if metadata.visibility != ChunkVisibility.SHARED and metadata.project_id != query.project_id:
            continue
        if not _locality_match(metadata, query.locality):
            continue
        score = _score(query.question, chunk_text)
        if score < query.min_score:
            continue
        scored.append(
            RetrievedChunk(
                text=chunk_text,
                metadata=metadata,
                score=score,
            )
        )

    scored.sort(
        key=lambda item: (
            item.score,
            _source_priority(item.metadata.source_type, query.locality),
        ),
        reverse=True,
    )
    return scored[: query.top_k]


def reciprocal_rank_fusion(
    ranked_lists: Iterable[Iterable[RetrievedChunk]],
    top_k: int,
    rank_constant: int = 60,
) -> List[RetrievedChunk]:
    lists = [list(items) for items in ranked_lists]
    active_lists = [items for items in lists if items]
    if not active_lists:
        return []

    fused: dict[tuple[object, ...], tuple[RetrievedChunk, float]] = {}
    for items in active_lists:
        seen: set[tuple[object, ...]] = set()
        for rank, item in enumerate(items, start=1):
            key = (
                item.metadata.source_type,
                item.metadata.source_id,
                item.metadata.project_id,
                item.metadata.page_number,
                item.metadata.locator_type,
                item.metadata.locator,
                item.metadata.chunk_index,
                item.text,
            )
            if key in seen:
                continue
            seen.add(key)
            previous = fused.get(key)
            fused[key] = (item, (previous[1] if previous else 0.0) + 1 / (rank_constant + rank))

    maximum_score = len(active_lists) / (rank_constant + 1)
    ranked = [
        item.model_copy(update={"score": min(1.0, score / maximum_score)})
        for item, score in fused.values()
    ]
    ranked.sort(key=lambda item: item.score, reverse=True)
    return ranked[:top_k]
