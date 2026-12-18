/**
 * Shared UI component kit for dsh plugin panels.
 *
 * Self-contained: imports nothing but React. All styling is inline + CSS custom
 * properties so the components follow the host theme. A single <style> tag injects
 * keyframes the first time any component mounts.
 *
 * @module client/ui
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react'

// ─── Theme tokens ──────────────────────────────────────────────
/**
 * Host theme tokens.
 *
 * Every name here is a real dsh token, read out of the shipped stylesheets
 * (`@deepseek-ai/dsh-client-ui-theme`), which define them on `body`. An earlier
 * version used invented names — `--accent`, `--border`, `--bg-primary`,
 * `--text-primary` and friends — that dsh does not define at all. The
 * hardcoded fallbacks then applied in every theme, so each panel rendered its
 * own fixed palette instead of following the host, and the modal and input
 * surfaces stayed white in dark mode.
 *
 * No fallbacks on purpose: if a name were ever missing, the declaration becomes
 * invalid at computed-value time and the property inherits, which degrades
 * gracefully, whereas a hardcoded fallback bakes in a color that is wrong in one
 * of the two themes. `tests/ui-tokens.test.mjs` enforces the name list.
 */
const T = {
  accent: 'var(--dsw-alias-brand-primary)',
  accentHover: 'var(--dsw-alias-button-primary-hover)',
  inverted: 'var(--dsw-alias-label-primary-inverted)',
  error: 'var(--dsw-alias-state-error-primary)',
  success: 'var(--dsw-alias-state-success-primary)',
  warning: 'var(--dsw-alias-state-warn-primary)',
  bg: 'var(--dsw-alias-bg-layer-2)',
  bgHover: 'var(--dsw-alias-interactive-bg-hover)',
  border: 'var(--dsw-alias-border-l2)',
  text: 'var(--dsw-alias-label-primary)',
  muted: 'var(--dsw-alias-label-tertiary)',
  surface: 'var(--dsw-alias-bg-layer-1)',
  mask: 'var(--dsw-alias-bg-mask-1)',
}

// ─── Style injection (once) ────────────────────────────────────
let injected = false
function ensureStyles(): void {
  if (injected || typeof document === 'undefined') return
  injected = true
  const el = document.createElement('style')
  el.textContent = `
@keyframes cm-fade-in{from{opacity:0}to{opacity:1}}
@keyframes cm-slide-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
@keyframes cm-spin{to{transform:rotate(360deg)}}
/* Copied from the host's Modal.module.css (renamed cm-*): mask, card, header, body, footer. */
.cm-modal-root{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px}
.cm-modal-mask{position:absolute;inset:0;backdrop-filter:var(--dsw-mask-blur)}
/* Host values (ui-theme base.css): transition 0.2s, ease cubic-bezier(0.4,0,0.2,1). */
.cm-modal-mask::after{content:'';position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);animation:cm-fade-in 0.2s cubic-bezier(0.4,0,0.2,1)}
.cm-modal-dialog{box-sizing:border-box;position:relative;z-index:1;display:flex;flex-direction:column;gap:20px;width:min(380px,100%);padding:0 0 24px;overflow:hidden;border:0;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);animation:cm-fade-in 0.2s cubic-bezier(0.4,0,0.2,1)}
.cm-modal-dialog:focus{outline:none}
.cm-modal-content{display:flex;flex-direction:column;width:100%}
.cm-modal-header{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:22px 24px 12px}
.cm-modal-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.cm-modal-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary)}
@media (hover:hover){.cm-modal-close:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.cm-modal-body{display:flex;flex-direction:column;min-width:0;margin-top:20px;padding:0 24px;max-height:min(70vh,600px);overflow-y:auto}
.cm-modal-header+.cm-modal-body{margin-top:8px}
.cm-modal-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:0 24px}
.cm-toast{animation:cm-slide-up .2s ease}
.cm-spin{animation:cm-spin .6s linear infinite}
/* Copied from the host's Button.module.css (renamed cm-*). */
.cm-button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:none;border-radius:var(--dsw-radius-md);cursor:pointer;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent;padding:0 14px;font-family:inherit}
.cm-button:disabled{cursor:not-allowed;opacity:0.4}
.cm-md{height:36px}
.cm-sm{height:28px;font-size:12px;line-height:18px;padding:0 10px;border-radius:var(--dsw-radius-sm)}
.cm-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
@media (hover:hover){.cm-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}}
.cm-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.cm-ghost:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.cm-outline{border:0.5px solid transparent;box-shadow:inset 0 0 0 var(--dsh-hairline-width) var(--dsw-alias-border-l3)}
@media (hover:hover){.cm-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.cm-danger{color:var(--dsw-alias-state-error-primary)}
/* Copied from the host's Input.module.css language; the textarea keeps the
 * same edge and focus treatment since the host ships no textarea atom. */
.cm-input-wrap{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 8px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);width:100%;box-sizing:border-box}
.cm-input-wrap:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.cm-input-wrap input{flex:1;min-width:0;border:none;outline:none;background:transparent;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
.cm-input-wrap input::placeholder{color:var(--dsw-alias-label-tertiary)}
.cm-textarea{display:block;width:100%;box-sizing:border-box;padding:8px 12px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-family:inherit;outline:none;resize:vertical}
.cm-textarea:focus{border-color:var(--dsw-alias-state-business-primary)}
.cm-textarea::placeholder{color:var(--dsw-alias-label-tertiary)}
@media (pointer:coarse){.cm-input-wrap input,.cm-textarea{font-size:16px}}
@media (max-width:760px){.cm-rail{width:180px}.cm-rail .cm-rail-text{font-size:11px}}
  `
  document.head.appendChild(el)
}

// ─── Modal ─────────────────────────────────────────────────────
// ─── Copied host modal machinery ──────────────────────────────
// dsh-doc practices.md: copy ui-primitives' markup/CSS/behavior under the
// plugin's own prefix instead of runtime-importing it. Modal.tsx +
// useModalLayer.ts + keyboard-composition.ts + focus.ts, renamed cm-*.

/** IME lifetime guard for the modal's keyboard ownership. */
function observeComposition(document: Document): {
  guards(event: KeyboardEvent): boolean
  dispose(): void
} {
  let composing = false
  let ended = false
  const start = (): void => { composing = true }
  const end = (): void => { composing = false; ended = true }
  const release = (): void => { ended = false }
  const blur = (): void => { composing = false; ended = false }
  document.addEventListener('compositionstart', start, true)
  document.addEventListener('compositionend', end, true)
  document.addEventListener('keyup', release, true)
  document.defaultView?.addEventListener('blur', blur)
  return {
    guards: (event) => {
      const guarded = composing || ended || event.isComposing || event.keyCode === 229
      ended = false
      return guarded
    },
    dispose: () => {
      document.removeEventListener('compositionstart', start, true)
      document.removeEventListener('compositionend', end, true)
      document.removeEventListener('keyup', release, true)
      document.defaultView?.removeEventListener('blur', blur)
    },
  }
}

/** Focus without a ring until keyboard navigation or blur; the theme suppresses
 * outlines while data-dsh-automatic-focus is present. */
function focusWithoutRing(element: HTMLElement, options?: { preventScroll?: boolean }): void {
  element.setAttribute('data-dsh-automatic-focus', '')
  element.focus(options)
  if (!element.matches(':focus')) element.removeAttribute('data-dsh-automatic-focus')
}

const cmFocusable = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'

/** Modal keyboard ownership and focus lifetime: only the top modal gets
 * Escape and Tab; Tab cycles inside the dialog; opening focus and return
 * focus omit outlines. */
function useCmModalLayer(
  dialog: { current: HTMLDivElement | null },
  open: boolean,
  onClose: () => void,
): void {
  const closeRef = { current: onClose }
  closeRef.current = onClose
  useLayoutEffect(() => {
    const element = dialog.current
    if (!open || element === null) return
    const doc = element.ownerDocument
    const composition = observeComposition(doc)
    const previous = doc.activeElement
    const initial = element.querySelector<HTMLElement>(cmFocusable) ?? element
    if (!element.contains(doc.activeElement)) focusWithoutRing(initial)
    const keydown = (event: KeyboardEvent): void => {
      const composing = composition.guards(event)
      if (event.defaultPrevented || composing || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.key === 'Escape' && !event.shiftKey) {
        event.preventDefault()
        if (!event.repeat) closeRef.current()
      }
      if (event.key !== 'Tab') return
      const items = [...element.querySelectorAll<HTMLElement>(cmFocusable)]
      const first = items[0] ?? element
      const last = items[items.length - 1] ?? element
      const atEdge = event.shiftKey ? doc.activeElement === first : doc.activeElement === last
      if (doc.activeElement === element || !element.contains(doc.activeElement) || atEdge) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      }
    }
    doc.addEventListener('keydown', keydown)
    return () => {
      composition.dispose()
      doc.removeEventListener('keydown', keydown)
      const target = previous instanceof HTMLElement && previous.isConnected ? previous : undefined
      if (target !== undefined) focusWithoutRing(target)
    }
  }, [dialog, open])
}

// ─── Modal ────────────────────────────────────────────────────
// Copy of the host's Modal: mask + centered card, Escape/mask-click close,
// role="dialog" aria-modal, focus trap. `width` overrides the host's fixed
// 380px because this plugin's forms are wider; everything else is the copy.

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = 520,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
}): ReactNode {
  const dialog = useRef<HTMLDivElement>(null)
  useCmModalLayer(dialog, true, onClose)
  useEffect(() => { ensureStyles() }, [])
  return (
    <div className="cm-modal-root">
      <div className="cm-modal-mask" aria-hidden="true" onClick={onClose} />
      <div
        ref={dialog}
        className="cm-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width: `min(92vw, ${width}px)` }}
      >
        <div className="cm-modal-content">
          <div className="cm-modal-header">
            <h2 className="cm-modal-title">{title}</h2>
            <button type="button" className="cm-modal-close" aria-label={tClose()} onClick={onClose}>
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M1 1l12 12M13 1L1 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="cm-modal-body">{children}</div>
        </div>
        {footer !== undefined && <div className="cm-modal-footer">{footer}</div>}
      </div>
    </div>
  )
}

/** Localized close label; the host owns this copy, the plugin localizes it. */
function tClose(): string {
  return typeof document !== 'undefined' && document.documentElement.lang.startsWith('zh') ? '关闭' : 'Close'
}

// ─── ConfirmDialog ─────────────────────────────────────────────
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  onClose,
  danger,
}: {
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  onClose: () => void
  danger?: boolean
}): ReactNode {
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={420}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger === true ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm()
              onClose()
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{message}</p>
    </Modal>
  )
}

// ─── Button ────────────────────────────────────────────────────
// ─── Button ────────────────────────────────────────────────────
// Copy of the host's Button (Button.module.css renamed cm-*): the four
// --dsw-alias-button-* fill families, md 36px / sm 28px, hover and press
// states. The plugin's own variant names map onto the host families.

export function Button({
  variant = 'secondary',
  size = 'md',
  children,
  className,
  ...rest
}: {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  size?: 'sm' | 'md'
  children?: ReactNode
  className?: string
} & ButtonHTMLAttributes<HTMLButtonElement>): ReactNode {
  const hostVariant = variant === 'primary' ? 'primary' : variant === 'ghost' ? 'ghost' : 'outline'
  const danger = variant === 'danger'
  return (
    <button
      type="button"
      className={`cm-button cm-${hostVariant} cm-${size} ${danger ? 'cm-danger' : ''} ${className ?? ''}`.trim()}
      {...rest}
    >
      {children}
    </button>
  )
}

// ─── Card ──────────────────────────────────────────────────────
export function Card({
  title,
  icon,
  children,
  actions,
  style,
  padding = 14,
}: {
  title?: string
  icon?: string
  children: ReactNode
  actions?: ReactNode
  style?: CSSProperties
  padding?: number
}): ReactNode {
  return (
    <div
      style={{
        borderRadius: 10,
        border: `1px solid ${T.border}`,
        background: T.bg,
        overflow: 'hidden',
        ...style,
      }}
    >
      {(title !== undefined || actions !== undefined) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderBottom: title !== undefined ? `1px solid ${T.border}` : 'none',
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
            {icon !== undefined && <span>{icon}</span>}
            {title}
          </span>
          {actions}
        </div>
      )}
      <div style={{ padding }}>{children}</div>
    </div>
  )
}

// ─── StatCard ──────────────────────────────────────────────────
export function StatCard({
  value,
  label,
  color,
  unit,
}: {
  value: string | number
  label: string
  color?: string
  unit?: string
}): ReactNode {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 90,
        textAlign: 'center',
        padding: '14px 10px',
        borderRadius: 10,
        border: `1px solid ${T.border}`,
        background: T.bg,
      }}
    >
      <div style={{ fontSize: 24, fontWeight: 700, color: color ?? T.text, lineHeight: 1.2 }}>
        {value}
        {unit !== undefined && (
          <span style={{ fontSize: 13, fontWeight: 500, opacity: 0.7, marginLeft: 2 }}>{unit}</span>
        )}
      </div>
      <div style={{ fontSize: 11, color: T.muted, marginTop: 4 }}>{label}</div>
    </div>
  )
}

// ─── Badge ─────────────────────────────────────────────────────
export function Badge({
  children,
  color = 'default',
}: {
  children: ReactNode
  color?: 'default' | 'success' | 'error' | 'warning' | 'info'
}): ReactNode {
  const colors: Record<string, { bg: string; fg: string }> = {
    default: { bg: T.bgHover, fg: T.muted },
    success: { bg: 'var(--dsw-alias-state-success-tertiary)', fg: T.success },
    error: { bg: 'var(--dsw-alias-state-error-secondary)', fg: T.error },
    warning: { bg: 'var(--dsw-alias-state-warn-tertiary)', fg: T.warning },
    info: { bg: 'var(--dsw-alias-state-business-tertiary)', fg: T.accent },
  }
  const c = colors[color]
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 9px',
        borderRadius: 10,
        fontSize: 11,
        fontWeight: 600,
        background: c.bg,
        color: c.fg,
      }}
    >
      {children}
    </span>
  )
}

// ─── Input ─────────────────────────────────────────────────────
// Copy of the host's Input (Input.module.css renamed cm-*): 32px wrap with
// border-l4 edge and focus-within business-primary. `style` callers
// (validation border) are forwarded onto the native input.

export function Input({
  style,
  className,
  ...rest
}: { style?: CSSProperties; className?: string } & InputHTMLAttributes<HTMLInputElement>): ReactNode {
  return (
    <span className={`cm-input-wrap ${className ?? ''}`.trim()}>
      <input
        {...rest}
        style={{
          flex: 1,
          minWidth: 0,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          fontSize: 14,
          lineHeight: '22px',
          color: 'var(--dsw-alias-label-primary)',
          ...style,
        }}
      />
    </span>
  )
}

// ─── Select ────────────────────────────────────────────────────
export function Select({
  style,
  children,
  ...rest
}: {
  style?: CSSProperties
  children: ReactNode
} & SelectHTMLAttributes<HTMLSelectElement>): ReactNode {
  return (
    <select
      {...rest}
      style={{
        fontSize: 13,
        padding: '8px 12px',
        borderRadius: 7,
        border: `1px solid ${T.border}`,
        background: T.surface,
        color: T.text,
        cursor: 'pointer',
        fontFamily: 'inherit',
        outline: 'none',
        ...style,
      }}
    >
      {children}
    </select>
  )
}

// ─── Textarea ──────────────────────────────────────────────────
// The host ships no textarea; kept self-written but speaking Input's language
// (same border-l4 edge, focus ring, 14px type, layer-1 surface).

export function Textarea({
  style,
  ...rest
}: { style?: CSSProperties } & React.TextareaHTMLAttributes<HTMLTextAreaElement>): ReactNode {
  return (
    <textarea
      {...rest}
      className="cm-textarea"
      style={{
        display: 'block',
        width: '100%',
        boxSizing: 'border-box',
        resize: 'vertical',
        fontFamily: 'inherit',
        ...style,
      }}
    />
  )
}

// ─── Toast ─────────────────────────────────────────────────────
interface ToastItem {
  id: number
  type: 'success' | 'error' | 'info'
  message: string
}

const ToastContext = createContext<(type: ToastItem['type'], message: string) => void>(
  () => {},
)

export function ToastProvider({ children }: { children: ReactNode }): ReactNode {
  useEffect(() => { ensureStyles() }, [])
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const show = useCallback((type: ToastItem['type'], message: string) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, type, message }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500)
  }, [])
  return (
    <ToastContext.Provider value={show}>
      {children}
      {toasts.length > 0 && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            zIndex: 2000,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className="cm-toast"
              style={{
                padding: '12px 18px',
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 500,
                boxShadow: 'var(--dsw-elevation-panel)',
                color: T.inverted,
                background:
                  t.type === 'success'
                    ? T.success
                    : t.type === 'error'
                      ? T.error
                      : T.accent,
                maxWidth: 360,
              }}
            >
              {t.message}
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  )
}

export function useToast(): (type: ToastItem['type'], message: string) => void {
  return useContext(ToastContext)
}

// ─── Spinner ───────────────────────────────────────────────────
export function Spinner({ size = 16 }: { size?: number }): ReactNode {
  ensureStyles()
  return (
    <span
      className="cm-spin"
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        border: `2px solid ${T.border}`,
        borderTopColor: T.accent,
        borderRadius: '50%',
      }}
    />
  )
}

// ─── EmptyState ────────────────────────────────────────────────
export function EmptyState({
  icon,
  message,
}: {
  icon?: string
  message: string
}): ReactNode {
  return (
    <div
      style={{
        textAlign: 'center',
        padding: '36px 16px',
        color: T.muted,
      }}
    >
      {icon !== undefined && (
        <div style={{ fontSize: 36, marginBottom: 10, opacity: 0.4 }}>{icon}</div>
      )}
      <div style={{ fontSize: 13 }}>{message}</div>
    </div>
  )
}

// ─── SectionTitle ──────────────────────────────────────────────
export function SectionTitle({
  icon,
  children,
  actions,
}: {
  icon?: string
  children: ReactNode
  actions?: ReactNode
}): ReactNode {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: 6,
        marginBottom: 8,
      }}
    >
      <span
        style={{
          fontSize: 14,
          fontWeight: 600,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {icon !== undefined && <span>{icon}</span>}
        {children}
      </span>
      {actions}
    </div>
  )
}

// ─── Table helpers ─────────────────────────────────────────────
export const tableStyles = {
  table: {
    borderCollapse: 'collapse' as const,
    width: '100%' as const,
  },
  th: {
    textAlign: 'left' as const,
    padding: '8px 12px 8px 0',
    fontWeight: 600 as const,
    fontSize: 12 as const,
    color: T.muted,
    borderBottom: `1px solid ${T.border}`,
  },
  td: {
    padding: '8px 12px 8px 0',
    fontSize: 13 as const,
    borderBottom: `1px solid ${T.border}`,
  },
  clickRow: { cursor: 'pointer' as const },
}

// ─── CodeBlock ─────────────────────────────────────────────────
export function CodeBlock({
  children,
  maxHeight = 200,
  style,
}: {
  children: string
  maxHeight?: number
  style?: CSSProperties
}): ReactNode {
  return (
    <pre
      style={{
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontSize: 12,
        maxHeight,
        overflow: 'auto',
        padding: 10,
        borderRadius: 7,
        background: T.bg,
        border: `1px solid ${T.border}`,
        margin: 0,
        ...style,
      }}
    >
      {children}
    </pre>
  )
}

// ─── ProgressBar ───────────────────────────────────────────────
export function ProgressBar({
  pct,
  color,
  height = 18,
}: {
  pct: number
  color?: string
  height?: number
}): ReactNode {
  return (
    <div
      style={{
        width: '100%',
        height,
        background: T.bgHover,
        borderRadius: 5,
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      <div
        style={{
          width: `${Math.min(pct, 100)}%`,
          height: '100%',
          background: color ?? T.accent,
          borderRadius: 5,
          transition: 'width 0.3s ease',
        }}
      />
    </div>
  )
}

// ─── Field label ───────────────────────────────────────────────
export function Field({
  label,
  children,
  hint,
}: {
  label: string
  children: ReactNode
  hint?: string
}): ReactNode {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <label style={{ fontSize: 12, fontWeight: 600, color: T.text }}>{label}</label>
      {children}
      {hint !== undefined && (
        <span style={{ fontSize: 11, color: T.muted }}>{hint}</span>
      )}
    </div>
  )
}

// ─── usePanel hook (shared fetch logic) ────────────────────────
export function usePanel<P>(path: string): {
  payload: P | null
  error: string | null
  reload: () => void
} {
  const [payload, setPayload] = useState<P | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((v) => v + 1), [])

  useEffect(() => {
    const c = new AbortController()
    setError(null)
    fetch(path, { signal: c.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status))
        return r.json() as Promise<P>
      })
      .then((p) => {
        if (!c.signal.aborted) setPayload(p)
      })
      .catch((e: unknown) => {
        if (!c.signal.aborted) setPayload(null), setError(e instanceof Error ? e.message : String(e))
      })
    return () => c.abort()
  }, [tick, path])

  return useMemo(() => ({ payload, error, reload }), [payload, error, reload])
}
