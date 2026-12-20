# Chat Wallpapers

Per-profile wallpaper assignments for Hermes Desktop, with a theme-aware readability scrim, a native folder picker in Settings, an approved-image library, agent tools, and a CLI.

**Chat Wallpapers** manages which background image belongs to which agent profile (with an optional `*` global fallback) in one shared on-disk store, so Desktop, your agents, and the CLI stay in sync. It renders a full preview inside its own Settings page; painting the live chat surface itself is intentionally **not** done by this plugin — it would require styling Hermes core UI, which plugin rules forbid. We've asked Hermes for a supported chat-background hook, and painting will ship through that hook once it exists.

## Features

- **Per-profile wallpapers + `*` fallback:** Give each agent profile its own background, or set `*` as a default for profiles without a custom image.
- **Settings UI with live preview:** Open **Settings → Plugins → Chat Wallpapers** or run `⌘K` **Chat Wallpapers: Open settings** to grant a local image folder via `ctx.files` and apply images with one click, with the scrim/fit/alignment previewed in the plugin's own page.
- **Approved-image library:** Every image is imported by *you* — through the Settings folder picker or the interactive CLI — into a content-deduplicated library. The agent tool and REST API can only assign images from this library; they can never read arbitrary paths from disk.
- **Provenance:** Each library image and profile assignment records where it came from (`user-cli` or `settings`), so user-invoked imports are always distinguishable from agent actions.
- **Readability scrim & layout controls:** Tune alignment (`right center`, `center`, `left center`, etc.), fit (`cover` or `contain`), and left/mid/right scrim presets (`Balanced`, `Subtle`, `Strong`, `None`).
- **Agent tools:** `chat_wallpaper_list`, `chat_wallpaper_get`, `chat_wallpaper_set`, and `chat_wallpaper_clear` let an agent inspect or update wallpaper assignments from the approved library.
- **CLI:** `hermes chat-wallpapers list`, `hermes chat-wallpapers import <image_path> [--label <name>]`, `hermes chat-wallpapers set <image> [--profile <name>]`, and `hermes chat-wallpapers clear [--profile <name>]`. `set` accepts an approved image id/label, or a filesystem path when you invoke it yourself (recorded as a `user-cli` import).

## Install

```bash
hermes plugins install https://github.com/BobaFetch/hermes-plugins --subdir chat-wallpapers
```

Enable the plugin in each profile where you want agent tools and backend routes active (`hermes plugins enable chat-wallpapers`), and switch **Chat Wallpapers** on under **Settings → Plugins** in Hermes Desktop.

## Supported Formats

`.png`, `.webp`, `.jpg` / `.jpeg`, `.gif`, and `.avif` (up to 16 MiB per image).

## Disclosure

- **Settings-only UI surface:** This plugin registers a Settings page and manages its own markup only. It does not style, restyle, or otherwise touch Hermes core UI (no host CSS injection, no document-root variables). Chat-surface painting will ship through a supported SDK hook when one exists.
- **Shared machine-wide storage:** Images and `config.json` are saved once per machine under `<machine_hermes_root>/chat-wallpapers/` (for example `~/.hermes/chat-wallpapers/`) rather than per-profile `plugin-data/`, so every local profile's gateway, CLI, and Desktop view share the same wallpaper registry.
- **User-granted imports only:** New images enter the library only via user-invoked surfaces (the Settings folder picker or the interactive CLI). The `chat_wallpaper_set` tool and the REST API accept approved library image ids/labels only — never filesystem paths.
- **User-granted folders:** The Desktop settings page reads only image folders you explicitly approve through `ctx.files.requestFolder()` and keeps metadata (`localEntries`, `syncedKeys`) in `ctx.storage`.
- **No network or telemetry:** Makes no external network calls, spawns no background processes or shell commands, and stores no credentials.
