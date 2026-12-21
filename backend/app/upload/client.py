from __future__ import annotations

from fastapi import HTTPException
from supabase import Client, ClientOptions, create_client

from ..auth import AuthenticatedUser
from ..config import Settings


def create_user_supabase_client(settings: Settings, user: AuthenticatedUser) -> Client:
    if not settings.supabase_url or not settings.supabase_publishable_key:
        raise HTTPException(status_code=503, detail="Stockage documentaire non configure.")
    return create_client(
        settings.supabase_url,
        settings.supabase_publishable_key,
        options=ClientOptions(headers={"Authorization": f"Bearer {user.access_token}"}),
    )
