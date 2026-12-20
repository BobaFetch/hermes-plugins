"""Backend API routes for Chat Wallpapers (/api/plugins/chat-wallpapers/*)."""

import importlib.util
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter
from pydantic import BaseModel

_STORE_PATH = Path(__file__).resolve().parent.parent / "wallpaper_store.py"
_SPEC = importlib.util.spec_from_file_location("hermes_dashboard_plugin_chat_wallpapers_store", _STORE_PATH)
assert _SPEC and _SPEC.loader
_STORE = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_STORE)

router = APIRouter()


class WallpaperPayload(BaseModel):
    target: str
    data_url: Optional[str] = None
    image: Optional[str] = None
    filename: Optional[str] = None
    position: Optional[str] = None
    fit: Optional[str] = None
    scrim_left: Optional[int] = None
    scrim_mid: Optional[int] = None
    scrim_right: Optional[int] = None
    enabled: Optional[bool] = None


@router.get("/state")
def get_state() -> dict[str, Any]:
    try:
        return _STORE.list_state()
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@router.get("/image/{profile}")
def get_image(profile: str) -> dict[str, Any]:
    try:
        return _STORE.get_image_data_url(profile)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@router.get("/images")
def get_images() -> dict[str, Any]:
    try:
        return _STORE.list_images()
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@router.post("/wallpaper")
def save_wallpaper(body: WallpaperPayload) -> dict[str, Any]:
    try:
        if body.data_url:
            return _STORE.set_wallpaper_from_data_url(
                body.target,
                body.data_url,
                filename=body.filename,
                position=body.position,
                fit=body.fit,
                scrim_left=body.scrim_left,
                scrim_mid=body.scrim_mid,
                scrim_right=body.scrim_right,
                enabled=body.enabled,
            )
        if body.image:
            return _STORE.set_wallpaper_from_library(
                body.target,
                body.image,
                position=body.position,
                fit=body.fit,
                scrim_left=body.scrim_left,
                scrim_mid=body.scrim_mid,
                scrim_right=body.scrim_right,
                enabled=body.enabled,
            )
        return _STORE.update_options(
            body.target,
            position=body.position,
            fit=body.fit,
            scrim_left=body.scrim_left,
            scrim_mid=body.scrim_mid,
            scrim_right=body.scrim_right,
            enabled=body.enabled,
        )
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@router.delete("/wallpaper/{profile}")
def delete_wallpaper(profile: str) -> dict[str, Any]:
    try:
        return _STORE.clear_wallpaper(profile)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
