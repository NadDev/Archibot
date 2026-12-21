from __future__ import annotations

import os
from dataclasses import dataclass


DEFAULT_CORS_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")


@dataclass(frozen=True)
class Settings:
    supabase_url: str | None
    supabase_publishable_key: str | None
    chunks_table: str
    embedding_model: str
    llm_provider: str = "disabled"
    llm_base_url: str | None = None
    llm_api_key: str | None = None
    llm_model: str | None = None
    llm_vision_enabled: bool = False
    llm_timeout_seconds: float = 20.0
    cors_origins: tuple[str, ...] = DEFAULT_CORS_ORIGINS
    hybrid_search_enabled: bool = False



def get_settings() -> Settings:
    return Settings(
        supabase_url=os.getenv("SUPABASE_URL"),
        supabase_publishable_key=os.getenv("SUPABASE_PUBLISHABLE_KEY"),
        chunks_table=os.getenv("ARCHIBOT_CHUNKS_TABLE", "chunks"),
        embedding_model=os.getenv(
            "FASTEMBED_MODEL",
            "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
        ),
        llm_provider=os.getenv("ARCHIBOT_LLM_PROVIDER", "disabled").strip().lower(),
        llm_base_url=os.getenv("ARCHIBOT_LLM_BASE_URL") or None,
        llm_api_key=os.getenv("ARCHIBOT_LLM_API_KEY") or None,
        llm_model=os.getenv("ARCHIBOT_LLM_MODEL") or None,
        llm_vision_enabled=os.getenv("ARCHIBOT_LLM_VISION_ENABLED", "false").strip().lower()
        in {"1", "true", "yes", "on"},
        llm_timeout_seconds=max(1.0, min(60.0, float(os.getenv("ARCHIBOT_LLM_TIMEOUT_SECONDS", "20")))),
        cors_origins=tuple(
            origin.strip()
            for origin in os.getenv(
                "ARCHIBOT_CORS_ORIGINS",
                ",".join(DEFAULT_CORS_ORIGINS),
            ).split(",")
            if origin.strip()
        ),
        hybrid_search_enabled=os.getenv("ARCHIBOT_HYBRID_SEARCH_ENABLED", "false").strip().lower()
        in {"1", "true", "yes", "on"},
    )
