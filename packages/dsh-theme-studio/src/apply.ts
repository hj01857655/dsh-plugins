/**
 * Resolving preferences into dsh's theme-override wire format.
 *
 * This module is deliberately pure: it turns a preference set into the
 * `{ light, dark }` token pairs that `ctx.theme.overrideTokens` accepts, and
 * never touches the DOM.
 *
 * The split matters because the override API requires BOTH palette values per
 * token. The natural place to get that wrong — picking one value for whichever
 * mode you happen to be in — is exactly what a pure function can be checked for
 * in tests, and what the old DOM-writing version did implicitly.
 *
 * The previous version wrote custom properties straight onto `document.body`.
 * That appeared to work, because dsh's presenter only retracts variables it
 * wrote itself, but it forfeited the stacking order, the paired light/dark
 * values and the dispose story, and left two theme plugins able to overwrite
 * each other with no way to say who won.
 *
 * WHAT THIS MODULE DELIBERATELY DOES NOT DO: write `--dsh-content-font-size`.
 * That token belongs to the official Appearance row, and an override layer sits
 * on top of the theme snapshot — so overriding it does not change the setting,
 * it hides it. The official stepper would keep displaying a number the UI no
 * longer rendered, and the user would see two controls disagreeing. Density is
 * instead a preset over the host's own value: see `DENSITY_FONT_SIZE` and
 * `ctx.theme.setFontSize()` in `client/index.tsx`.
 *
 * @module apply
 */

import type { ThemePreferences, ThemePreset } from './types.js'
import { CUSTOM_ID_PREFIX } from './types.js'
import { DEFAULT_MONO_STACK, fontOption } from './fonts.js'
import { accentTokens } from './tokens.js'
import { getPreset } from './themes.js'
import { ensureDarkContrast, ensureLightContrast, parseCustomCss } from './io.js'

/** One token's value in each palette — the shape `overrideTokens` demands. */
export interface TokenModes {
  light: string
  dark: string
}

/** Token name → paired values; the `ctx.theme.overrideTokens` argument. */
export type TokenOverrides = Record<string, TokenModes>

/** Result of resolving preferences into an override layer. */
export interface ResolvedTheme {
  overrides: TokenOverrides
  /** True when the dark-mode contrast guard changed the chosen accent. */
  contrastAdjusted: boolean
  /** True when the light-mode contrast guard changed the chosen accent. */
  lightAdjusted: boolean
  /** The accent in effect per mode, for the panel to display. */
  accent: { light: string | null; dark: string | null }
}

/**
 * Resolve the accent color into a light/dark pair.
 *
 * Each side is guarded independently: a color that reads well on white can sink
 * into a dark surface (dark guard, lightening it), and a pale accent that reads
 * fine as a link on white vanishes as a button fill (light guard, darkening
 * it). Both report separately so the panel can say which side moved.
 */
function resolveAccentPair(prefs: ThemePreferences): {
  light: string | null
  dark: string | null
  adjusted: boolean
  lightAdjusted: boolean
} {
  const lightRaw = prefs.accentColor
  const darkRaw = prefs.darkAccentColor ?? prefs.accentColor

  let light: string | null = lightRaw !== null && lightRaw.trim() !== '' ? lightRaw : null
  let dark: string | null = null
  let adjusted = false
  let lightAdjusted = false
  if (darkRaw !== null && darkRaw.trim() !== '') {
    const guarded = ensureDarkContrast(darkRaw)
    dark = guarded.color
    adjusted = guarded.adjusted
  }
  // A pale accent that reads fine as a link on white vanishes as a button fill,
  // because the host paints the button's label in near-white on that fill in
  // light mode. The dark guard alone left this failure mode silent — no
  // warning, just a disappearing-label button.
  if (light !== null) {
    const guarded = ensureLightContrast(light)
    lightAdjusted = guarded.adjusted
    if (guarded.adjusted) light = guarded.color
  }

  return { light, dark, adjusted, lightAdjusted }
}

/**
 * Look up a preset id across the built-ins and the user's custom themes.
 *
 * Built-ins win on an exact id match; custom themes are only consulted for
 * `custom:`-prefixed references, so a custom theme can never shadow a built-in
 * by naming itself `ocean`.
 */
function findPreset(id: string, customs: readonly ThemePreset[]): ThemePreset | undefined {
  if (id.startsWith(CUSTOM_ID_PREFIX)) {
    return customs.find((t) => t.id === id)
  }
  return getPreset(id)
}

/**
 * Build the override layer for a preference set.
 *
 * Precedence, lowest to highest: preset accents → explicit accent color →
 * density and font axes → the user's custom CSS. A later source overwrites an
 * earlier one per token, which is what makes "pick a preset, then tweak the
 * accent" behave the way a user expects.
 *
 * @param prefs - the stored preferences.
 * @param isDark - whether the host is in dark mode now. Used only to decide
 *   which accent the panel reports as active; the emitted layer always carries
 *   both values.
 * @param customs - the user's saved custom themes, searched when a preference
 *   references a `custom:` id. Defaults to none, which keeps every existing
 *   caller (and the guard test) working unchanged.
 */
export function resolveOverrides(
  prefs: ThemePreferences,
  isDark: boolean,
  customs: readonly ThemePreset[] = [],
): ResolvedTheme {
  const overrides: TokenOverrides = {}

  // 1. Preset accents. A preset without a dark palette repeats its light value,
  //    which is what the API requires rather than what a single-value design
  //    would have produced.
  // 1. The presets, one half of the pair at a time: the light side takes the
  //    light half of `preset`, the dark side the dark half of `darkPreset`.
  //    A side left unset falls back to the other side's preset rather than to no
  //    palette at all — `overrideTokens` needs a value for both modes, and a
  //    preset that painted only one half would put a light background under dark
  //    text on the other.
  const lightSource = prefs.preset !== null ? findPreset(prefs.preset, customs) : undefined
  const darkSource = prefs.darkPreset !== null ? findPreset(prefs.darkPreset, customs) : undefined
  const lightPreset = lightSource ?? darkSource
  const darkPreset = darkSource ?? lightSource
  if (lightPreset !== undefined && darkPreset !== undefined) {
    const lightPalette = lightPreset.tokens
    const darkPalette = darkPreset.darkTokens ?? darkPreset.tokens
    const names = new Set([...Object.keys(lightPalette), ...Object.keys(darkPalette)])
    for (const name of names) {
      const light = lightPalette[name] ?? darkPalette[name]
      const dark = darkPalette[name] ?? lightPalette[name]
      if (light === undefined || dark === undefined) continue
      overrides[name] = { light, dark }
    }
  }

  // 2. An explicit accent color wins over the preset, per mode.
  const { light, dark, adjusted, lightAdjusted } = resolveAccentPair(prefs)
  if (light !== null) {
    const lightTokens = accentTokens(light)
    const darkTokens = dark !== null && dark !== light ? accentTokens(dark) : null
    for (const [name, value] of Object.entries(lightTokens)) {
      overrides[name] = { light: value, dark: darkTokens?.[name] ?? value }
    }
  } else if (dark !== null) {
    // Only a dark accent is set: keep whatever the preset gave the light side.
    for (const [name, value] of Object.entries(accentTokens(dark))) {
      const existing = overrides[name]
      if (existing !== undefined) existing.dark = value
      else overrides[name] = { light: value, dark: value }
    }
  }

  // 3. Font family is mode-independent, so both sides repeat the same value.
  //
  //    Note the absence of density: the content font size is not a token this
  //    module writes. It goes through `ctx.theme.setFontSize()`, which is the
  //    same entry point the official Appearance control uses, so the two stay in
  //    agreement instead of one shadowing the other.
  //
  //    'system' has no entry in FONT_OPTIONS on purpose — dsh already ships
  //    --dsw-font-family with a platform-appropriate stack, and writing a
  //    near-identical stack over it would only diverge from the host.
  //
  //    The mono token is written for every family, not only 'mono': the code
  //    font is a constant, and a UI-font choice that silently rewrote code
  //    blocks would surprise the user on the one surface they did not touch.
  const option = fontOption(prefs.fontFamily)
  if (option !== undefined) {
    overrides['--dsw-font-family'] = { light: option.stack, dark: option.stack }
    overrides['--dsw-font-mono'] = { light: DEFAULT_MONO_STACK, dark: DEFAULT_MONO_STACK }
  }

  // 4. Custom CSS last — it is the user's explicit escape hatch.
  for (const [name, value] of Object.entries(parseCustomCss(prefs.customCss))) {
    overrides[name] = { light: value, dark: value }
  }

  return {
    overrides,
    contrastAdjusted: adjusted,
    lightAdjusted,
    accent: { light, dark: isDark ? dark : light },
  }
}

/**
 * Every token name this plugin may write, for the guard test.
 *
 * `ctx.theme.overrideTokens` validates the *shape* of a value but not the name,
 * so an unverified name is accepted and then silently does nothing. The guard
 * checks these against dsh's shipped stylesheets.
 */
export function overriddenTokenNames(prefs: ThemePreferences): string[] {
  return Object.keys(resolveOverrides(prefs, false).overrides)
}
