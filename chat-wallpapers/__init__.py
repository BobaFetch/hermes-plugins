"""Chat Wallpapers — unified Hermes plugin (agent tools, CLI, API, and Desktop UI)."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

from . import wallpaper_store as store


def _json_ok(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False)


def _json_err(message: str) -> str:
    return json.dumps({"ok": False, "error": message}, ensure_ascii=False)


def _active_profile(ctx) -> str:
    try:
        return ctx.profile_name or "default"
    except Exception:
        return "default"


def _make_tools(ctx):
    def chat_wallpaper_list(args: dict | None = None, **_: Any) -> str:  # noqa: ARG001
        try:
            return _json_ok(store.list_state())
        except Exception as exc:
            return _json_err(str(exc))

    def chat_wallpaper_get(args: dict | None = None, **_: Any) -> str:
        args = args or {}
        profile = str(args.get("profile") or "").strip() or _active_profile(ctx)
        try:
            return _json_ok(store.get_entry(profile))
        except Exception as exc:
            return _json_err(str(exc))

    def chat_wallpaper_set(args: dict | None = None, **_: Any) -> str:
        args = args or {}
        profile = str(args.get("profile") or "").strip() or _active_profile(ctx)
        image = str(args.get("image") or "").strip()
        position = args.get("position")
        fit = args.get("fit")
        scrim_left = args.get("scrim_left")
        scrim_mid = args.get("scrim_mid")
        scrim_right = args.get("scrim_right")
        enabled = args.get("enabled")
        try:
            if image:
                res = store.set_wallpaper_from_library(
                    profile,
                    image,
                    position=position,
                    fit=fit,
                    scrim_left=scrim_left,
                    scrim_mid=scrim_mid,
                    scrim_right=scrim_right,
                    enabled=enabled,
                )
            else:
                res = store.update_options(
                    profile,
                    position=position,
                    fit=fit,
                    scrim_left=scrim_left,
                    scrim_mid=scrim_mid,
                    scrim_right=scrim_right,
                    enabled=enabled,
                )
            return _json_ok(res)
        except Exception as exc:
            return _json_err(str(exc))

    def chat_wallpaper_clear(args: dict | None = None, **_: Any) -> str:
        args = args or {}
        profile = str(args.get("profile") or "").strip() or _active_profile(ctx)
        try:
            return _json_ok(store.clear_wallpaper(profile))
        except Exception as exc:
            return _json_err(str(exc))

    return {
        "chat_wallpaper_list": (
            chat_wallpaper_list,
            "List configured per-profile desktop chat wallpapers, the approved image library (image ids/labels usable with chat_wallpaper_set), and available local profiles.",
            {},
            [],
        ),
        "chat_wallpaper_get": (
            chat_wallpaper_get,
            "Inspect the desktop chat wallpaper configuration for a profile (defaults to the current profile).",
            {
                "profile": {
                    "type": "string",
                    "description": "Profile name (e.g. 'nazuna', 'default', or '*' for global fallback). Omit for current profile.",
                },
            },
            [],
        ),
        "chat_wallpaper_set": (
            chat_wallpaper_set,
            "Set or update the desktop chat background wallpaper for a profile from an approved library image, or adjust its alignment/fit/scrim. New images can only be imported by the user (Settings folder picker or the interactive CLI), never by the agent.",
            {
                "profile": {
                    "type": "string",
                    "description": "Profile name (e.g. 'nazuna', 'default', or '*' for global fallback). Omit for current profile.",
                },
                "image": {
                    "type": "string",
                    "description": "Approved image id (img_…) or exact label from chat_wallpaper_list. Omit to update styling on an existing wallpaper.",
                },
                "position": {
                    "type": "string",
                    "enum": list(store.VALID_POSITIONS),
                    "description": "CSS background-position (default 'right center').",
                },
                "fit": {
                    "type": "string",
                    "enum": list(store.VALID_FITS),
                    "description": "CSS background-size ('cover' or 'contain', default 'cover').",
                },
                "scrim_left": {
                    "type": "integer",
                    "description": "Left-edge readability tint percentage 0-95 (default 55).",
                },
                "scrim_mid": {
                    "type": "integer",
                    "description": "Midpoint readability tint percentage 0-95 (default 35).",
                },
                "scrim_right": {
                    "type": "integer",
                    "description": "Right-edge readability tint percentage 0-95 (default 10).",
                },
                "enabled": {
                    "type": "boolean",
                    "description": "Enable or disable the wallpaper without removing it.",
                },
            },
            [],
        ),
        "chat_wallpaper_clear": (
            chat_wallpaper_clear,
            "Remove the configured desktop chat wallpaper for a profile (defaults to the current profile).",
            {
                "profile": {
                    "type": "string",
                    "description": "Profile name (e.g. 'nazuna', 'default', or '*'). Omit for current profile.",
                },
            },
            [],
        ),
    }


def _setup_cli(subparser) -> None:
    sub = subparser.add_subparsers(dest="cw_action", required=True)

    sub.add_parser("list", help="List configured chat wallpapers and the approved image library")

    p_import = sub.add_parser("import", help="Import an image file into the approved library (user-invoked)")
    p_import.add_argument("image_path", help="Path to image (.png, .webp, .jpg, .gif, .avif)")
    p_import.add_argument("--label", default=None, help="Optional display label for the library entry")

    p_set = sub.add_parser(
        "set",
        help="Set a profile's chat wallpaper from an approved library image (or a path, when you invoke this yourself)",
    )
    p_set.add_argument("image", help="Approved image id/label, or a path to an image file when run interactively")
    p_set.add_argument("--profile", default=None, help="Profile name (defaults to active profile)")
    p_set.add_argument("--position", default=None, choices=list(store.VALID_POSITIONS))
    p_set.add_argument("--fit", default=None, choices=list(store.VALID_FITS))
    p_set.add_argument("--scrim-left", type=int, default=None)
    p_set.add_argument("--scrim-mid", type=int, default=None)
    p_set.add_argument("--scrim-right", type=int, default=None)

    p_clear = sub.add_parser("clear", help="Clear a profile's chat wallpaper")
    p_clear.add_argument("--profile", default=None, help="Profile name (defaults to active profile)")


def _handle_cli(args) -> int:
    action = getattr(args, "cw_action", None)
    if action == "list":
        print(json.dumps(store.list_state(), indent=2))
        return 0
    if action == "import":
        res = store.import_image_from_path(args.image_path, label=args.label, source="user-cli")
        print(json.dumps(res, indent=2))
        return 0
    profile = getattr(args, "profile", None) or "default"
    if action == "set":
        ref = str(args.image).strip()
        style_kwargs = {
            "position": args.position,
            "fit": args.fit,
            "scrim_left": args.scrim_left,
            "scrim_mid": args.scrim_mid,
            "scrim_right": args.scrim_right,
        }
        # The CLI is user-invoked: a filesystem path here is the user importing their
        # own image, so fall back to a user-cli import + assign. Library ids/labels
        # (and the agent tool / REST API) never touch arbitrary paths.
        as_path = Path(os.path.expanduser(ref))
        if not store.find_library_image(ref) and as_path.is_file():
            res = store.set_wallpaper_from_path(profile, ref, source="user-cli", **style_kwargs)
        else:
            res = store.set_wallpaper_from_library(profile, ref, **style_kwargs)
        print(json.dumps(res, indent=2))
        return 0
    if action == "clear":
        res = store.clear_wallpaper(profile)
        print(json.dumps(res, indent=2))
        return 0
    return 1


def register(ctx) -> None:
    sys.modules.pop("hermes_dashboard_plugin_chat_wallpapers_store", None)
    for name, (handler, description, properties, required) in _make_tools(ctx).items():
        parameters: dict[str, Any] = {"type": "object", "properties": properties}
        if required:
            parameters["required"] = required
        ctx.register_tool(
            name=name,
            toolset="chat_wallpapers",
            schema={"name": name, "description": description, "parameters": parameters},
            handler=handler,
            description=description,
            emoji="🖼️",
        )
    if hasattr(ctx, "register_cli_command"):
        ctx.register_cli_command(
            "chat-wallpapers",
            "Manage per-profile Hermes Desktop chat wallpapers",
            _setup_cli,
            _handle_cli,
        )
