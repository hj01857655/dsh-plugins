/**
 * The font-family options the panel offers, as data.
 *
 * WHY A TABLE INSTEAD OF A HAND-WRITTEN MAP
 * ----------------------------------------
 * The previous shape was `Record<FontFamily, { family, mono }>`: adding one font
 * meant hand-writing a full cross-platform stack twice. A table entry is one
 * line — `id`, a locale key, and the stack — so a hundred fonts stay a hundred
 * lines instead of a hundred hand-maintained strings that can drift apart.
 *
 * The mono token is NOT per-font: it is the code font, and choosing a UI font
 * should not rewrite what code blocks render in. Every entry therefore writes
 * the same `DEFAULT_MONO_STACK`; only `--dsw-font-family` varies. The `mono`
 * preset is simply the entry whose stack IS the mono stack.
 *
 * Stacks stay cross-platform: each CJK face is tried macOS name → Windows name
 * → Linux Noto → generic keyword, so a Mac user gets Kaiti SC where a Windows
 * user gets KaiTi instead of everyone but Windows rendering a missing-glyph
 * box. Sans stacks keep the host's leading platform stack; serif stacks lead
 * with a Latin serif so English text in a mixed message does not inherit the
 * CJK face. No sans stack ends in a bare `monospace` tail — on Windows that
 * tail resolves CJK to SimSun.
 *
 * @module fonts
 */

/** The code-font stack every entry writes to `--dsw-font-mono`. */
export const DEFAULT_MONO_STACK =
  "ui-monospace, 'SF Mono', 'Cascadia Code', Consolas, 'JetBrains Mono', 'Microsoft YaHei'"

/** One font-family option: its id, its locale label key, its UI stack. */
export interface FontOption {
  /** The preference value; also the `<option value>`. */
  id: string
  /** Locale key carrying the label, e.g. `fontYahei`. */
  labelKey: string
  /** The stack written to `--dsw-font-family`, light and dark alike. */
  stack: string
}

/**
 * Every font the panel offers, in display order. `system` is absent on purpose:
 * dsh ships `--dsw-font-family` with a platform-appropriate stack, so "System"
 * means "leave the host's own choice alone" rather than "write a near-identical
 * stack over it".
 */
export const FONT_OPTIONS: readonly FontOption[] = [
  { id: 'yahei', labelKey: 'fontYahei', stack: "'PingFang SC', 'Microsoft YaHei', 'Segoe UI', 'Noto Sans SC', 'Helvetica Neue', Arial, sans-serif" },
  { id: 'sans', labelKey: 'fontSans', stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Helvetica Neue', Arial, sans-serif" },
  { id: 'hei', labelKey: 'fontHei', stack: "'PingFang SC', 'Microsoft YaHei', 'SimHei', 'Noto Sans SC', 'Helvetica Neue', Arial, sans-serif" },
  { id: 'song', labelKey: 'fontSong', stack: "'Songti SC', 'SimSun', 'Noto Serif SC', Georgia, serif" },
  { id: 'fangsong', labelKey: 'fontFangsong', stack: "'STFangsong', 'FangSong', 'FangSong_GB2312', 'Noto Serif SC', serif" },
  { id: 'kai', labelKey: 'fontKai', stack: "'Kaiti SC', 'KaiTi', 'STKaiti', 'KaiTi_GB2312', 'Noto Serif SC', serif" },
  { id: 'serif', labelKey: 'fontSerif', stack: "Georgia, 'Times New Roman', 'Songti SC', 'SimSun', 'Noto Serif SC', serif" },
  { id: 'mono', labelKey: 'fontMono', stack: DEFAULT_MONO_STACK },
  { id: 'rounded', labelKey: 'fontRounded', stack: "'Varela Round', 'Segoe UI', 'Comic Sans MS', 'PingFang SC', 'Microsoft YaHei', sans-serif" },
]

/** The ids of every option, for validation and guard tests. */
export const FONT_IDS: readonly string[] = FONT_OPTIONS.map((o) => o.id)

/** The option for one id; `undefined` when the id is not offered. */
export function fontOption(id: string): FontOption | undefined {
  return FONT_OPTIONS.find((o) => o.id === id)
}
