/**
 * Theme Studio panel — customize the dsh UI appearance.
 *
 * This is a pure view. It does not touch `ctx.theme` or the DOM; every write
 * goes through the bridge installed by `client/index.tsx`, so there is exactly
 * one path from a preference to the host theme, and unloading the plugin
 * restores the host exactly.
 *
 * The preview renders with real dsh tokens, not fallbacks: a wrong token looks
 * wrong in the preview too, instead of being masked by a hardcoded color.
 *
 * Border radius follows the host's `--dsw-radius-*` scale rather than a
 * hardcoded value, so a host skin cannot leave the panel's controls square.
 *
 * @module client/view
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'

import type { CustomTheme, Density, FontFamily, ThemePreferences } from '../types.js'
import { DENSITY_VALUES, DEFAULT_PREFERENCES, normalizePreferences } from '../types.js'
import { loadPreferences, savePreferences } from './preferences.js'
import { loadCustomThemes, upsertCustomTheme, deleteCustomTheme, duplicateCustomTheme } from './custom-storage.js'
import { themeFromAccent, buildThemePack, parseThemePack, normalizeCustomTheme } from '../custom.js'
import { DENSITY_FONT_SIZE, densityForFontSize } from '../tokens.js'
import { PRESETS } from '../themes.js'
import { resolveOverrides } from '../apply.js'
import { useApplyBridge } from './index.js'
import {
  ensureStyles, Badge, Button, Card, ConfirmDialog, Field, Input, Modal, SectionTitle, Textarea,
  ToastProvider, useToast,
} from './ui.js'

/**
 * The translate seat the host injects for this plugin's namespace, taken from the
 * official type so the panel and its registration agree on one key domain.
 */
export type Translate = TranslateNS<'theme-studio'>
export interface PanelProps { t: Translate }

/**
 * Which half of the theme pair a control is editing. dsh declares a palette per
 * mode, so the preset picker chooses a theme for one mode at a time rather than
 * forcing one choice onto both.
 */
type PresetSide = 'light' | 'dark'

/**
 * The density presets the panel offers, in display order.
 *
 * Taken from the shared `DENSITY_VALUES` rather than restated here, so the row
 * and the px table it writes from cannot drift apart. The row is not the whole
 * accepted range — every integer from 10 to 22 is reachable in the official
 * Appearance stepper — so selecting none of these is a normal state, not an
 * error.
 */
const DENSITY_OPTIONS = DENSITY_VALUES
type DensityKey = Density

/** The template key for one density's label. */
type DensityLabelKey = `density_${DensityKey}`

// ─── Preset card ───────────────────────────────────────────────
/**
 * A miniature page painted in one preset's own colors.
 *
 * A preset is a full palette per mode, and this is what shows it: the grid used
 * to reduce each theme to two accent dots, which said nothing about the surfaces,
 * labels and borders that actually make a theme read differently. Tokens the
 * preset does not define falls back to the same name read live from dsh itself,
 * so the "None (use default)" card previews the host's palette rather than a
 * guess.
 */
function PresetPane({ tokens }: {
  tokens: Record<string, string>
}): ReactNode {
  const color = (name: string): string => tokens[name] ?? `var(${name})`
  return (
    <div
      style={{
        flex: 1, padding: '6px 7px', background: color('--dsw-alias-bg-base'),
        display: 'flex', flexDirection: 'column', gap: 4, minHeight: 72,
      }}
    >
      {/* Window chrome: one accent dot + a title bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
        <span style={{ width: 6, height: 6, borderRadius: '50%', background: color('--dsw-alias-button-primary-fill') }} />
        <span style={{ flex: 1, height: 4, borderRadius: 'var(--dsw-radius-xs)', background: color('--dsw-alias-label-tertiary'), opacity: 0.45 }} />
      </div>
      {/* User bubble: accent, right-aligned */}
      <div style={{
        alignSelf: 'flex-end', width: '58%', height: 9,
        borderRadius: '8px 8px 2px 8px', background: color('--dsw-alias-button-primary-fill'),
      }} />
      {/* Assistant bubble: surface with two text lines */}
      <div style={{
        alignSelf: 'flex-start', width: '74%', padding: '4px 5px',
        borderRadius: '8px 8px 8px 2px', background: color('--dsw-alias-bg-layer-2'),
        border: `1px solid ${color('--dsw-alias-border-l2')}`,
      }}>
        <div style={{ height: 3, width: '88%', borderRadius: 'var(--dsw-radius-xs)', background: color('--dsw-alias-label-secondary'), opacity: 0.6 }} />
        <div style={{ height: 3, width: '56%', borderRadius: 'var(--dsw-radius-xs)', marginTop: 3, background: color('--dsw-alias-label-tertiary'), opacity: 0.5 }} />
      </div>
      {/* Composer: input bar with an accent send pill */}
      <div style={{
        marginTop: 'auto', display: 'flex', alignItems: 'center', gap: 4, padding: '4px 5px',
        borderRadius: 'var(--dsw-radius-sm)', background: color('--dsw-alias-bg-layer-1'),
        border: `1px solid ${color('--dsw-alias-border-l2')}`,
      }}>
        <span style={{ flex: 1, height: 3, borderRadius: 'var(--dsw-radius-xs)', background: color('--dsw-alias-label-tertiary'), opacity: 0.4 }} />
        <span style={{ width: 12, height: 7, borderRadius: 'var(--dsw-radius-xs)', background: color('--dsw-alias-button-primary-fill') }} />
      </div>
    </div>
  )
}

/** Key colors of a preset, shown as a swatch strip so the palette reads at a glance. */
const SWATCH_TOKENS = [
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-link',
  '--dsw-alias-state-business-primary',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-base',
] as const

/**
 * The full editor's token groups, color tokens only.
 *
 * Typography stays out on purpose: the two family tokens are strings, not
 * colors, and the panel already offers the font-family choice through the
 * Segmented in the font section — a free-text font field would bypass the
 * verified-token philosophy for little gain. Radius stays out because dsh
 * ships no radius token at all (see tokens.ts).
 */
const TOKEN_GROUPS: { labelKey: 'tokenGroupAccent' | 'tokenGroupSurface' | 'tokenGroupLabel' | 'tokenGroupBorder'; tokens: readonly string[] }[] = [
  {
    labelKey: 'tokenGroupAccent',
    tokens: [
      '--dsw-alias-state-business-primary',
      '--dsw-alias-state-business-tertiary',
      '--dsw-alias-brand-primary',
      '--dsw-alias-brand-text',
      '--dsw-alias-link',
      '--dsw-alias-interactive-bg-hover-accent',
      '--dsw-alias-button-primary-fill',
      '--dsw-alias-button-primary-hover',
    ],
  },
  {
    labelKey: 'tokenGroupSurface',
    tokens: [
      '--dsw-alias-bg-base',
      '--dsw-alias-bg-layer-1',
      '--dsw-alias-bg-layer-2',
      '--dsw-alias-bg-layer-3',
      '--dsw-alias-bg-module-platform',
      '--dsw-alias-interactive-bg-hover',
      '--dsw-alias-markdown-code-block',
      '--dsw-alias-turn-trigger-bg',
      '--dsw-alias-turn-trigger-bg-hover',
      '--dsw-alias-scrollbar-bg-l2',
      '--dsw-alias-scrollbar-hover-l2',
    ],
  },
  {
    labelKey: 'tokenGroupLabel',
    tokens: [
      '--dsw-alias-label-primary',
      '--dsw-alias-label-secondary',
      '--dsw-alias-label-tertiary',
      '--dsw-alias-label-caption',
      '--dsw-alias-label-primary-bluish',
    ],
  },
  {
    labelKey: 'tokenGroupBorder',
    tokens: [
      '--dsw-alias-border-l1',
      '--dsw-alias-border-l2',
      '--dsw-alias-border-l3',
    ],
  },
]

function PresetCard({ preset, selected, onClick }: {
  preset: { name: string; description: string; tokens: Record<string, string>; darkTokens?: Record<string, string> }
  selected: boolean
  onClick: () => void
}): ReactNode {
  const swatch = (name: string): string => preset.tokens[name] ?? `var(${name})`
  return (
    <div
      className={`ts-preset-card${selected ? ' is-selected' : ''}`}
      onClick={onClick}
    >
      <div
        style={{
          display: 'flex', height: 64, marginBottom: 8, borderRadius: 'var(--dsw-radius-sm)',
          overflow: 'hidden', border: '1px solid var(--dsw-alias-border-l2)',
        }}
      >
        <PresetPane tokens={preset.tokens} />
        <PresetPane tokens={preset.darkTokens ?? {}} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <strong style={{ fontSize: 13 }}>{preset.name}</strong>
        {selected && <Badge color="success">✓</Badge>}
      </div>
      {preset.description !== '' && (
        <div style={{ fontSize: 11, opacity: 0.65, lineHeight: 1.4, marginBottom: 7 }}>{preset.description}</div>
      )}
      <div style={{ display: 'flex', gap: 4 }}>
        {SWATCH_TOKENS.map((name) => (
          <span
            key={name}
            style={{
              width: 14, height: 14, borderRadius: 'var(--dsw-radius-xs)', display: 'block',
              background: swatch(name), border: '1px solid var(--dsw-alias-border-l2)',
            }}
          />
        ))}
      </div>
    </div>
  )
}

// ─── Segmented control ─────────────────────────────────────────
/**
 * A row of mutually exclusive buttons.
 *
 * `value` may be an empty string, which selects nothing — the density row needs
 * that because the host's font size is not required to match one of the presets
 * (the user can pick 15px or 17px in the official Appearance control).
 */
function Segmented<T extends string>({ value, options, onChange }: {
  value: T | ''
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}): ReactNode {
  // This component owns its own stylesheet: `ensureStyles` only fires from
  // Modal/Spinner elsewhere, so a panel opened straight into this row would
  // otherwise render bare buttons — no track, no radius, no indicator.
  // Component-local styles render as a React element so the rules leave the
  // document when this control unmounts (ui-plugin.md: unmounting removes them).
  const segStyles = (
    <style>{`
.ts-seg{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover)}
.ts-seg-ind{position:absolute;top:4px;left:4px;width:calc((100% - 8px - 2px * (var(--ts-seg-count) - 1)) / var(--ts-seg-count));height:calc(100% - 8px);border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);transform:translateX(calc(var(--ts-seg-index) * (100% + 2px)));transition:transform 160ms ease;pointer-events:none}
.ts-seg-btn{box-sizing:border-box;position:relative;z-index:1;height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color 120ms ease}
.ts-seg-btn:hover{color:var(--dsw-alias-label-primary)}
.ts-seg-btn.is-active{color:var(--dsw-alias-label-primary)}
    `}</style>
  )
  // The sliding indicator matches the host's own SegmentedControl: the tablist
  // carries the segment count and selected index as custom properties, and the
  // indicator derives its width and offset arithmetically instead of measuring
  // the DOM. `value` '' selects nothing, which the density row needs when the
  // host's font size matches no preset.
  const selected = value === '' ? -1 : options.findIndex((opt) => opt.value === value)
  return (
    <>
      {segStyles}
      <div
        className="ts-seg"
        style={
          { '--ts-seg-count': String(options.length), '--ts-seg-index': String(Math.max(selected, 0)) } as CSSProperties
        }
      >
        <span aria-hidden="true" className="ts-seg-ind" />
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={`ts-seg-btn${value === opt.value ? ' is-active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
        </div>
      </>
    )
}

// ─── Color row ─────────────────────────────────────────────────
function ColorRow({ value, onChange, placeholder }: {
  value: string | null
  onChange: (v: string | null) => void
  placeholder: string
}): ReactNode {
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
      <input
        type="color"
        value={value ?? '#4d6bfe'}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: 40, height: 40, cursor: 'pointer', borderRadius: 'var(--dsw-radius-sm)',
          border: '1px solid var(--dsw-alias-border-l2)',
        }}
      />
      <Input
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value.trim() === '' ? null : e.target.value)}
        placeholder={placeholder}
        style={{ maxWidth: 200 }}
      />
      {value !== null && (
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>✕</Button>
      )}
    </div>
  )
}

// ─── Preview ───────────────────────────────────────────────────
function PreviewArea({ t, dark, accentApplied }: {
  t: Translate
  dark: boolean
  accentApplied: string | null
}): ReactNode {
  return (
    <Card
      title={t('preview')}
      icon="👁"
      actions={<Badge color={dark ? 'info' : 'warning'}>{dark ? '🌙 dark' : '☀ light'}</Badge>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          {([
            ['accent', 'var(--dsw-alias-state-business-primary)'],
            ['button', 'var(--dsw-alias-button-primary-fill)'],
            ['label', 'var(--dsw-alias-label-primary)'],
            ['surface', 'var(--dsw-alias-bg-layer-1)'],
          ] as const).map(([label, token]) => (
            <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <i style={{
                width: 18, height: 18, borderRadius: 'var(--dsw-radius-xs)', display: 'block',
                background: token,
                border: '1px solid var(--dsw-alias-border-l2)',
              }} />
              {label}
            </span>
          ))}
        </div>

        <div style={{
          padding: 12, borderRadius: 'var(--dsw-radius-md)',
          border: '1px solid var(--dsw-alias-border-l2)',
          background: 'var(--dsw-alias-bg-layer-1)',
        }}>
          <div
            style={{
              fontSize: 'var(--dsh-content-font-size)',
              fontFamily: 'var(--dsw-font-family)',
              marginBottom: 10,
            }}
          >
            {t('text')}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{
              display: 'inline-block', padding: '7px 16px', borderRadius: 'var(--dsw-radius-sm)',
              background: 'var(--dsw-alias-button-primary-fill)',
              color: 'var(--dsw-alias-label-primary-inverted)',
              fontSize: 13,
            }}>
              {t('button')}
            </span>
            <span style={{
              display: 'inline-block', padding: '7px 16px', borderRadius: 'var(--dsw-radius-sm)',
              border: '1px solid var(--dsw-alias-border-l2)',
              fontSize: 13,
            }}>
              {t('link')}
            </span>
            <a
              href="#preview"
              onClick={(e) => e.preventDefault()}
              style={{ color: 'var(--dsw-alias-link)', fontSize: 13 }}
            >
              {t('link')}
            </a>
          </div>
        </div>

        {accentApplied !== null && (
          <div style={{ fontSize: 11, opacity: 0.6, fontFamily: 'var(--dsw-font-mono)' }}>
            {t('accentApplying')} {accentApplied}
          </div>
        )}
      </div>
    </Card>
  )
}

// ─── Main panel ────────────────────────────────────────────────
function ThemePanelInner({ t }: PanelProps): ReactNode {
  const toast = useToast()
  const bridge = useApplyBridge()
  const [prefs, setPrefs] = useState<ThemePreferences>(loadPreferences)
  const [dark, setDark] = useState(() => bridge.isDark())
  // The font size lives in the host, not in our storage, so it is read from the
  // service on every render pass rather than mirrored into preferences. Two
  // copies could disagree; this one cannot.
  const [fontSize, setFontSize] = useState(() => bridge.fontSize())
  const [contrastAdjusted, setContrastAdjusted] = useState(false)
  const [accentApplied, setAccentApplied] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [presetSide, setPresetSide] = useState<PresetSide>('light')
  const [importText, setImportText] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const fileInput = useRef<HTMLInputElement | null>(null)

  // ─── Custom themes (2.0) ──────────────────────────────────────
  const [customs, setCustoms] = useState<CustomTheme[]>(() => loadCustomThemes())
  const [saveOpen, setSaveOpen] = useState(false)
  const [themeNameDraft, setThemeNameDraft] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<CustomTheme | null>(null)
  // The full token editor edits one custom theme at a time, one mode at a time.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editSide, setEditSide] = useState<PresetSide>('light')
  const editingTheme = editingId !== null ? customs.find((c) => c.id === editingId) ?? null : null

  // A single effect owns every token write: publish through the bridge, persist,
  // and refresh the panel's view of what is in effect.
  useEffect(() => {
    const result = bridge(prefs)
    savePreferences(prefs)
    setContrastAdjusted(result.contrastAdjusted)
    const current = bridge.isDark()
    setDark(current)
    setAccentApplied(current ? result.accent.dark : result.accent.light)
    // The write itself is the host's to perform, so confirm it landed on the next
    // frame instead of assuming: a token dsh kept, or a presenter that never ran,
    // would leave this panel showing a theme the rest of the app never got.
    const frame = requestAnimationFrame(() => {
      const { missing } = bridge.verify()
      if (missing.length > 0) toast('error', `${t('writeBackFailed')}: ${missing.join(', ')}`)
    })
    return () => cancelAnimationFrame(frame)
  }, [prefs, bridge])

  // The host can change the theme independently — the Appearance preference, the
  // OS while the preference is `system`, or a font-size edit in the official row
  // — so follow the service's notification rather than polling the DOM for it.
  // This is also what keeps the density buttons highlighted when the user
  // changes the size in the official control instead of here.
  useEffect(() => bridge.subscribe((next) => {
    setDark(next.dark)
    setFontSize(next.fontSize)
    setAccentApplied(next.dark
      ? (prefs.darkAccentColor ?? prefs.accentColor)
      : prefs.accentColor)
  }), [bridge, prefs.accentColor, prefs.darkAccentColor])

  const update = useCallback(<K extends keyof ThemePreferences>(key: K, value: ThemePreferences[K]) => {
    setPrefs((p) => ({ ...p, [key]: value }))
  }, [])

  /** Which preset field the grid below writes: one picker per mode. */
  const presetField = presetSide === 'light' ? 'preset' : 'darkPreset'

  const handleReset = useCallback(() => {
    // The bridge also restores the font size the host had before this panel
    // first changed it, so a reset returns the official control to its value.
    bridge.reset()
    setPrefs({ ...DEFAULT_PREFERENCES })
    setFontSize(bridge.fontSize())
    setConfirmReset(false)
    toast('success', t('resetted'))
  }, [bridge, t, toast])

  // ─── Custom theme handlers (2.0) ──────────────────────────────
  /** Save the look the current preferences resolve to, under a given name. */
  const handleSaveTheme = useCallback(() => {
    const name = themeNameDraft.trim()
    if (name === '') {
      toast('warning', t('themeNameRequired'))
      return
    }
    // Snapshot the *effective* palette — preset, accent overrides, font and the
    // token half of custom CSS — so "save current" captures what the user sees,
    // not merely the last control they touched.
    const resolved = resolveOverrides(prefs, bridge.isDark(), customs)
    const tokens: Record<string, string> = {}
    const darkTokens: Record<string, string> = {}
    for (const [token, mode] of Object.entries(resolved.overrides)) {
      tokens[token] = mode.light
      darkTokens[token] = mode.dark
    }
    const fallbackAccent = prefs.accentColor ?? '#4d6bfe'
    const theme = normalizeCustomTheme({ name, tokens, darkTokens })
      ?? themeFromAccent(name, fallbackAccent, prefs.darkAccentColor ?? fallbackAccent)
    setCustoms(upsertCustomTheme(theme))
    setPrefs((p) => ({ ...p, preset: theme.id }))
    setSaveOpen(false)
    setThemeNameDraft('')
    toast('success', t('themeSaved'))
  }, [themeNameDraft, prefs, customs, bridge, t, toast])

  /** Apply a custom theme to the light side; dark follows, matching presets. */
  const handleApplyCustom = useCallback((theme: CustomTheme) => {
    setPrefs((p) => ({ ...p, preset: theme.id, darkPreset: null }))
    toast('success', t('themeApplied'))
  }, [t, toast])

  const handleDuplicateTheme = useCallback((id: string) => {
    const result = duplicateCustomTheme(id)
    if (result === null) return
    setCustoms(result.themes)
    toast('success', t('themeDuplicateDone'))
  }, [t, toast])

  const handleDeleteTheme = useCallback(() => {
    if (deleteTarget === null) return
    setCustoms(deleteCustomTheme(deleteTarget.id))
    // A preference still pointing at the deleted theme would silently resolve
    // to nothing (findPreset misses), so release it in the same breath.
    setPrefs((p) => ({
      ...p,
      preset: p.preset === deleteTarget.id ? null : p.preset,
      darkPreset: p.darkPreset === deleteTarget.id ? null : p.darkPreset,
    }))
    toast('success', t('themeDeleted'))
    setDeleteTarget(null)
  }, [deleteTarget, t, toast])

  /** Write one token of one mode of one custom theme, then persist + live-apply. */
  const handleUpdateToken = useCallback((theme: CustomTheme, side: PresetSide, token: string, value: string | null) => {
    const mode = side === 'light' ? theme.tokens : (theme.darkTokens ?? {})
    const tokens = { ...mode }
    if (value === null) delete tokens[token]
    else tokens[token] = value
    const updated: CustomTheme = side === 'light'
      ? { ...theme, tokens, updatedAt: new Date().toISOString() }
      : { ...theme, darkTokens: tokens, updatedAt: new Date().toISOString() }
    setCustoms(upsertCustomTheme(updated))
    // Live re-apply when the edited theme is the one in effect: `prefs` did not
    // change, so the publish effect would not run — push the layer directly.
    if (prefs.preset === theme.id) bridge(prefs)
  }, [prefs, bridge])

  // ─── Theme market (2.0) ───────────────────────────────────────
  const [marketOpen, setMarketOpen] = useState(false)
  const [marketThemes, setMarketThemes] = useState<CustomTheme[]>([])
  const [marketLoading, setMarketLoading] = useState(false)
  const [marketError, setMarketError] = useState<string | null>(null)
  const [installingId, setInstallingId] = useState<string | null>(null)

  const browseMarket = useCallback(async () => {
    setMarketOpen(true)
    setMarketLoading(true)
    setMarketError(null)
    try {
      // The host fetches the index (no CORS, no raw-GitHub dependency in the
      // browser half) and returns only themes that passed token verification.
      const response = await fetch('/api/theme-studio.market')
      const payload = await response.json() as { themes?: CustomTheme[]; error?: string }
      setMarketThemes(Array.isArray(payload.themes) ? payload.themes : [])
      setMarketError(typeof payload.error === 'string' && payload.error !== '' ? payload.error : null)
    } catch (error) {
      setMarketError(error instanceof Error ? error.message : String(error))
    } finally {
      setMarketLoading(false)
    }
  }, [])

  /** Install a market theme as a local copy: a fresh id, the market's palette. */
  const handleInstallMarketTheme = useCallback((theme: CustomTheme) => {
    setInstallingId(theme.id)
    try {
      // id: '' forces normalizeCustomTheme to mint a fresh local id — a market
      // theme is a copy, never a live reference, so uninstalling the market
      // index or a remote edit cannot touch what the user already installed.
      const local = normalizeCustomTheme({ ...theme, id: '' })
      if (local === null) {
        toast('error', t('importFailed'))
        return
      }
      setCustoms(upsertCustomTheme(local))
      toast('success', t('themeSaved'))
    } finally {
      setInstallingId(null)
    }
  }, [t, toast])

  const handleExport = useCallback(() => {
    // 2.0: the export is a whole pack — preferences plus every custom theme —
    // so a theme shared to another machine reconstructs fully on import.
    const json = JSON.stringify(buildThemePack(prefs as unknown as Record<string, unknown>, customs), null, 2)
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (clipboard === undefined) {
      setImportText(json)
      setImportOpen(true)
      toast('warning', t('exportFailed'))
      return
    }
    clipboard.writeText(json).then(
      () => toast('success', t('themeExported')),
      () => { setImportText(json); setImportOpen(true); toast('warning', t('exportFailed')) },
    )
  }, [prefs, customs, t, toast])

  const runImport = useCallback((raw: string) => {
    const pack = parseThemePack(raw)
    if (pack === null) {
      toast('error', t('importFailed'))
      return
    }
    // A v2 pack carries its custom themes; upsert keeps ids stable, so
    // re-importing an edited pack updates the themes instead of duplicating.
    for (const theme of pack.themes) upsertCustomTheme(theme)
    setCustoms(loadCustomThemes())
    if (pack.preferences !== null) {
      setPrefs(normalizePreferences(pack.preferences as Partial<ThemePreferences>))
    }
    setImportOpen(false)
    setImportText('')
    toast('success', pack.themes.length > 0 ? `${t('packImported')} +${pack.themes.length}` : t('importSuccess'))
  }, [t, toast])

  const handleFile = useCallback((file: File | undefined) => {
    if (file === undefined) return
    file.text().then(runImport, () => toast('error', t('importFailed')))
  }, [runImport, t, toast])

  // Which preset, if any, the host's current font size corresponds to. Read from
  // the live value rather than a stored field, so the highlight follows the
  // official Appearance stepper too — including to nothing at all when the user
  // picked a size between presets.
  const currentDensity = densityForFontSize(fontSize)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 860 }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <strong style={{
          fontSize: 15,
          background: 'linear-gradient(90deg, var(--dsw-alias-state-business-primary), var(--dsw-alias-link))',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
        }}>🎨 {t('title')}</strong>
        <span style={{ fontSize: 12, opacity: 0.6 }}>{t('subtitle')}</span>
        <span style={{ flex: 1 }} />
        <Button variant="secondary" size="sm" onClick={handleExport}>⤴ {t('export')}</Button>
        <Button variant="secondary" size="sm" onClick={() => setImportOpen((v) => !v)}>⤵ {t('import')}</Button>
        <Button variant="danger" size="sm" onClick={() => setConfirmReset(true)}>↺ {t('reset')}</Button>
      </header>

      {importOpen && (
        <Card title={t('import')} icon="⤵">
          <Field label={t('import')} hint={t('importHint')}>
            <Textarea
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={t('importPlaceholder')}
              rows={5}
            />
          </Field>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => runImport(importText)}
              disabled={importText.trim() === ''}
            >
              {t('import')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()}>
              📄 {t('importFile')}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={(e) => { handleFile(e.target.files?.[0]); e.target.value = '' }}
            />
          </div>
        </Card>
      )}

      <SectionTitle icon="🎭">{t('presetSection')}</SectionTitle>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <Segmented<PresetSide>
          value={presetSide}
          onChange={setPresetSide}
          options={[
            { value: 'light', label: `☀ ${t('presetSideLight')}` },
            { value: 'dark', label: `🌙 ${t('presetSideDark')}` },
          ]}
        />
        <span style={{ fontSize: 11, opacity: 0.55 }}>{t('presetSideHint')}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
        <PresetCard
          preset={{
            name: presetSide === 'light' ? t('noPreset') : t('noPresetDark'),
            description: '',
            tokens: {},
          }}
          selected={prefs[presetField] === null}
          onClick={() => update(presetField, null)}
        />
        {PRESETS.map((p) => (
          <PresetCard
            key={p.id}
            preset={p}
            selected={prefs[presetField] === p.id}
            onClick={() => update(presetField, p.id)}
          />
        ))}
      </div>

      <SectionTitle icon="🗂">{t('myThemesSection')}</SectionTitle>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <Button
          variant="primary"
          size="sm"
          onClick={() => { setThemeNameDraft(''); setSaveOpen(true) }}
        >
          ＋ {t('saveAsTheme')}
        </Button>
        <span style={{ fontSize: 11, opacity: 0.55 }}>{t('importPackHint')}</span>
      </div>
      {customs.length === 0 ? (
        <div style={{ fontSize: 12, opacity: 0.55 }}>{t('myThemesEmpty')}</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
          {customs.map((theme) => (
            <div key={theme.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <PresetCard
                preset={theme}
                selected={prefs.preset === theme.id || prefs.darkPreset === theme.id}
                onClick={() => handleApplyCustom(theme)}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <Button variant="ghost" size="sm" onClick={() => handleApplyCustom(theme)}>{t('themeApply')}</Button>
                <Button variant="ghost" size="sm" onClick={() => { setEditingId(theme.id); setEditSide('light') }}>{t('themeEdit')}</Button>
                <Button variant="ghost" size="sm" onClick={() => handleDuplicateTheme(theme.id)}>{t('themeDuplicate')}</Button>
                <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(theme)}>🗑</Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editingTheme !== null && (
        <Card
          title={t('editorTitle', { name: editingTheme.name })}
          actions={
            <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>{t('editorClose')}</Button>
          }
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            <Segmented<PresetSide>
              value={editSide}
              onChange={setEditSide}
              options={[
                { value: 'light', label: `☀ ${t('presetSideLight')}` },
                { value: 'dark', label: `🌙 ${t('presetSideDark')}` },
              ]}
            />
            <span style={{ fontSize: 11, opacity: 0.55 }}>{t('editorHint')}</span>
          </div>
          {TOKEN_GROUPS.map((group) => {
            const sideTokens = editSide === 'light' ? editingTheme.tokens : (editingTheme.darkTokens ?? {})
            return (
              <div key={group.labelKey} style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 600, opacity: 0.75, marginBottom: 6 }}>{t(group.labelKey)}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {group.tokens.map((token) => (
                    <div key={token} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <code style={{ flex: 1, fontSize: 11, opacity: 0.6, fontFamily: 'var(--dsw-font-mono)' }}>{token}</code>
                      <ColorRow
                        value={sideTokens[token] ?? null}
                        onChange={(v) => handleUpdateToken(editingTheme, editSide, token, v)}
                        placeholder={token}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </Card>
      )}

      <SectionTitle icon="🛍">{t('marketSection')}</SectionTitle>
      {!marketOpen ? (
        <Button variant="secondary" size="sm" onClick={() => { void browseMarket() }}>
          {t('marketBrowse')}
        </Button>
      ) : (
        <Card title={t('marketSection')} actions={<Button variant="ghost" size="sm" onClick={() => setMarketOpen(false)}>{t('editorClose')}</Button>}>
          {marketLoading && <div style={{ fontSize: 12, opacity: 0.6 }}>{t('marketLoading')}</div>}
          {!marketLoading && marketError !== null && (
            <div style={{ fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }}>{t('marketFailed')}: {marketError}</div>
          )}
          {!marketLoading && marketError === null && marketThemes.length === 0 && (
            <div style={{ fontSize: 12, opacity: 0.6 }}>{t('marketEmpty')}</div>
          )}
          {!marketLoading && marketThemes.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
              {marketThemes.map((theme) => (
                <div key={theme.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <PresetCard preset={theme} selected={false} onClick={() => handleInstallMarketTheme(theme)} />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={installingId === theme.id}
                    onClick={() => handleInstallMarketTheme(theme)}
                  >
                    {installingId === theme.id ? '…' : t('marketInstall')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <SectionTitle icon="🌈">{t('accentSection')}</SectionTitle>
      <Card>
        <ColorRow
          value={prefs.accentColor}
          onChange={(v) => update('accentColor', v)}
          placeholder={t('accentPlaceholder')}
        />
        <div style={{ fontSize: 11, opacity: 0.55, marginTop: 6 }}>{t('accentHint')}</div>

        <div style={{ height: 14 }} />
        <Field label={t('darkAccentSection')} hint={t('darkAccentHint')}>
          <ColorRow
            value={prefs.darkAccentColor}
            onChange={(v) => update('darkAccentColor', v)}
            placeholder={t('accentPlaceholder')}
          />
        </Field>
        {contrastAdjusted && (
          <div style={{ marginTop: 8 }}>
            <Badge color="warning">⚠ {t('preserveContrast')}</Badge>
          </div>
        )}
      </Card>

      <SectionTitle icon="📐">{t('densitySection')}</SectionTitle>
      {/* Highlights whichever preset matches the host's current font size, or
          nothing when the user picked a size that is not one of them. Writing
          goes through ctx.theme.setFontSize, so the official Appearance stepper
          stays in step rather than being shadowed. */}
      <Segmented<DensityKey>
        value={currentDensity ?? ''}
        onChange={(v) => {
          bridge.setFontSize(DENSITY_FONT_SIZE[v])
          setFontSize(DENSITY_FONT_SIZE[v])
        }}
        options={DENSITY_OPTIONS.map((value) => ({ value, label: t(`density_${value}` as DensityLabelKey) }))}
      />
      <div style={{ fontSize: 11, opacity: 0.55, marginTop: -8 }}>
        {t('densityHint', { px: fontSize })}
      </div>

      <SectionTitle icon="🔤">{t('fontSection')}</SectionTitle>
      <Segmented<FontFamily>
        value={prefs.fontFamily}
        onChange={(v) => update('fontFamily', v)}
        options={[
          { value: 'system', label: t('fontSystem') },
          { value: 'mono', label: t('fontMono') },
          { value: 'serif', label: t('fontSerif') },
        ]}
      />

      <SectionTitle icon="⚙">{t('behaviorSection')}</SectionTitle>
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <input
            id="theme-animations"
            type="checkbox"
            checked={prefs.animations}
            onChange={(e) => update('animations', e.target.checked)}
            style={{ width: 16, height: 16, cursor: 'pointer' }}
          />
          <label htmlFor="theme-animations" style={{ fontSize: 13, cursor: 'pointer' }}>
            {t('animations')}
          </label>
        </div>
        <div style={{ fontSize: 11, opacity: 0.55, marginTop: 6, marginLeft: 26 }}>
          {t('animationsHint')}
        </div>
      </Card>

      <SectionTitle icon="✏️">{t('customCssSection')}</SectionTitle>
      <Card>
        <Field label={t('customCssSection')} hint={t('customCssHint')}>
          <Textarea
            value={prefs.customCss}
            onChange={(e) => update('customCss', e.target.value)}
            placeholder={t('customCssPlaceholder')}
            rows={4}
          />
        </Field>
      </Card>

      <PreviewArea t={t} dark={dark} accentApplied={accentApplied} />

      {confirmReset && (
        <ConfirmDialog
          title={t('reset')}
          message={t('resetConfirm')}
          confirmLabel={t('reset')}
          danger
          onConfirm={handleReset}
          onClose={() => setConfirmReset(false)}
        />
      )}

      {saveOpen && (
        <Modal
          title={t('saveAsTheme')}
          onClose={() => setSaveOpen(false)}
          width={420}
          footer={<>
            <Button variant="secondary" size="sm" onClick={() => setSaveOpen(false)}>{t('cancel')}</Button>
            <Button variant="primary" size="sm" onClick={handleSaveTheme}>{t('save')}</Button>
          </>}
        >
          <Field label={t('themeName')}>
            <Input
              value={themeNameDraft}
              onChange={(e) => setThemeNameDraft(e.target.value)}
              placeholder={t('themeNamePlaceholder')}
            />
          </Field>
        </Modal>
      )}

      {deleteTarget !== null && (
        <ConfirmDialog
          title={t('themeDelete')}
          message={t('themeDeleteConfirm', { name: deleteTarget.name })}
          confirmLabel={t('themeDelete')}
          danger
          onConfirm={handleDeleteTheme}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  )
}

export function ThemePanel({ t }: PanelProps): ReactNode {
  return <ToastProvider><ThemePanelInner t={t} /></ToastProvider>
}
