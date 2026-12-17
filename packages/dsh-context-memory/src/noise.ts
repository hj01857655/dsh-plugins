/**
 * Noise gate for durable memory.
 *
 * A memory is a claim a person (or the work) established, not a line of text
 * that happened to pass through the conversation. Empirical failure this gate
 * exists for: a session pasted a crash log and a fetched page title, and the
 * capture seam wrote seven rows of log fragments / diff lines / HTML titles
 * into the event log; those rows were then recalled into every later prompt as
 * "Relevant memories from previous sessions". Recall was working correctly —
 * the log was wrong.
 *
 * The rules are deliberately shape-based, not semantic: they run on every
 * pre-step and must stay cheap, deterministic, and explainable. They are
 * conservative — a sentence that merely looks like a transcript may be
 * rejected from *automatic* capture, but an explicit `memory_remember` tool
 * call with the same text is still rejected here too, because a person asking
 * to store a stack trace is asking for the same pollution.
 *
 * @module context-memory/noise
 */

/** Why a statement was refused, for the CLI / tool error message. */
export type NoiseReason =
  | 'transcript-line'
  | 'error-message'
  | 'page-title'
  | 'log-banner'
  | 'stack-trace'
  | 'code-fragment'
  | 'command-line'
  | 'key-value-dump'
  | 'log-prefix'
  | 'quoted-line'
  | 'bare-word'

/** A verdict from the gate. `null` means the text is a plausible memory. */
export interface NoiseVerdict {
  reason: NoiseReason
  detail: string
}

/**
 * Lines that are visibly copied from a tool result, transcript or diff.
 *
 * `+ ...` / `- ...` are diff or patch lines, `43: ...` is a numbered log
 * excerpt, `[12:34] user: ...` is a chat transcript, `at foo (bar:1:2)` is
 * a stack frame. None of these is a claim about the project.
 */
const TRANSCRIPT_LINE = /^(?:\+\s|-\s|\d{1,4}:\s|\[\d{1,2}:\d{2}(?::\d{2})?\]|>\s|at\s+\S+\s+\()/
/** A line that arrives wrapped in quotes — a copied string literal, not a claim. */
const QUOTED_LINE = /^["'“”`]/
/** `"446: ..."` / `446：...` — a numbered excerpt, with or without the surrounding quote. */
const NUMBERED_LINE = /^["'“”`]?\d{1,4}\s*[:：]\s/
/** `at path\file.js:9:27`, `file.js:12:3`, `(src/x.ts:1:2)` — a frame, not a fact. */
const STACK_FRAME = /\b[\w.$@<>-]*[\\/][\w.$@<>\\/-]+\.\w{1,5}:\d+(?::\d+)?|\(\s*[\w.$@<>\\/-]+:\d+(?::\d+)?\s*\)/
/** `[message]: ...`, `[warn] ...` — a log line's own prefix. */
const LOG_PREFIX = /^\[[^\]]{1,24}\](?:\s*[:：]\s*|\s+)\S/
/**
 * A shell invocation rather than a claim about the shell.
 *
 * Kept as a function because the distinguishing feature is token count: `npm run build
 * --silent` is a command, while `package.json script build runs tsc --noEmit` also ends in
 * a flag but carries a sentence's worth of words and is exactly the kind of claim this log
 * is for. Four tokens is the ceiling for an invocation.
 */
function isCommandLine(text: string): boolean {
  const tokens = text.split(/\s+/).filter((token) => token.length > 0)
  if (tokens.length < 2 || tokens.length > 4) return false
  if (!/^[A-Za-z][\w.-]*$/.test(tokens[0]!)) return false
  return tokens.slice(1).some((token) => /^--?[A-Za-z]/.test(token))
}

/** `version=0.4.0 clientBytes=69178`, `key: 'value',` — a dump of fields, not a sentence. */
const KEY_VALUE_DUMP = /^\s*[\w.-]+\s*=\s*\S+(?:\s+[\w.-]+\s*=\s*\S+)*\s*$|^\s*[\w.-]+\s*:\s*["'`][^"'`]*["'`]\s*[,;]?\s*$/
/** Markup, JS/TS or shell fragments that leaked in from a paste. */
const SOURCE_FRAGMENT = /=>|<\/?[A-Za-z][\w-]*(?:\s[^>]*)?>|\bstyle=\{|className=|->|\bconst\s|\blet\s|\bvar\s|\bfunction\s|\bimport\s|\bexport\s|\breturn\s|\{t\(|\bt\('[^']*'\)|\bconsole\.|[\w-]+\s*:\s*\{|\}\s*,\s*$/
/** Tool errors, CLI failures and HTTP-ish status lines. */
const ERROR_MESSAGE = /^(?:Error|ERROR|error|Exception|Traceback|Fatal|FATAL|TypeError|ReferenceError|SyntaxError|ENOENT|EACCES|EPERM|HTTP\s+\d{3})\b|^\w+Error:/
/** Fetch/render output: page titles and chrome text, not project facts. */
const PAGE_TITLE = /^(?:GitHub|GitLab|npm|MDN|Stack Overflow)\b.*[·|-].*\b(?:GitHub|GitLab|npm|MDN|Inc\.?|Documentation)\b|·\s*GitHub\s*$|^https?:\/\/\S+\s*[-–—]\s*|^(?:GitHub|GitLab|Stack Overflow|MDN|npm)\s*[-–—|·]/
/** Log banners and diagnostics copied from crash reports, and version copyrights. */
const LOG_BANNER = /(?:end of the stream or a document separator is expected|no web_search_tool_result blocks|operation history is best effort|recent operations are context only|without its completion marker|do not establish that no changes occurred|no error-level renderer console output|Copyright\s+\(c\)|\(c\)\s*\d{4})/i
/** Stack / code / config fragments. */
const CODE_FRAGMENT = /(?:=>|\(\s*\)\s*=>|^\s*\{|\bundefined\b.{0,20}\bnull\b|node_modules[\\/]|https?:\/\/\S{20,}|\bfunction\s*\(|\bclass\s+\w+\s*\{)/

/** Has any CJK character — the cheapest signal that this is prose and not output. */
const CJK = /[\u4e00-\u9fff]/

/**
 * Decide whether `text` is noise rather than a memory.
 *
 * Returns `null` when the text passes. Length is deliberately NOT a criterion:
 * a long but genuine claim is handled by the existing recall char budget, and
 * refusing it at write time would break the budget's own tests. The checks are
 * ordered cheapest-first, and the returned reason is suitable for a
 * user-facing error so a refused capture is never silent.
 */
export function noiseVerdict(raw: string): NoiseVerdict | null {
  const text = raw.trim()
  if (text.length === 0) return { reason: 'transcript-line', detail: 'empty statement' }
  if (QUOTED_LINE.test(text)) return { reason: 'quoted-line', detail: 'starts with a quote — a copied string, not a claim' }
  if (NUMBERED_LINE.test(text)) return { reason: 'transcript-line', detail: 'starts with a line number — a copied excerpt' }
  if (TRANSCRIPT_LINE.test(text)) return { reason: 'transcript-line', detail: 'looks like a copied log/diff/transcript line' }
  if (LOG_PREFIX.test(text)) return { reason: 'log-prefix', detail: 'starts with a bracketed log prefix' }
  if (STACK_FRAME.test(text)) return { reason: 'stack-trace', detail: 'looks like a stack frame' }
  if (isCommandLine(text)) return { reason: 'command-line', detail: 'looks like a shell invocation, not a claim' }
  if (KEY_VALUE_DUMP.test(text)) return { reason: 'key-value-dump', detail: 'looks like a dump of fields rather than a sentence' }
  if (ERROR_MESSAGE.test(text)) return { reason: 'error-message', detail: 'looks like a tool error message' }
  if (PAGE_TITLE.test(text)) return { reason: 'page-title', detail: 'looks like a fetched page title' }
  if (LOG_BANNER.test(text)) return { reason: 'log-banner', detail: 'looks like crash-log boilerplate' }
  if (SOURCE_FRAGMENT.test(text) && !CJK.test(text)) return { reason: 'code-fragment', detail: 'looks like a code or markup fragment' }
  if (CODE_FRAGMENT.test(text)) return { reason: 'code-fragment', detail: 'looks like a code or config fragment' }
  // A single English word ("test", "deprecated") names something without claiming
  // anything; only the Chinese forms can carry a claim in that length.
  if (!CJK.test(text) && text.split(/\s+/).filter((word) => word.length > 0).length < 2) {
    return { reason: 'bare-word', detail: 'a single word names nothing a later reader can act on' }
  }
  return null
}

/** Convenience predicate for call sites that only need a boolean. */
export function isNoise(text: string): boolean {
  return noiseVerdict(text) !== null
}

/**
 * Strip the packaging a copied statement arrives in, so the stored text is the claim.
 *
 * A statement often reaches the log wrapped in the punctuation of where it was quoted
 * from: `"446: <span>…",`, `'the build uses pnpm',`, `the build uses pnpm,`. None of that
 * belongs to the claim. This is deliberately conservative — quotes, a leading line
 * number and a trailing comma/semicolon — because the stored text is what recall later
 * shows the model, and rewriting it beyond that would mean the memory says something the
 * user did not.
 *
 * Order matters: the quotes are removed before the line number, since `"446: …"` carries
 * both and the number is inside the quote.
 */
export function canonicalStatement(raw: string): string {
  let text = raw.trim().replace(/\s+/g, ' ')
  // Trailing separators come off first: a quoted literal is usually `"…",` and the quote
  // check below can only see the closing quote once the comma after it is gone.
  text = text.replace(/[,;，；]+\s*$/, '').trim()
  const pairs: [string, string][] = [['"', '"'], ["'", "'"], ['“', '”'], ['`', '`']]
  for (const [open, close] of pairs) {
    if (text.length > 2 && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(1, -1).trim()
    }
  }
  text = text.replace(/^\d{1,4}\s*[:：]\s*/, '')
  // A statement typed as "记住：…" carries the verb that asked for the memory, not the
  // memory. Keeping it would make the panel read as a list of requests.
  text = text.replace(/^(?:请)?(?:记住|记一下|记着|别忘了|注意)\s*[:：,，]?\s*/, '')
  text = text.replace(/^remember(?:\s+that)?\s*[,:：]?\s+/i, '')
  text = text.replace(/[,;，；]+\s*$/, '')
  return text.trim()
}

/** Error message for a refused `remember`, kept in one place. */
export function noiseError(verdict: NoiseVerdict): string {
  return `Refusing to store a non-memory statement (${verdict.reason}: ${verdict.detail}). Memories are durable claims, not copied output.`
}
