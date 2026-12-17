"""Shared store for per-profile chat wallpapers.

State lives once per machine under ``<machine_hermes_root>/chat-wallpapers/``
so every profile's gateway and agent sees the same wallpaper registry.
Images are stored under ``images/`` and served on demand as base64 data URLs.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import mimetypes
import os
import re
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Optional

from hermes_constants import PROFILE_ID_RE, get_hermes_home

MAX_IMAGE_BYTES = 16 * 1024 * 1024

ALLOWED_MIME_TO_EXT: dict[str, str] = {
    "image/png": ".png",
    "image/webp": ".webp",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/avif": ".avif",
}

ALLOWED_EXT_TO_MIME: dict[str, str] = {
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".avif": "image/avif",
}

VALID_POSITIONS: tuple[str, ...] = (
    "right center",
    "center center",
    "left center",
    "right bottom",
    "center bottom",
    "right top",
    "center top",
)

VALID_FITS: tuple[str, ...] = ("cover", "contain")

DEFAULT_STYLE: dict[str, Any] = {
    "position": "right center",
    "fit": "cover",
    "scrim_left": 55,
    "scrim_mid": 35,
    "scrim_right": 10,
    "enabled": True,
}

_DATA_URL_RE = re.compile(
    r"^data:(image/(?:png|webp|jpeg|gif|avif));base64,([A-Za-z0-9+/=\s]+)$",
    re.IGNORECASE,
)

_LOCK = threading.Lock()


def get_machine_root() -> Path:
    """Resolve the shared Hermes root even when invoked from a named profile."""
    home = Path(get_hermes_home()).resolve()
    if home.parent.name == "profiles":
        return home.parent.parent
    return home


def get_store_dir() -> Path:
    return get_machine_root() / "chat-wallpapers"


def get_images_dir() -> Path:
    return get_store_dir() / "images"


def get_config_path() -> Path:
    return get_store_dir() / "config.json"


def discover_local_profiles() -> list[str]:
    """Return known local profile ids ('default' plus non-hidden profiles/* dirs)."""
    root = get_machine_root()
    profiles = ["default"]
    profiles_dir = root / "profiles"
    if profiles_dir.is_dir():
        for child in sorted(profiles_dir.iterdir()):
            if child.name.startswith(".") or not child.is_dir():
                continue
            if PROFILE_ID_RE.fullmatch(child.name):
                profiles.append(child.name)
    return profiles


def validate_profile(profile: Optional[str]) -> str:
    raw = (profile or "").strip()
    if not raw:
        raise ValueError("profile is required")
    if raw in ("default", "*"):
        return raw
    if not PROFILE_ID_RE.fullmatch(raw):
        raise ValueError(
            f"invalid profile id {raw!r}; expected 'default', '*', or [a-z0-9][a-z0-9_-]{{0,63}}"
        )
    return raw


def _clamp_pct(value: Any, default: int) -> int:
    if value is None:
        return default
    try:
        num = int(round(float(value)))
    except (TypeError, ValueError) as exc:
        raise ValueError(f"invalid percentage value: {value!r}") from exc
    return max(0, min(95, num))


def _normalize_position(value: Any, default: str = "right center") -> str:
    if value is None or str(value).strip() == "":
        return default
    pos = " ".join(str(value).strip().lower().split())
    if pos not in VALID_POSITIONS:
        allowed = ", ".join(VALID_POSITIONS)
        raise ValueError(f"position must be one of: {allowed} (got {value!r})")
    return pos


def _normalize_fit(value: Any, default: str = "cover") -> str:
    if value is None or str(value).strip() == "":
        return default
    fit = str(value).strip().lower()
    if fit not in VALID_FITS:
        raise ValueError(f"fit must be one of: {', '.join(VALID_FITS)} (got {value!r})")
    return fit


def _read_config_unlocked() -> dict[str, Any]:
    path = get_config_path()
    if not path.is_file():
        return {"version": 1, "updated_at": 0.0, "entries": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {"version": 1, "updated_at": 0.0, "entries": {}}
        entries = data.get("entries")
        if not isinstance(entries, dict):
            entries = {}
        return {
            "version": int(data.get("version") or 1),
            "updated_at": float(data.get("updated_at") or 0.0),
            "entries": entries,
        }
    except Exception:
        return {"version": 1, "updated_at": 0.0, "entries": {}}


def _write_config_unlocked(data: dict[str, Any]) -> None:
    store_dir = get_store_dir()
    store_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = get_config_path()
    payload = json.dumps(data, indent=2, sort_keys=True) + "\n"
    fd, tmp_path = tempfile.mkstemp(prefix=".config-", suffix=".tmp", dir=str(store_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, cfg_path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def _prune_unused_images_unlocked(entries: dict[str, Any]) -> None:
    images_dir = get_images_dir()
    if not images_dir.is_dir():
        return
    referenced = {
        str(entry.get("filename") or "")
        for entry in entries.values()
        if isinstance(entry, dict) and entry.get("filename")
    }
    for item in images_dir.iterdir():
        if item.is_file() and item.name not in referenced:
            try:
                item.unlink()
            except OSError:
                pass


def _save_image_bytes_unlocked(profile: str, raw: bytes, mime: str) -> tuple[str, str, int]:
    if not raw:
        raise ValueError("image file is empty")
    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError(f"image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MiB limit")
    ext = ALLOWED_MIME_TO_EXT.get(mime)
    if not ext:
        raise ValueError(f"unsupported image MIME type: {mime}")
    digest = hashlib.sha256(raw).hexdigest()[:16]
    safe_profile = "global-default" if profile == "*" else profile
    filename = f"{safe_profile}-{digest[:8]}{ext}"
    images_dir = get_images_dir()
    images_dir.mkdir(parents=True, exist_ok=True)
    target = images_dir / filename
    if not target.exists():
        fd, tmp_path = tempfile.mkstemp(prefix=".img-", suffix=ext, dir=str(images_dir))
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, target)
        finally:
            if os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
    return filename, digest, len(raw)


def _public_entry(profile: str, entry: dict[str, Any]) -> dict[str, Any]:
    return {
        "profile": profile,
        "enabled": bool(entry.get("enabled", True)),
        "filename": entry.get("filename"),
        "label": entry.get("label") or entry.get("filename") or "",
        "mime": entry.get("mime") or "",
        "hash": entry.get("hash") or "",
        "size_bytes": int(entry.get("size_bytes") or 0),
        "position": entry.get("position") or DEFAULT_STYLE["position"],
        "fit": entry.get("fit") or DEFAULT_STYLE["fit"],
        "scrim_left": int(entry.get("scrim_left") if entry.get("scrim_left") is not None else DEFAULT_STYLE["scrim_left"]),
        "scrim_mid": int(entry.get("scrim_mid") if entry.get("scrim_mid") is not None else DEFAULT_STYLE["scrim_mid"]),
        "scrim_right": int(entry.get("scrim_right") if entry.get("scrim_right") is not None else DEFAULT_STYLE["scrim_right"]),
        "updated_at": float(entry.get("updated_at") or 0.0),
    }


def list_state() -> dict[str, Any]:
    with _LOCK:
        cfg = _read_config_unlocked()
        entries = {
            k: _public_entry(k, v)
            for k, v in cfg["entries"].items()
            if isinstance(v, dict)
        }
        return {
            "ok": True,
            "profiles": discover_local_profiles(),
            "entries": entries,
            "version": cfg["version"],
            "updated_at": cfg["updated_at"],
            "store_dir": str(get_store_dir()),
        }


def get_entry(profile: str) -> dict[str, Any]:
    key = validate_profile(profile)
    with _LOCK:
        cfg = _read_config_unlocked()
        raw_entry = cfg["entries"].get(key)
        return {
            "ok": True,
            "profile": key,
            "entry": _public_entry(key, raw_entry) if isinstance(raw_entry, dict) else None,
        }


def get_image_data_url(profile: str) -> dict[str, Any]:
    key = validate_profile(profile)
    with _LOCK:
        cfg = _read_config_unlocked()
        entry = cfg["entries"].get(key)
        if not isinstance(entry, dict) or not entry.get("filename"):
            return {"ok": False, "error": f"No wallpaper configured for {key}"}
        filename = Path(str(entry["filename"])).name
        img_path = get_images_dir() / filename
        if not img_path.is_file():
            return {"ok": False, "error": f"Stored image missing for {key}"}
        raw = img_path.read_bytes()
        mime = str(entry.get("mime") or "").lower()
        if mime not in ALLOWED_MIME_TO_EXT:
            mime = ALLOWED_EXT_TO_MIME.get(img_path.suffix.lower(), "image/png")
        b64 = base64.b64encode(raw).decode("ascii")
        return {
            "ok": True,
            "profile": key,
            "hash": entry.get("hash") or "",
            "mime": mime,
            "label": entry.get("label") or filename,
            "data_url": f"data:{mime};base64,{b64}",
        }


def set_wallpaper_from_path(
    profile: str,
    image_path: str,
    *,
    position: Optional[str] = None,
    fit: Optional[str] = None,
    scrim_left: Optional[int] = None,
    scrim_mid: Optional[int] = None,
    scrim_right: Optional[int] = None,
    enabled: Optional[bool] = None,
) -> dict[str, Any]:
    key = validate_profile(profile)
    src = Path(os.path.expanduser(str(image_path).strip())).resolve()
    if not src.is_file():
        raise FileNotFoundError(f"Image file not found: {src}")
    mime = ALLOWED_EXT_TO_MIME.get(src.suffix.lower())
    if not mime:
        guessed, _ = mimetypes.guess_type(src.name)
        if guessed in ALLOWED_MIME_TO_EXT:
            mime = guessed
    if not mime:
        allowed = ", ".join(sorted(ALLOWED_EXT_TO_MIME))
        raise ValueError(f"Unsupported image extension {src.suffix!r}; allowed: {allowed}")
    size = src.stat().st_size
    if size > MAX_IMAGE_BYTES:
        raise ValueError(f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MiB limit ({size} bytes)")
    raw = src.read_bytes()
    return _save_entry(
        key,
        raw=raw,
        mime=mime,
        label=src.name,
        position=position,
        fit=fit,
        scrim_left=scrim_left,
        scrim_mid=scrim_mid,
        scrim_right=scrim_right,
        enabled=enabled,
    )


def set_wallpaper_from_data_url(
    profile: str,
    data_url: str,
    *,
    filename: Optional[str] = None,
    position: Optional[str] = None,
    fit: Optional[str] = None,
    scrim_left: Optional[int] = None,
    scrim_mid: Optional[int] = None,
    scrim_right: Optional[int] = None,
    enabled: Optional[bool] = None,
) -> dict[str, Any]:
    key = validate_profile(profile)
    m = _DATA_URL_RE.match((data_url or "").strip())
    if not m:
        raise ValueError("Invalid image data URL (expected base64 PNG, WebP, JPEG, GIF, or AVIF)")
    mime = m.group(1).lower()
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Malformed base64 image payload") from exc
    label = Path(filename).name if filename else f"{'default' if key == '*' else key}{ALLOWED_MIME_TO_EXT[mime]}"
    return _save_entry(
        key,
        raw=raw,
        mime=mime,
        label=label,
        position=position,
        fit=fit,
        scrim_left=scrim_left,
        scrim_mid=scrim_mid,
        scrim_right=scrim_right,
        enabled=enabled,
    )


def update_options(
    profile: str,
    *,
    position: Optional[str] = None,
    fit: Optional[str] = None,
    scrim_left: Optional[int] = None,
    scrim_mid: Optional[int] = None,
    scrim_right: Optional[int] = None,
    enabled: Optional[bool] = None,
) -> dict[str, Any]:
    key = validate_profile(profile)
    with _LOCK:
        cfg = _read_config_unlocked()
        prev = cfg["entries"].get(key)
        if not isinstance(prev, dict) or not prev.get("filename"):
            raise ValueError(f"No wallpaper configured for {key}; set an image first")
        updated = dict(prev)
        if position is not None:
            updated["position"] = _normalize_position(position, prev.get("position", DEFAULT_STYLE["position"]))
        if fit is not None:
            updated["fit"] = _normalize_fit(fit, prev.get("fit", DEFAULT_STYLE["fit"]))
        if scrim_left is not None:
            updated["scrim_left"] = _clamp_pct(scrim_left, int(prev.get("scrim_left", DEFAULT_STYLE["scrim_left"])))
        if scrim_mid is not None:
            updated["scrim_mid"] = _clamp_pct(scrim_mid, int(prev.get("scrim_mid", DEFAULT_STYLE["scrim_mid"])))
        if scrim_right is not None:
            updated["scrim_right"] = _clamp_pct(scrim_right, int(prev.get("scrim_right", DEFAULT_STYLE["scrim_right"])))
        if enabled is not None:
            updated["enabled"] = bool(enabled)
        now = time.time()
        updated["updated_at"] = now
        cfg["entries"][key] = updated
        cfg["version"] = int(cfg.get("version") or 1) + 1
        cfg["updated_at"] = now
        _write_config_unlocked(cfg)
        return {"ok": True, "entry": _public_entry(key, updated), "version": cfg["version"]}


def _save_entry(
    key: str,
    *,
    raw: bytes,
    mime: str,
    label: str,
    position: Optional[str] = None,
    fit: Optional[str] = None,
    scrim_left: Optional[int] = None,
    scrim_mid: Optional[int] = None,
    scrim_right: Optional[int] = None,
    enabled: Optional[bool] = None,
) -> dict[str, Any]:
    with _LOCK:
        cfg = _read_config_unlocked()
        prev = cfg["entries"].get(key) if isinstance(cfg["entries"].get(key), dict) else {}
        stored_name, digest, size_bytes = _save_image_bytes_unlocked(key, raw, mime)
        now = time.time()
        entry = {
            "enabled": bool(enabled) if enabled is not None else bool(prev.get("enabled", True)),
            "filename": stored_name,
            "label": label,
            "mime": mime,
            "hash": digest,
            "size_bytes": size_bytes,
            "position": _normalize_position(position, prev.get("position", DEFAULT_STYLE["position"])),
            "fit": _normalize_fit(fit, prev.get("fit", DEFAULT_STYLE["fit"])),
            "scrim_left": _clamp_pct(scrim_left, prev.get("scrim_left", DEFAULT_STYLE["scrim_left"])),
            "scrim_mid": _clamp_pct(scrim_mid, prev.get("scrim_mid", DEFAULT_STYLE["scrim_mid"])),
            "scrim_right": _clamp_pct(scrim_right, prev.get("scrim_right", DEFAULT_STYLE["scrim_right"])),
            "updated_at": now,
        }
        cfg["entries"][key] = entry
        cfg["version"] = int(cfg.get("version") or 1) + 1
        cfg["updated_at"] = now
        _write_config_unlocked(cfg)
        _prune_unused_images_unlocked(cfg["entries"])
        return {"ok": True, "entry": _public_entry(key, entry), "version": cfg["version"]}


def clear_wallpaper(profile: str) -> dict[str, Any]:
    key = validate_profile(profile)
    with _LOCK:
        cfg = _read_config_unlocked()
        existed = key in cfg["entries"]
        if existed:
            del cfg["entries"][key]
            cfg["version"] = int(cfg.get("version") or 1) + 1
            cfg["updated_at"] = time.time()
            _write_config_unlocked(cfg)
            _prune_unused_images_unlocked(cfg["entries"])
        return {"ok": True, "profile": key, "removed": existed, "version": cfg["version"]}
