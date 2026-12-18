/**
 * The verified dsh design-token surface this plugin is allowed to write.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * An earlier version of this plugin invented its own variable names
 * (`--accent`, `--border`, `--dsh-radius-medium`, `--dsh-transition-fast`).
 * None of them exist in dsh, so nothing the panel did had any effect on the
 * real UI — while the panel's own preview, which read the same invented
 * fallbacks, changed color and made it look li
 * ke it worked.
 *
 * Every name below was read out of the shipped dsh stylesheets
 * (`@deepseek-ai/dsh-client-ui-theme/lib/client.js`), which define the palette
 * on `body` and `body[data-ds-dark-theme]`. Anything not on this list must not
 * be written by this plugin, and `tests/tokens.test.mjs` enforces that.
 *
 * Two consequences that are load-bearing:
 *
 * 1. The palette lives on `body`, not `:root`/`html`. A custom property set on
 *    `documentElement` is inherited INTO body, but body's own declaration wins
 *    — so this plugin must write to `document.body`, which `applyTheme` does.
 * 2. dsh hardcodes `border-radius` per component (including many `50%` circles
 *    and `corner-shape: round`), and ships no motion tokens at all. Radius
 *    therefore has no faithful token target and is deliberately not offered;
 *    animation-reduction is done with a stylesheet instead (see `motionCss`).
 *
 * @module tokens
 */

import type { Density } from './types.js'

/**
 * Surface tokens this plugin derives from one base color per mode.
 *
 * These names were verified in the shipped stylesheet's `body` and
 * `body[data-ds-dark-theme]` blocks (`design-platform.css`): they drive the app
 * background, panel layers, composer surface, label colors and the two mid
 * border levels. The accent bundle (`accentTokens`) covers a disjoint set —
 * coloring the buttons and links alone never changes how the app READS, which
 * is why early presets looked like "no effect" on the real UI.
 */
export const SURFACE_TOKEN_NAMES: readonly string[] = [
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3',
  '--dsw-alias-bg-module-platform',
  // The sidebar column paints with its own token (--dsw-specific-sidebar-fill,
  // body/body[data-ds-dark-theme] blocks) rather than bg-base; without it a
  // preset recolors the whole app except the sidebar, which stays near-white.
  // The wash/tint tokens derive from fill via color-mix in the host stylesheet,
  // so overriding fill alone recolors them too.
  '--dsw-specific-sidebar-fill',
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-caption',
  '--dsw-alias-label-primary-bluish',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-border-l3',
  // Surfaces the shell itself paints with and a preset must therefore cover:
  // code blocks and the turn trigger sit inside the conversation, and the
  // scrollbars are the most visible untouched surface when they are missed.
  '--dsw-alias-markdown-code-block',
  '--dsw-alias-turn-trigger-bg',
  '--dsw-alias-turn-trigger-bg-hover',
  '--dsw-alias-scrollbar-bg-l2',
  '--dsw-alias-scrollbar-hover-l2',
  // High-visibility surfaces the host paints with its own tokens; a preset
  // that skips them leaves chat bubbles, menus and the composer at dsh-default
  // while everything around them is already recolored.
  '--dsw-specific-bubble',
  '--dsw-specific-bubble-highlight',
  '--dsw-specific-menu',
  '--dsw-specific-input-major',
  '--dsw-specific-sidebar-nav-item-active',
  '--dsw-specific-sidebar-nav-item-active-accent',
  '--dsw-alias-bg-skeleton',
] as const

/**
 * Token names confirmed present in dsh, kept here as data so the guard test can
 * check every map this plugin builds against it.
 */
export const VERIFIED_TOKENS: readonly string[] = [
  // Accent / business
  '--dsw-alias-state-business-primary',
  '--dsw-alias-state-business-tertiary',
  '--dsw-alias-brand-primary',
  '--dsw-alias-brand-text',
  '--dsw-alias-link',
  '--dsw-alias-interactive-bg-hover-accent',
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-button-primary-hover',
  // Surfaces, labels and borders — the family presets derive per mode
  // (see surfaceTokens); verified in design-platform.css body blocks.
  ...SURFACE_TOKEN_NAMES,
  // Typography
  '--dsw-font-family',
  '--dsw-font-mono',
  '--dsw-font-xs-13',
  '--dsw-font-xs-strong-13',
  '--dsw-font-xxs-12',
  '--dsw-font-xxxs-11',
  '--dsw-font-s-14',
  '--dsw-font-l-20',
  '--dsh-content-font-size',
  '--dsh-content-font-delta',
] as const

/** Fast membership test used by the presets and the guard test. */
const VERIFIED = new Set<string>(VERIFIED_TOKENS)

/** True when `name` is a token this plugin has verified against dsh. */
export function isVerifiedToken(name: string): boolean {
  return VERIFIED.has(name)
}

/** Turn `#rrggbb` into an `rgba()` tint at the given alpha. */
export function tint(hex: string, alpha: number): string {
  const value = hex.trim().replace(/^#/, '')
  let r: number
  let g: number
  let b: number
  if (value.length === 3) {
    r = parseInt(value[0] + value[0], 16)
    g = parseInt(value[1] + value[1], 16)
    b = parseInt(value[2] + value[2], 16)
  } else if (value.length === 6) {
    r = parseInt(value.slice(0, 2), 16)
    g = parseInt(value.slice(2, 4), 16)
    b = parseInt(value.slice(4, 6), 16)
  } else {
    return hex
  }
  if ([r, g, b].some((n) => Number.isNaN(n))) return hex
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/**
 * The accent bundle: every token that should follow one accent color.
 *
 * Applying one color to all of these keeps the primary button, links, active
 * nav item, focus accents and hover tint in step. Deriving the hover tint from
 * the accent rather than using a fixed value is what makes a custom color look
 * deliberate instead of half-applied.
 */
export function accentTokens(hex: string): Record<string, string> {
  return {
    '--dsw-alias-state-business-primary': hex,
    '--dsw-alias-state-business-tertiary': tint(hex, 0.12),
    '--dsw-alias-brand-primary': hex,
    '--dsw-alias-brand-text': hex,
    '--dsw-alias-link': hex,
    '--dsw-alias-interactive-bg-hover-accent': tint(hex, 0.10),
    '--dsw-alias-button-primary-fill': hex,
    '--dsw-alias-button-primary-hover': hex,
  }
}

/**
 * Blend `hex` toward `target`; `amount` is the target's weight (0..1).
 * Unparseable input passes through unchanged — callers downstream of
 * `normalizeColor` never hit this, but `tint()` set the precedent.
 */
export function mix(hex: string, target: string, amount: number): string {
  const parse = (value: string): [number, number, number] | null => {
    const v = value.trim().replace(/^#/, '')
    if (v.length === 3) return [parseInt(v[0] + v[0], 16), parseInt(v[1] + v[1], 16), parseInt(v[2] + v[2], 16)]
    if (v.length === 6) return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]
    return null
  }
  const from = parse(hex)
  const to = parse(target)
  if (from === null || to === null) return hex
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  const ch = (i: number) => clamp(from[i] * (1 - amount) + to[i] * amount)
  const part = (n: number) => n.toString(16).padStart(2, '0')
  return `#${part(ch(0))}${part(ch(1))}${part(ch(2))}`
}

/**
 * Derive the surface/text/border family from one base color for one mode.
 *
 * `dark` flips the anchor: surfaces blend toward a near-black canvas and
 * labels toward a near-white text color, mirroring how dsh's own dark palette
 * is built. `amount` (0..0.2) is how strongly the base hue tints neutrals —
 * small values keep a theme close to the host look, larger ones read clearly
 * as a different theme.
 */
export function surfaceTokens(hex: string, dark: boolean, amount = 0.15): Record<string, string> {
  const t = Math.max(0, Math.min(0.2, amount))
  const bg = (weight: number) => mix(hex, dark ? '#0d1017' : '#ffffff', 1 - weight * t)
  const label = (weight: number) => mix(hex, dark ? '#e8eaf0' : '#1a1d26', 0.55 + 0.25 * weight)
  // The host's own light block paints layer-1/2/3 at the SAME shade as bg-base
  // (all three resolve to bluish-00), while its dark block steps them brighter
  // (875/850/800). Mirroring that split is what keeps panels reading as part
  // of one theme: the old single ladder darkened every panel in light mode
  // (0.55/0.8/1.0 off a 0.35 canvas) and lit them in dark mode at a rate the
  // host never uses, which is why panels drifted off the page around them.
  const surface = dark
    ? { base: 0.35, layer1: 0.55, layer2: 0.8, layer3: 1.0 }
    : { base: 0.35, layer1: 0.35, layer2: 0.35, layer3: 0.35 }
  return {
    '--dsw-alias-bg-base': bg(surface.base),
    // The sidebar column sits one shade off the canvas in BOTH host blocks
    // (bluish-50 light / bluish-900 dark) — deeper than the canvas, never
    // lighter, so its weight sits on the far side of base in each mode.
    '--dsw-specific-sidebar-fill': dark ? bg(0.2) : bg(0.42),
    '--dsw-alias-bg-layer-1': bg(surface.layer1),
    '--dsw-alias-bg-layer-2': bg(surface.layer2),
    '--dsw-alias-bg-layer-3': bg(surface.layer3),
    '--dsw-alias-bg-module-platform': dark ? bg(0.8) : bg(0.42),
    '--dsw-alias-interactive-bg-hover': tint(hex, dark ? 0.12 : 0.08),
    '--dsw-alias-label-primary': label(1),
    '--dsw-alias-label-secondary': label(0.5),
    '--dsw-alias-label-tertiary': label(0),
    // Caption is the dimmest step of the same ramp — one notch under tertiary.
    '--dsw-alias-label-caption': label(-0.4),
    // "Primary label, bluish" is dsh's label tinted toward the brand hue.
    '--dsw-alias-label-primary-bluish': mix(label(1), hex, 0.25),
    '--dsw-alias-border-l1': dark ? 'rgba(255, 255, 255, 0.08)' : tint(hex, 0.08),
    '--dsw-alias-border-l2': dark ? 'rgba(255, 255, 255, 0.12)' : tint(hex, 0.14),
    '--dsw-alias-border-l3': dark ? 'rgba(255, 255, 255, 0.16)' : tint(hex, 0.2),
    // A code block reads as a raised layer of the page it sits on — the host
    // paints it at the sidebar-fill shade in light mode and one step brighter
    // in dark, so it tracks that pair rather than the layer ladder.
    '--dsw-alias-markdown-code-block': dark ? bg(0.7) : bg(0.42),
    '--dsw-alias-turn-trigger-bg': dark ? 'rgba(255, 255, 255, 0.08)' : bg(0.42),
    '--dsw-alias-turn-trigger-bg-hover': tint(hex, dark ? 0.14 : 0.1),
    '--dsw-alias-scrollbar-bg-l2': tint(hex, dark ? 0.06 : 0.05),
    '--dsw-alias-scrollbar-hover-l2': tint(hex, dark ? 0.18 : 0.14),
    // Chat bubbles: the host's light block paints them as a ~3% brand tint
    // (deepseek-50, barely off white) and its dark block at the layer-2 shade
    // (bluish-850). The old single weight dyed light-mode bubbles 13% toward
    // the accent — visibly deeper than the page they float on.
    '--dsw-specific-bubble': dark ? bg(0.8) : bg(0.97),
    '--dsw-specific-bubble-highlight': dark ? bg(0.55) : bg(0.85),
    // Menu surfaces sit translucent over content (the host ships #f8f9fa94
    // light / #43454a73 dark), hence the alpha wrap.
    '--dsw-specific-menu': tint(dark ? bg(0.6) : bg(0.9), 0.94),
    // The composer input matches the canvas in light mode and layer-2 in dark.
    '--dsw-specific-input-major': dark ? bg(0.8) : bg(0.35),
    // Selected sidebar rows sit one step off the sidebar fill in each mode
    // (bluish-100 light / bluish-750 dark). Light: one step DEEPER than the
    // fill; dark: one step LIGHTER — the host's dark ramp climbs toward the
    // labels, so "one step off" flips sides with the mode. The accent side
    // (deepseek-100 light / bluish-800 dark) sits between fill and active.
    '--dsw-specific-sidebar-nav-item-active': dark ? bg(0.55) : bg(0.5),
    '--dsw-specific-sidebar-nav-item-active-accent': dark ? bg(0.35) : bg(0.6),
    // Skeleton shimmer: a faint tint of the accent, barely visible by design.
    '--dsw-alias-bg-skeleton': tint(hex, dark ? 0.08 : 0.04),
    // Semantic states (--dsw-alias-state-error-* and friends) are deliberately
    // NOT derived from the accent: an error must stay an error in every theme,
    // so those keep whatever the host palette defines.
  }
}

/**
 * The range `ctx.theme.setFontSize('text', px)` accepts, mirrored from
 * `FONT_SIZE_SPECS.text` in `@deepseek-ai/dsh-client-ui-theme`.
 *
 * Mirrored rather than imported because that package's runtime entry is the
 * whole theme service: importing two integers from it would pull the service
 * into this plugin's browser bundle. `tests/tokens.test.mjs` compares these
 * against the installed package, so drift is a test failure instead of a throw
 * at reset time.
 */
export const TEXT_FONT_SIZE_MIN = 10
export const TEXT_FONT_SIZE_MAX = 22

/**
 * Density → the content font size, in px.
 *
 * These are NOT token overrides. `--dsh-content-font-size` belongs to the
 * official Appearance row, which owns it through `ctx.theme.setFontSize()`; a
 * value written as an override layer would sit on top of that setting, so the
 * official stepper would keep displaying a number the UI no longer rendered.
 * Density therefore goes through the same entry point the official control uses,
 * and the two stay in agreement.
 *
 * The six steps deliberately cover the middle of the accepted range rather than
 * all of it: they are presets for a slider-less control, and the exact size is
 * still editable in the official Appearance row.
 */
export const DENSITY_FONT_SIZE = {
  tight: 12,
  compact: 13,
  comfortable: 14,
  relaxed: 15,
  spacious: 16,
  maximum: 17,
} satisfies Record<Density, number>

/** The density whose size is exactly `px`; `null` when it matches none. */
export function densityForFontSize(px: number): Density | null {
  for (const [name, size] of Object.entries(DENSITY_FONT_SIZE) as [Density, number][]) {
    if (size === px) return name
  }
  return null
}

/**
 * Font family → the two verified family tokens.
 *
 * As with density, `'system'` has no entry on purpose: dsh already ships
 * `--dsw-font-family` with a platform-appropriate stack, so "System" means
 * "leave the host's own choice alone" rather than "write a near-identical stack
 * over it". Only the two genuine alternatives write anything.
 */
export const FONT_TOKENS: Record<string, Record<string, string>> = {
  mono: {
    '--dsw-font-family': "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
    '--dsw-font-mono': "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
  },
  serif: {
    '--dsw-font-family': "Georgia, 'Times New Roman', serif",
    '--dsw-font-mono': "'Cascadia Code', Consolas, monospace",
  },
}

/**
 * CSS that suppresses motion, injected as a stylesheet rather than set as
 * tokens (dsh ships no motion tokens).
 *
 * Durations are `0.001ms` rather than `0s` on purpose: a zero duration can stop
 * `transitionend` / `animationend` from firing, and components that wait on
 * those events would hang. A near-zero duration keeps every event firing while
 * being visually instant — the same approach the `prefers-reduced-motion`
 * convention uses.
 */
export const MOTION_OFF_CSS = `
*, *::before, *::after {
  transition-duration: 0.001ms !important;
  transition-delay: 0ms !important;
  animation-duration: 0.001ms !important;
  animation-delay: 0ms !important;
  animation-iteration-count: 1 !important;
  scroll-behavior: auto !important;
}
`.trim()
