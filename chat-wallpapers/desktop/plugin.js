/**
 * Chat Wallpapers — Desktop UI half of the `chat-wallpapers` unified plugin.
 *
 * Plain ESM, loaded uncompiled: uses jsx()/jsxs() from react/jsx-runtime.
 * Paints a per-profile (or '*' fallback) background image behind
 * `[data-chat-surface][data-composer-target="main"]` with a theme-aware
 * `--ui-bg-chrome` gradient scrim, and registers a Settings ▸ Plugins page.
 */
import {
  Badge,
  Button,
  Codicon,
  EmptyState,
  ListRow,
  PALETTE_AREA,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  ToggleRow,
  atom,
  host,
  pluginSettingsHref,
  useValue
} from '@hermes/plugin-sdk'
import { useEffect, useMemo, useState } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'

const ID = 'chat-wallpapers'
const ACTIVE_ATTR = 'data-chat-wallpapers-active'
const IMAGE_EXT_RE = /\.(png|webp|jpe?g|gif|avif)$/i
const SAFE_DATA_URL_RE = /^data:image\/(?:png|webp|jpeg|gif|avif);base64,[A-Za-z0-9+/=]+$/i

const POSITIONS = [
  { value: 'right center', label: 'Right center' },
  { value: 'center center', label: 'Center' },
  { value: 'left center', label: 'Left center' },
  { value: 'right bottom', label: 'Right bottom' },
  { value: 'center bottom', label: 'Center bottom' },
  { value: 'right top', label: 'Right top' },
  { value: 'center top', label: 'Center top' }
]

const FITS = [
  { value: 'cover', label: 'Cover (fill panel)' },
  { value: 'contain', label: 'Contain (fit whole image)' }
]

const SCRIM_PRESETS = [
  { id: 'balanced', label: 'Balanced (55 / 35 / 10%)', left: 55, mid: 35, right: 10 },
  { id: 'subtle', label: 'Subtle (35 / 20 / 5%)', left: 35, mid: 20, right: 5 },
  { id: 'strong', label: 'Strong (75 / 50 / 20%)', left: 75, mid: 50, right: 20 },
  { id: 'none', label: 'None (0 / 0 / 0%)', left: 0, mid: 0, right: 0 }
]

const CSS = `
html:root[${ACTIVE_ATTR}] [data-chat-surface][data-chat-surface]:not([data-hud-shell] *) {
  background-image:
    linear-gradient(
      to right,
      color-mix(in srgb, var(--ui-bg-chrome) var(--cw-scrim-left, 55%), transparent) 0%,
      color-mix(in srgb, var(--ui-bg-chrome) var(--cw-scrim-mid, 35%), transparent) 55%,
      color-mix(in srgb, var(--ui-bg-chrome) var(--cw-scrim-right, 10%), transparent) 100%
    ),
    var(--cw-bg-image) !important;
  background-size: var(--cw-bg-size, cover) !important;
  background-position: var(--cw-bg-pos, right center) !important;
  background-repeat: no-repeat !important;
}
`

function sanitizeDataUrl(url) {
  if (typeof url !== 'string') return null
  const clean = url.trim().replace(/\s+/g, '')
  return SAFE_DATA_URL_RE.test(clean) ? clean : null
}

function clampPct(n, fallback) {
  const v = Number(n)
  if (!Number.isFinite(v)) return fallback
  return Math.max(0, Math.min(95, Math.round(v)))
}

function scrimPresetId(entry) {
  if (!entry) return 'balanced'
  const l = clampPct(entry.scrim_left, 55)
  const m = clampPct(entry.scrim_mid, 35)
  const r = clampPct(entry.scrim_right, 10)
  const match = SCRIM_PRESETS.find(p => p.left === l && p.mid === m && p.right === r)
  return match ? match.id : 'custom'
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

function profileLabel(p) {
  return p === '*' ? '* (Global default)' : p
}

export default {
  id: ID,
  name: 'Chat Wallpapers',
  description: 'Per-profile chat background wallpapers with a Settings UI and folder picker.',
  defaultEnabled: false,

  register(ctx) {
    let disposed = false
    const imageCache = new Map()
    const inflightImages = new Map()
    function cacheSet(key, val) {
      if (imageCache.has(key)) imageCache.delete(key)
      else if (imageCache.size >= 16) imageCache.delete(imageCache.keys().next().value)
      imageCache.set(key, val)
    }

    const $profileAtom = host.state.focusedSessionProfile || host.state.profile
    function getFocusedProfile() {
      return String($profileAtom?.get() || '').trim() || 'default'
    }

    const $snapshot = atom({
      profiles: ['default'],
      entries: {},
      backendAvailable: null,
      backendError: null,
      loading: false,
      activeProfile: getFocusedProfile(),
      resolvedKey: null,
      activeDataUrl: null
    })

    const styleEl = document.createElement('style')
    styleEl.dataset.hermesPlugin = ID
    styleEl.textContent = CSS
    document.head.appendChild(styleEl)

    const rootEl = document.documentElement

    function clearCssVars() {
      rootEl.removeAttribute(ACTIVE_ATTR)
      rootEl.style.removeProperty('--cw-bg-image')
      rootEl.style.removeProperty('--cw-bg-size')
      rootEl.style.removeProperty('--cw-bg-pos')
      rootEl.style.removeProperty('--cw-scrim-left')
      rootEl.style.removeProperty('--cw-scrim-mid')
      rootEl.style.removeProperty('--cw-scrim-right')
    }

    function readLocalFallback() {
      const stored = ctx.storage.get('localEntries', {})
      return stored && typeof stored === 'object' ? stored : {}
    }

    function writeLocalFallback(entries) {
      if (entries && typeof entries === 'object') {
        ctx.storage.set('localEntries', entries)
      }
    }

    function readSyncedKeys() {
      const stored = ctx.storage.get('syncedKeys', [])
      return new Set(Array.isArray(stored) ? stored.filter(k => typeof k === 'string') : [])
    }

    function writeSyncedKeys(keys) {
      ctx.storage.set('syncedKeys', Array.from(keys))
    }

    async function callBackend(path, opts = {}) {
      try {
        return await ctx.rest(path, opts)
      } catch (primaryErr) {
        const api = typeof window !== 'undefined' ? window.hermesDesktop?.api : undefined
        if (typeof api === 'function') {
          const suffix = path.startsWith('/') ? path : `/${path}`
          return await api({
            connectionId: 'local',
            profile: 'default',
            method: opts.method || 'GET',
            path: `/api/plugins/${ID}${suffix}`,
            ...(opts.body !== undefined ? { body: opts.body } : {}),
            timeoutMs: opts.timeoutMs ?? 30000
          })
        }
        throw primaryErr
      }
    }

    function mergedEntries() {
      const state = $snapshot.get()
      const local = readLocalFallback()
      const merged = { ...local, ...state.entries }
      for (const [k, v] of Object.entries(local)) {
        if (v && typeof v === 'object' && v.pendingSync) {
          merged[k] = v
        }
      }
      return merged
    }

    function resolveActiveEntry(profileName) {
      const entries = mergedEntries()
      const candidates = [profileName, '*']
      for (const key of candidates) {
        const entry = entries[key]
        if (entry && entry.enabled !== false) {
          return { key, entry }
        }
      }
      return { key: null, entry: null }
    }

    async function loadImageForEntry(key, entry) {
      const cacheKey = entry.hash ? `${key}:${entry.hash}` : `${key}:${entry.filename || entry.relPath || 'local'}`
      const cached = imageCache.get(cacheKey)
      if (cached) return cached

      if (inflightImages.has(cacheKey)) {
        return inflightImages.get(cacheKey)
      }

      const promise = (async () => {
        try {
          if ($snapshot.get().backendAvailable !== false && entry.filename && !entry.pendingSync) {
            const res = await callBackend(`/image/${encodeURIComponent(key)}`)
            const safe = sanitizeDataUrl(res?.data_url)
            if (safe) {
              cacheSet(cacheKey, safe)
              return safe
            }
          }
        } catch {
          // Fall through to local folder grant if available
        }

        const localEntry = readLocalFallback()[key]
        const folderId = entry.folderId || localEntry?.folderId
        const relPath = entry.relPath || localEntry?.relPath
        if (folderId && relPath && typeof ctx.files?.readDataUrl === 'function') {
          try {
            const res = await ctx.files.readDataUrl(folderId, relPath)
            const safe = sanitizeDataUrl(res?.url)
            if (safe) {
              cacheSet(cacheKey, safe)
              return safe
            }
          } catch {
            // Ignore unreadable file
          }
        }
        return null
      })().finally(() => {
        inflightImages.delete(cacheKey)
      })

      inflightImages.set(cacheKey, promise)
      return promise
    }

    let paintGen = 0
    async function applyWallpaper() {
      if (disposed) return
      const gen = ++paintGen
      const activeProfile = getFocusedProfile()
      const { key, entry } = resolveActiveEntry(activeProfile)

      if (!key || !entry) {
        clearCssVars()
        $snapshot.set({
          ...$snapshot.get(),
          activeProfile,
          resolvedKey: null,
          activeDataUrl: null
        })
        return
      }

      const dataUrl = await loadImageForEntry(key, entry)
      if (disposed || gen !== paintGen) return

      if (!dataUrl) {
        clearCssVars()
        $snapshot.set({
          ...$snapshot.get(),
          activeProfile,
          resolvedKey: key,
          activeDataUrl: null
        })
        return
      }

      rootEl.style.setProperty('--cw-bg-image', `url("${dataUrl}")`)
      rootEl.style.setProperty('--cw-bg-size', entry.fit === 'contain' ? 'contain' : 'cover')
      rootEl.style.setProperty('--cw-bg-pos', entry.position || 'right center')
      rootEl.style.setProperty('--cw-scrim-left', `${clampPct(entry.scrim_left, 55)}%`)
      rootEl.style.setProperty('--cw-scrim-mid', `${clampPct(entry.scrim_mid, 35)}%`)
      rootEl.style.setProperty('--cw-scrim-right', `${clampPct(entry.scrim_right, 10)}%`)
      rootEl.setAttribute(ACTIVE_ATTR, 'true')

      $snapshot.set({
        ...$snapshot.get(),
        activeProfile,
        resolvedKey: key,
        activeDataUrl: dataUrl
      })
    }

    let syncingPending = false
    async function syncPendingEntries(pendingMap) {
      if (disposed || syncingPending) return
      const pendingPairs = Object.entries(pendingMap).filter(
        ([, v]) => v && typeof v === 'object' && v.pendingSync && v.folderId && v.relPath
      )
      if (!pendingPairs.length || typeof ctx.files?.readDataUrl !== 'function') return
      syncingPending = true
      let anySynced = false
      try {
        for (const [key, entry] of pendingPairs) {
          if (disposed) return
          try {
            const dataRes = await ctx.files.readDataUrl(entry.folderId, entry.relPath)
            const safe = sanitizeDataUrl(dataRes?.url)
            if (!safe) continue
            const saved = await callBackend('/wallpaper', {
              method: 'POST',
              body: {
                target: key,
                data_url: safe,
                filename: entry.label || entry.filename,
                position: entry.position || 'right center',
                fit: entry.fit || 'cover',
                scrim_left: clampPct(entry.scrim_left, 55),
                scrim_mid: clampPct(entry.scrim_mid, 35),
                scrim_right: clampPct(entry.scrim_right, 10),
                enabled: entry.enabled !== false
              }
            })
            if (saved?.ok) {
              anySynced = true
              const currentLocal = readLocalFallback()
              if (currentLocal[key]) {
                writeLocalFallback({
                  ...currentLocal,
                  [key]: {
                    ...saved.entry,
                    folderId: entry.folderId,
                    relPath: entry.relPath,
                    pendingSync: false
                  }
                })
              }
              if (saved.entry?.hash) {
                cacheSet(`${key}:${saved.entry.hash}`, safe)
              }
            }
          } catch {
            // Keep pendingSync so a later refresh can retry
          }
        }
      } finally {
        syncingPending = false
      }
      if (anySynced && !disposed) {
        void refreshFromBackend()
      }
    }

    async function refreshFromBackend() {
      if (disposed) return
      $snapshot.set({ ...$snapshot.get(), loading: true })
      try {
        const res = await callBackend('/state')
        if (disposed) return
        if (res && res.ok) {
          const prevLocal = readLocalFallback()
          const prevSynced = readSyncedKeys()
          const backendEntries = res.entries || {}
          const mergedMeta = { ...backendEntries }
          for (const [k, v] of Object.entries(mergedMeta)) {
            if (prevLocal[k]?.folderId && prevLocal[k]?.relPath) {
              mergedMeta[k] = {
                ...v,
                folderId: prevLocal[k].folderId,
                relPath: prevLocal[k].relPath
              }
            }
          }
          const pendingToSync = {}
          for (const [k, v] of Object.entries(prevLocal)) {
            if (!v || typeof v !== 'object') continue
            if (v.pendingSync || (!backendEntries[k] && !prevSynced.has(k))) {
              const preserved = { ...v, pendingSync: true }
              mergedMeta[k] = preserved
              pendingToSync[k] = preserved
            }
          }
          writeSyncedKeys(new Set(Object.keys(backendEntries)))
          writeLocalFallback(mergedMeta)
          $snapshot.set({
            ...$snapshot.get(),
            profiles: Array.isArray(res.profiles) && res.profiles.length ? res.profiles : ['default'],
            entries: backendEntries,
            backendAvailable: true,
            backendError: null,
            loading: false
          })
          await applyWallpaper()
          if (Object.keys(pendingToSync).length) {
            void syncPendingEntries(pendingToSync)
          }
          return
        }
        $snapshot.set({
          ...$snapshot.get(),
          entries: readLocalFallback(),
          backendAvailable: false,
          backendError: res?.error || 'Backend returned an error.',
          loading: false
        })
      } catch (err) {
        if (disposed) return
        $snapshot.set({
          ...$snapshot.get(),
          entries: readLocalFallback(),
          backendAvailable: false,
          backendError: String(err?.message || err || 'Backend unavailable'),
          loading: false
        })
      }
      await applyWallpaper()
    }

    const unsubProfile = $profileAtom ? $profileAtom.subscribe(() => void applyWallpaper()) : () => {}

    let eventTimer = null
    const unsubEvents = ctx.onEvent('*', ev => {
      const t = String(ev?.type || '')
      if (/tool|turn|session|plugin/i.test(t)) {
        if (eventTimer) eventTimer()
        eventTimer = ctx.setTimeout(() => {
          eventTimer = null
          void refreshFromBackend()
        }, 600)
      }
    })

    ctx.setInterval(() => {
      void refreshFromBackend()
    }, 20000)

    void refreshFromBackend()

    // --------------------------------------------------------- Settings UI

    function SettingsPage() {
      const snap = useValue($snapshot)
      const [selectedProfile, setSelectedProfile] = useState(() => getFocusedProfile())
      const [folders, setFolders] = useState([])
      const [selectedFolderId, setSelectedFolderId] = useState(null)
      const [folderFiles, setFolderFiles] = useState([])
      const [thumbs, setThumbs] = useState({})
      const [busyMsg, setBusyMsg] = useState('')
      const [errMsg, setErrMsg] = useState('')
      const [previewUrl, setPreviewUrl] = useState(null)

      const entries = useMemo(() => {
        const local = readLocalFallback()
        const out = { ...local, ...snap.entries }
        for (const [k, v] of Object.entries(local)) {
          if (v && typeof v === 'object' && v.pendingSync) {
            out[k] = v
          }
        }
        return out
      }, [snap.entries, snap.backendAvailable])
      const knownProfiles = useMemo(() => {
        const set = new Set(['default', ...(snap.profiles || []), snap.activeProfile, ...Object.keys(entries)])
        set.delete('*')
        return ['*', ...Array.from(set).filter(Boolean).sort()]
      }, [snap.profiles, snap.activeProfile, entries])

      const activeEntry = entries[selectedProfile] || null

      useEffect(() => {
        let cancelled = false
        async function loadPreview() {
          if (!activeEntry) {
            setPreviewUrl(null)
            return
          }
          const url = await loadImageForEntry(selectedProfile, activeEntry)
          if (!cancelled) setPreviewUrl(url)
        }
        void loadPreview()
        return () => {
          cancelled = true
        }
      }, [selectedProfile, activeEntry?.hash, activeEntry?.filename, activeEntry?.relPath])

      async function loadFolders(preferredId) {
        if (typeof ctx.files?.folders !== 'function') return
        const list = await ctx.files.folders()
        setFolders(list)
        const target =
          (preferredId && list.find(f => f.id === preferredId)?.id) ||
          (selectedFolderId && list.find(f => f.id === selectedFolderId)?.id) ||
          list[0]?.id ||
          null
        setSelectedFolderId(target)
        if (target) {
          await loadFiles(target)
        } else {
          setFolderFiles([])
        }
      }

      async function loadFiles(folderId) {
        if (!folderId || typeof ctx.files?.list !== 'function') {
          setFolderFiles([])
          return
        }
        const res = await ctx.files.list(folderId, '')
        if (!res?.ok) {
          setErrMsg(res?.message || 'Could not list granted folder.')
          setFolderFiles([])
          return
        }
        const imgs = (res.entries || [])
          .filter(e => !e.isDirectory && IMAGE_EXT_RE.test(e.name))
          .sort((a, b) => a.name.localeCompare(b.name))
        setFolderFiles(imgs)

        // Load lightweight preview thumbnails sequentially for the first 24 images
        for (const item of imgs.slice(0, 24)) {
          const key = `${folderId}:${item.path}`
          if (thumbs[key]) continue
          const fileRes = await ctx.files.readDataUrl(folderId, item.path)
          const safe = sanitizeDataUrl(fileRes?.url)
          if (safe) {
            setThumbs(prev => (prev[key] ? prev : { ...prev, [key]: safe }))
          }
        }
      }

      useEffect(() => {
        void loadFolders()
      }, [])

      async function handleGrantFolder() {
        setErrMsg('')
        const res = await ctx.files.requestFolder()
        if (!res?.ok) {
          if (res?.error !== 'cancelled') {
            setErrMsg(res?.message || 'Could not grant folder.')
          }
          return
        }
        if (res.folder?.id) {
          await loadFolders(res.folder.id)
        }
      }

      async function handleApplyFolderFile(fileEntry) {
        if (!selectedFolderId) return
        setErrMsg('')
        setBusyMsg(`Applying ${fileEntry.name}…`)
        try {
          const dataRes = await ctx.files.readDataUrl(selectedFolderId, fileEntry.path)
          if (!dataRes?.ok || !dataRes.url) {
            throw new Error(dataRes?.message || 'Failed to read image file.')
          }
          const safe = sanitizeDataUrl(dataRes.url)
          if (!safe) {
            throw new Error('Unsupported or malformed image file.')
          }

          const local = readLocalFallback()
          const prev = entries[selectedProfile] || local[selectedProfile] || {}
          const localHash = `local-${Date.now()}`
          const nextLocalEntry = {
            enabled: prev.enabled !== false,
            label: fileEntry.name,
            position: prev.position || 'right center',
            fit: prev.fit || 'cover',
            scrim_left: clampPct(prev.scrim_left, 55),
            scrim_mid: clampPct(prev.scrim_mid, 35),
            scrim_right: clampPct(prev.scrim_right, 10),
            folderId: selectedFolderId,
            relPath: fileEntry.path,
            hash: localHash,
            pendingSync: true
          }
          writeLocalFallback({
            ...local,
            [selectedProfile]: nextLocalEntry
          })
          cacheSet(`${selectedProfile}:${localHash}`, safe)

          let savedToBackend = false
          try {
            const saved = await callBackend('/wallpaper', {
              method: 'POST',
              body: {
                target: selectedProfile,
                data_url: safe,
                filename: fileEntry.name,
                position: nextLocalEntry.position,
                fit: nextLocalEntry.fit,
                scrim_left: nextLocalEntry.scrim_left,
                scrim_mid: nextLocalEntry.scrim_mid,
                scrim_right: nextLocalEntry.scrim_right,
                enabled: nextLocalEntry.enabled
              }
            })
            if (!saved?.ok) {
              throw new Error(saved?.error || 'Backend failed to save wallpaper.')
            }
            savedToBackend = true
            const latestLocal = readLocalFallback()
            writeLocalFallback({
              ...latestLocal,
              [selectedProfile]: {
                ...saved.entry,
                folderId: selectedFolderId,
                relPath: fileEntry.path,
                pendingSync: false
              }
            })
            const synced = readSyncedKeys()
            synced.add(selectedProfile)
            writeSyncedKeys(synced)
            if (saved.entry?.hash) {
              cacheSet(`${selectedProfile}:${saved.entry.hash}`, safe)
            }
          } catch (syncErr) {
            setErrMsg(`Saved locally; backend sync pending (${String(syncErr?.message || syncErr)}).`)
          }

          await refreshFromBackend()
          host.notify({
            kind: 'success',
            message: savedToBackend
              ? `Wallpaper updated for ${profileLabel(selectedProfile)}.`
              : `Wallpaper saved locally for ${profileLabel(selectedProfile)} (will sync when backend is ready).`
          })
        } catch (err) {
          setErrMsg(String(err?.message || err))
        } finally {
          setBusyMsg('')
        }
      }

      async function handleUpdateOptions(patch) {
        if (!activeEntry) return
        setErrMsg('')
        const nextEntry = { ...activeEntry, ...patch }
        const local = readLocalFallback()
        const localEntry = local[selectedProfile] || {}
        const wasPending = Boolean(localEntry.pendingSync || activeEntry.pendingSync)
        writeLocalFallback({
          ...local,
          [selectedProfile]: {
            ...localEntry,
            ...nextEntry,
            pendingSync: true
          }
        })

        try {
          let res = await callBackend('/wallpaper', {
            method: 'POST',
            body: { target: selectedProfile, ...patch }
          })
          if ((!res?.ok && /no wallpaper configured/i.test(String(res?.error || ''))) || wasPending) {
            const folderId = localEntry.folderId || activeEntry.folderId
            const relPath = localEntry.relPath || activeEntry.relPath
            if (folderId && relPath && typeof ctx.files?.readDataUrl === 'function') {
              const dataRes = await ctx.files.readDataUrl(folderId, relPath)
              const safe = sanitizeDataUrl(dataRes?.url)
              if (safe) {
                res = await callBackend('/wallpaper', {
                  method: 'POST',
                  body: {
                    target: selectedProfile,
                    data_url: safe,
                    filename: nextEntry.label || nextEntry.filename,
                    position: nextEntry.position || 'right center',
                    fit: nextEntry.fit || 'cover',
                    scrim_left: clampPct(nextEntry.scrim_left, 55),
                    scrim_mid: clampPct(nextEntry.scrim_mid, 35),
                    scrim_right: clampPct(nextEntry.scrim_right, 10),
                    enabled: nextEntry.enabled !== false
                  }
                })
              }
            }
          }
          if (!res?.ok) throw new Error(res?.error || 'Update failed')
          const latestLocal = readLocalFallback()
          if (latestLocal[selectedProfile]) {
            writeLocalFallback({
              ...latestLocal,
              [selectedProfile]: {
                ...latestLocal[selectedProfile],
                ...res.entry,
                pendingSync: false
              }
            })
          }
          const synced = readSyncedKeys()
          synced.add(selectedProfile)
          writeSyncedKeys(synced)
        } catch (err) {
          if (snap.backendAvailable) {
            setErrMsg(String(err?.message || err))
          }
        }
        await refreshFromBackend()
      }

      async function handleClear() {
        setErrMsg('')
        const local = { ...readLocalFallback() }
        delete local[selectedProfile]
        writeLocalFallback(local)
        const synced = readSyncedKeys()
        synced.delete(selectedProfile)
        writeSyncedKeys(synced)

        try {
          await callBackend(`/wallpaper/${encodeURIComponent(selectedProfile)}`, { method: 'DELETE' })
        } catch (err) {
          if (snap.backendAvailable) {
            setErrMsg(String(err?.message || err))
          }
        }
        await refreshFromBackend()
        host.notify({ kind: 'info', message: `Cleared wallpaper for ${profileLabel(selectedProfile)}.` })
      }

      const currentScrimPreset = scrimPresetId(activeEntry)

      return jsxs('div', {
        className: 'space-y-6 text-sm text-(--ui-text-primary)',
        children: [
          jsxs('div', {
            className: 'flex flex-wrap items-center justify-between gap-2',
            children: [
              jsxs('div', {
                className: 'space-y-1',
                children: [
                  jsx('p', {
                    className: 'text-(--ui-text-secondary)',
                    children:
                      'Assign background images per agent profile (or a global * fallback). Each profile’s art follows the focused chat automatically.'
                  }),
                  jsxs('div', {
                    className: 'flex flex-wrap items-center gap-2 text-xs text-(--ui-text-tertiary)',
                    children: [
                      jsx(Badge, {
                        variant: snap.backendAvailable ? 'success' : 'muted',
                        children: snap.backendAvailable ? 'Backend synced' : 'Local folder cache only'
                      }),
                      jsx('span', { children: `Focused chat profile: ${snap.activeProfile}` })
                    ]
                  })
                ]
              }),
              jsx(Button, {
                type: 'button',
                variant: 'outline',
                size: 'sm',
                onClick: () => void refreshFromBackend(),
                children: jsxs('span', {
                  className: 'inline-flex items-center gap-1.5',
                  children: [jsx(Codicon, { name: 'refresh' }), 'Refresh']
                })
              })
            ]
          }),

          snap.backendAvailable === false &&
            jsxs('div', {
              className: 'rounded-md border border-(--ui-stroke-secondary) p-3 text-xs text-(--ui-text-secondary) space-y-1.5',
              children: [
                jsx('p', {
                  children:
                    'Backend API is not active on the current profile’s gateway yet (agent tools & cross-profile sync need it enabled):'
                }),
                jsx('pre', {
                  className: 'font-mono text-xs text-(--ui-text-primary) select-all',
                  children: 'hermes plugins enable chat-wallpapers'
                }),
                jsx('p', {
                  children: 'Images picked from granted folders below still work immediately via local storage.'
                })
              ]
            }),

          errMsg &&
            jsx('div', {
              role: 'alert',
              className: 'rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive',
              children: errMsg
            }),

          busyMsg &&
            jsx('div', {
              role: 'status',
              className: 'text-xs text-(--ui-text-secondary)',
              children: busyMsg
            }),

          jsx(Separator, {}),

          jsxs('section', {
            className: 'space-y-1',
            children: [
              jsx(ListRow, {
                title: 'Target profile',
                description: 'Choose which agent profile (or * fallback) to configure.',
                action: jsxs('div', {
                  className: 'flex flex-wrap items-center gap-2',
                  children: [
                    jsxs(Select, {
                      value: selectedProfile,
                      onValueChange: setSelectedProfile,
                      children: [
                        jsx(SelectTrigger, {
                          className: 'w-52',
                          children: jsx(SelectValue, { placeholder: 'Select profile' })
                        }),
                        jsx(SelectContent, {
                          children: knownProfiles.map(p =>
                            jsx(SelectItem, { value: p, children: profileLabel(p) }, p)
                          )
                        })
                      ]
                    }),
                    selectedProfile !== snap.activeProfile &&
                      jsx(Button, {
                        type: 'button',
                        variant: 'ghost',
                        size: 'sm',
                        onClick: () => setSelectedProfile(snap.activeProfile),
                        children: 'Use focused'
                      })
                  ]
                })
              })
            ]
          }),

          jsx(Separator, {}),

          jsxs('section', {
            className: 'space-y-2',
            children: [
              jsxs('div', {
                className: 'flex items-center justify-between gap-2',
                children: [
                  jsx('h3', {
                    className: 'font-medium text-foreground',
                    children: `Active wallpaper for ${profileLabel(selectedProfile)}`
                  }),
                  activeEntry &&
                    jsx(Button, {
                      type: 'button',
                      variant: 'outline',
                      size: 'sm',
                      onClick: () => void handleClear(),
                      children: jsxs('span', {
                        className: 'inline-flex items-center gap-1.5',
                        children: [jsx(Codicon, { name: 'trash' }), 'Clear']
                      })
                    })
                ]
              }),

              !activeEntry
                ? jsx(EmptyState, {
                    title: `No wallpaper set for ${profileLabel(selectedProfile)}`,
                    description: 'Pick an image from a granted folder below, or ask the agent to call chat_wallpaper_set.'
                  })
                : jsxs('div', {
                    className: 'space-y-1',
                    children: [
                      jsx('div', {
                        className:
                          'relative h-36 w-full overflow-hidden rounded-lg border border-(--ui-stroke-secondary) bg-(--ui-bg-chrome)',
                        style: previewUrl
                          ? {
                              backgroundImage: `linear-gradient(to right, color-mix(in srgb, var(--ui-bg-chrome) ${clampPct(activeEntry.scrim_left, 55)}%, transparent) 0%, color-mix(in srgb, var(--ui-bg-chrome) ${clampPct(activeEntry.scrim_mid, 35)}%, transparent) 55%, color-mix(in srgb, var(--ui-bg-chrome) ${clampPct(activeEntry.scrim_right, 10)}%, transparent) 100%), url("${previewUrl}")`,
                              backgroundSize: activeEntry.fit === 'contain' ? 'contain' : 'cover',
                              backgroundPosition: activeEntry.position || 'right center',
                              backgroundRepeat: 'no-repeat'
                            }
                          : undefined,
                        children: jsxs('div', {
                          className: 'flex h-full flex-col justify-between p-3',
                          children: [
                            jsxs('div', {
                              className: 'flex items-center gap-2',
                              children: [
                                jsx(Badge, {
                                  variant: activeEntry.enabled !== false ? 'success' : 'muted',
                                  children: activeEntry.enabled !== false ? 'Active' : 'Paused'
                                }),
                                jsx('span', {
                                  className: 'text-xs font-medium text-foreground',
                                  children: activeEntry.label || activeEntry.filename || 'Selected image'
                                }),
                                activeEntry.size_bytes > 0 &&
                                  jsx('span', {
                                    className: 'text-xs text-(--ui-text-tertiary)',
                                    children: formatBytes(activeEntry.size_bytes)
                                  })
                              ]
                            }),
                            jsx('p', {
                              className: 'max-w-xs text-xs text-(--ui-text-secondary)',
                              children: 'Sample chat text preview over the left readability scrim.'
                            })
                          ]
                        })
                      }),

                      jsx(ToggleRow, {
                        label: 'Show wallpaper',
                        description: 'Temporarily hide without removing the saved image.',
                        checked: activeEntry.enabled !== false,
                        onChange: checked => void handleUpdateOptions({ enabled: checked })
                      }),

                      jsx(ListRow, {
                        title: 'Alignment',
                        description: 'Anchor point inside the chat surface.',
                        action: jsxs(Select, {
                          value: activeEntry.position || 'right center',
                          onValueChange: val => void handleUpdateOptions({ position: val }),
                          children: [
                            jsx(SelectTrigger, {
                              className: 'w-48',
                              children: jsx(SelectValue, {})
                            }),
                            jsx(SelectContent, {
                              children: POSITIONS.map(p =>
                                jsx(SelectItem, { value: p.value, children: p.label }, p.value)
                              )
                            })
                          ]
                        })
                      }),

                      jsx(ListRow, {
                        title: 'Image fit',
                        description: 'Cover fills the whole chat area; contain keeps the entire artwork visible.',
                        action: jsxs(Select, {
                          value: activeEntry.fit || 'cover',
                          onValueChange: val => void handleUpdateOptions({ fit: val }),
                          children: [
                            jsx(SelectTrigger, {
                              className: 'w-48',
                              children: jsx(SelectValue, {})
                            }),
                            jsx(SelectContent, {
                              children: FITS.map(f =>
                                jsx(SelectItem, { value: f.value, children: f.label }, f.value)
                              )
                            })
                          ]
                        })
                      }),

                      jsx(ListRow, {
                        title: 'Readability scrim',
                        description: 'Theme-tinted left-to-right fade so chat text stays crisp.',
                        action: jsxs(Select, {
                          value: currentScrimPreset,
                          onValueChange: val => {
                            const preset = SCRIM_PRESETS.find(p => p.id === val)
                            if (preset) {
                              void handleUpdateOptions({
                                scrim_left: preset.left,
                                scrim_mid: preset.mid,
                                scrim_right: preset.right
                              })
                            }
                          },
                          children: [
                            jsx(SelectTrigger, {
                              className: 'w-52',
                              children: jsx(SelectValue, {})
                            }),
                            jsx(SelectContent, {
                              children: [
                                ...SCRIM_PRESETS.map(p =>
                                  jsx(SelectItem, { value: p.id, children: p.label }, p.id)
                                ),
                                currentScrimPreset === 'custom' &&
                                  jsx(
                                    SelectItem,
                                    {
                                      value: 'custom',
                                      children: `Custom (${activeEntry.scrim_left}/${activeEntry.scrim_mid}/${activeEntry.scrim_right}%)`
                                    },
                                    'custom'
                                  )
                              ]
                            })
                          ]
                        })
                      })
                    ]
                  })
            ]
          }),

          jsx(Separator, {}),

          jsxs('section', {
            className: 'space-y-3',
            children: [
              jsxs('div', {
                className: 'flex flex-wrap items-center justify-between gap-2',
                children: [
                  jsxs('div', {
                    children: [
                      jsx('h3', {
                        className: 'font-medium text-foreground',
                        children: 'Pick an image from a folder'
                      }),
                      jsx('p', {
                        className: 'text-xs text-(--ui-text-tertiary)',
                        children: 'Grant ~/Documents/Backgrounds (or any folder) once, then click an image to apply it.'
                      })
                    ]
                  }),
                  jsxs('div', {
                    className: 'flex items-center gap-2',
                    children: [
                      folders.length > 0 &&
                        jsxs(Select, {
                          value: selectedFolderId || undefined,
                          onValueChange: id => {
                            setSelectedFolderId(id)
                            void loadFiles(id)
                          },
                          children: [
                            jsx(SelectTrigger, {
                              className: 'w-48',
                              children: jsx(SelectValue, { placeholder: 'Select folder' })
                            }),
                            jsx(SelectContent, {
                              children: folders.map(f =>
                                jsx(SelectItem, { value: f.id, children: f.name }, f.id)
                              )
                            })
                          ]
                        }),
                      jsx(Button, {
                        type: 'button',
                        variant: 'outline',
                        size: 'sm',
                        onClick: () => void handleGrantFolder(),
                        children: jsxs('span', {
                          className: 'inline-flex items-center gap-1.5',
                          children: [
                            jsx(Codicon, { name: 'folder-opened' }),
                            folders.length ? 'Add folder…' : 'Grant folder…'
                          ]
                        })
                      })
                    ]
                  })
                ]
              }),

              !folders.length
                ? jsx(EmptyState, {
                    title: 'No image folder granted yet',
                    description: 'Click “Grant folder…” and select your Backgrounds folder.'
                  })
                : !folderFiles.length
                  ? jsx(EmptyState, {
                      title: 'No images found in this folder',
                      description: 'Supported formats: PNG, WebP, JPEG, GIF, AVIF.'
                    })
                  : jsx('div', {
                      className: 'grid grid-cols-2 gap-3 sm:grid-cols-3',
                      children: folderFiles.map(file => {
                        const thumbUrl = thumbs[`${selectedFolderId}:${file.path}`]
                        const isSelected =
                          activeEntry &&
                          (activeEntry.label === file.name || activeEntry.relPath === file.path)
                        return jsxs(
                          'button',
                          {
                            type: 'button',
                            onClick: () => void handleApplyFolderFile(file),
                            className:
                              'group flex flex-col overflow-hidden rounded-md border text-left transition ' +
                              (isSelected
                                ? 'border-(--ui-accent) ring-1 ring-(--ui-accent)'
                                : 'border-(--ui-stroke-secondary) hover:border-(--ui-text-tertiary)'),
                            children: [
                              jsx('div', {
                                className: 'h-24 w-full bg-(--ui-bg-chrome)',
                                style: thumbUrl
                                  ? {
                                      backgroundImage: `url("${thumbUrl}")`,
                                      backgroundSize: 'cover',
                                      backgroundPosition: 'center'
                                    }
                                  : undefined
                              }),
                              jsxs('div', {
                                className: 'flex items-center justify-between gap-1.5 px-2 py-1.5',
                                children: [
                                  jsx('span', {
                                    className: 'truncate text-xs text-foreground',
                                    children: file.name
                                  }),
                                  isSelected && jsx(Codicon, { name: 'check' })
                                ]
                              })
                            ]
                          },
                          file.path
                        )
                      })
                    })
            ]
          }),

          Object.keys(entries).length > 0 &&
            jsxs(Fragment, {
              children: [
                jsx(Separator, {}),
                jsxs('section', {
                  className: 'space-y-2',
                  children: [
                    jsx('h3', {
                      className: 'font-medium text-foreground',
                      children: 'Configured profiles'
                    }),
                    jsx('div', {
                      className: 'flex flex-wrap gap-2',
                      children: Object.entries(entries).map(([prof, info]) =>
                        jsxs(
                          Button,
                          {
                            type: 'button',
                            size: 'sm',
                            variant: selectedProfile === prof ? 'secondary' : 'outline',
                            onClick: () => setSelectedProfile(prof),
                            children: [
                              profileLabel(prof),
                              ' · ',
                              info.label || info.filename || 'image',
                              info.enabled === false ? ' (paused)' : ''
                            ]
                          },
                          prof
                        )
                      )
                    })
                  ]
                })
              ]
            })
        ]
      })
    }

    ctx.registerSettingsPage?.({
      id: 'main',
      title: 'Chat Wallpapers',
      icon: 'file-media',
      render: () => jsx(SettingsPage, {})
    })

    ctx.register({
      id: 'open-settings',
      area: PALETTE_AREA,
      data: {
        id: `${ID}.open-settings`,
        label: 'Chat Wallpapers: Open settings',
        keywords: ['wallpaper', 'background', 'theme', 'profile', 'image'],
        run: () => host.navigate(pluginSettingsHref(`${ID}:main`))
      }
    })

    ctx.onDispose(() => {
      disposed = true
      if (eventTimer) {
        eventTimer()
        eventTimer = null
      }
      unsubProfile()
      unsubEvents()
      clearCssVars()
      styleEl.remove()
      imageCache.clear()
    })
  }
}
