# Chat Wallpapers

Per-profile chat background wallpapers for Hermes Desktop, with a theme-aware readability scrim, a native folder picker in Settings, agent tools, and a CLI.

Unlike whole-window wallpaper plugins that store a single background in browser storage, **Chat Wallpapers** paints the focused chat panel (`[data-chat-surface]`) with a directional `--ui-bg-chrome` scrim, switches artwork automatically when you move between agent profiles (with an optional `*` global fallback), and keeps one shared store on disk so Desktop, your agents, and the CLI stay in sync.

## Features

- **Per-profile wallpapers + `*` fallback:** Give each agent profile its own chat background, or set `*` as a default for profiles without a custom image.
- **Readability scrim & layout controls:** Tune alignment (`right center`, `center`, `left center`, etc.), fit (`cover` or `contain`), and left/mid/right scrim presets (`Balanced`, `Subtle`, `Strong`, `None`) using the active `--ui-bg-chrome` theme color.
- **Desktop Settings UI:** Open **Settings → Plugins → Chat Wallpapers** or run `⌘K` **Chat Wallpapers: Open settings** to grant a local image folder via `ctx.files` and apply images with one click.
- **Agent tools:** `chat_wallpaper_list`, `chat_wallpaper_get`, `chat_wallpaper_set`, and `chat_wallpaper_clear` let an agent inspect or update wallpapers directly.
- **CLI:** `hermes chat-wallpapers list`, `hermes chat-wallpapers set <image_path> [--profile <name>]`, and `hermes chat-wallpapers clear [--profile <name>]`.

## Install

```bash
hermes plugins install https://github.com/BobaFetch/hermes-plugins --subdir chat-wallpapers
```

Enable the plugin in each profile where you want agent tools and backend routes active (`hermes plugins enable chat-wallpapers`), and switch **Chat Wallpapers** on under **Settings → Plugins** in Hermes Desktop.

## Supported Formats

`.png`, `.webp`, `.jpg` / `.jpeg`, `.gif`, and `.avif` (up to 16 MiB per image).

## Disclosure

- **Shared machine-wide storage:** Images and `config.json` are saved once per machine under `<machine_hermes_root>/chat-wallpapers/` (for example `~/.hermes/chat-wallpapers/`) rather than per-profile `plugin-data/`, so every local profile's gateway, CLI, and Desktop view share the same wallpaper registry.
- **User-granted folders:** The Desktop settings page reads only image folders you explicitly approve through `ctx.files.requestFolder()` and keeps metadata (`localEntries`, `syncedKeys`) in `ctx.storage`.
- **Desktop bridge fallback:** Backend requests use `ctx.rest` (`/api/plugins/chat-wallpapers/*`) first. If the focused chat's gateway returns an error (for example, a profile that has not enabled the backend plugin yet), `desktop/plugin.js` falls back to `window.hermesDesktop.api` targeting the local `default` profile's mounted `/api/plugins/chat-wallpapers/*` routes so wallpapers still persist to the shared store.
- **No network or telemetry:** Makes no external network calls, spawns no background processes or shell commands, and stores no credentials.
