/**
 * Pure rendering half of the contextMemory page.
 *
 * Layout: a memory console. A left rail filters by population (all / pending
 * expiry) and carries the type counts; the main area holds search, the storage
 * location and the memory feed. Consolidation runs automatically in the
 * background; there is no manual trigger in the panel.
 *
 * @module client/view
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { CSSProperties, ReactNode } from 'react'

import type {
  Memory,
  MemoryType,
  PanelPayload,
  PendingExpiryEntry,
  RecallHit,
} from '../types.js'
import {
  Badge, Button, Card, CodeBlock, ConfirmDialog, EmptyState, Field, Input,
  Modal, Spinner, Textarea, ToastProvider, usePanel, useToast,
} from './ui.js'
import { zh } from './locales.js'

export type Translate = TranslateNS<'contextMemory'>
export interface PanelProps { t: Translate }

const PANEL_PATH = '/api/context-memory.panel'
const RECALL_PATH = '/api/context-memory.recall'
const REMEMBER_PATH = '/api/context-memory.remember'
const FORGET_PATH = '/api/context-memory.forget'
const EXPIRY_PATH = '/api/context-memory.expiry'
const CONFIG_PATH = '/api/context-memory.config'

/** One row of the settings panel. */
interface SwitchRow {
  key: string
  label: string
  value: boolean
  source: 'default' | 'config'
  /** Locale key of the row's explanation, or undefined when it has none. */
  hintKey?: keyof typeof zh
}

const BORDER = 'var(--dsw-alias-border-l2)'
const SURFACE = 'var(--dsw-alias-bg-layer-2)'
const MUTED = 'var(--dsw-alias-label-tertiary)'
const TEXT = 'var(--dsw-alias-label-primary)'
const TONE = {
  warning: 'var(--dsw-alias-state-warn-primary)',
  error: 'var(--dsw-alias-state-error-primary)',
} as const

/** Type → rail accent color and label key. */
const TYPE_META: Record<MemoryType, { label: 'typeUser' | 'typeFeedback' | 'typeProject' | 'typeReference'; accent: string; icon: string }> = {
  user: { label: 'typeUser', accent: 'var(--dsw-alias-state-business-primary)', icon: '👤' },
  feedback: { label: 'typeFeedback', accent: 'var(--dsw-alias-state-warn-primary)', icon: '🔁' },
  project: { label: 'typeProject', accent: 'var(--dsw-alias-state-success-primary)', icon: '📁' },
  reference: { label: 'typeReference', accent: 'var(--dsw-alias-label-tertiary)', icon: '🔗' },
}

/** The rail's populations and types: everything, the pending-expiry queue, or
 * one memory type (clicking a type in the distribution filters the feed). */
type Filter = 'all' | 'expiry' | MemoryType

function dayOf(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function timeOf(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${dayOf(ms)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function postJson(path: string, body?: unknown): Promise<{ ok: true; value: unknown } | { ok: false; message: string }> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? '{}' : JSON.stringify(body),
    })
    const text = await response.text().catch(() => '')
    if (!response.ok) return { ok: false, message: text.length > 0 ? text : `HTTP ${response.status}` }
    try {
      const value = JSON.parse(text) as unknown
      return { ok: true, value }
    } catch {
      return { ok: true, value: null }
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

// ─── Layout primitives ────────────────────────────────────────

const consoleStyle: CSSProperties = { display: 'flex', flex: 1, minHeight: 0, background: 'var(--dsw-alias-bg-layer-1)' }

const railStyle: CSSProperties = {
  width: 224, flexShrink: 0, display: 'flex', flexDirection: 'column',
  borderRight: `1px solid ${BORDER}`, background: 'var(--dsw-alias-bg-layer-1)',
  padding: '16px 12px', gap: 3,
}

const mainStyle: CSSProperties = { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, background: 'var(--dsw-alias-bg-layer-2)' }

const topbarStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, padding: '14px 24px',
  borderBottom: `1px solid ${BORDER}`, background: 'var(--dsw-alias-bg-layer-1)',
}

const feedStyle: CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '20px 24px 40px' }
const feedInnerStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 780, margin: '0 auto' }

const groupTitleStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: TEXT,
  letterSpacing: 0.2,
}

const memoryCardStyle: CSSProperties = {
  borderRadius: 12, border: `1px solid ${BORDER}`, background: SURFACE,
  borderLeftWidth: 3, overflow: 'hidden',
}

// ─── Left rail ───────────────────────────────────────────────

function Rail({ payload, filter, onFilter, store, onStoreChange, t }: {
  payload: PanelPayload
  filter: Filter
  onFilter: (filter: Filter) => void
  /** The pinned store slug, or '' for automatic session-cwd resolution. */
  store: string
  onStoreChange: (slug: string) => void
  t: Translate
}): ReactNode {
  const counts: Record<Filter, number> = {
    all: payload.totals.active,
    expiry: payload.totals.pendingExpiry,
    user: 0, feedback: 0, project: 0, reference: 0,
  }
  const byTypeCount = (type: MemoryType): number =>
    payload.active.filter((memory) => memory.type === type).length
  counts.user = byTypeCount('user')
  counts.feedback = byTypeCount('feedback')
  counts.project = byTypeCount('project')
  counts.reference = byTypeCount('reference')
  const items: { key: Filter; label: string; icon: string; show: boolean }[] = [
    { key: 'all', label: t('filterAll'), icon: '🗂', show: true },
    { key: 'expiry', label: t('pendingExpiry'), icon: '⏳', show: payload.totals.pendingExpiry > 0 },
  ]
  const total = payload.active.length
  const byType = (type: MemoryType): number =>
    payload.active.filter((memory) => memory.type === type).length
  const types: MemoryType[] = ['user', 'feedback', 'project', 'reference']
  return (
    <aside className="cm-rail" style={railStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '2px 8px 16px' }}>
        <span style={{ fontSize: 18 }}>🧠</span>
        <strong style={{ fontSize: 14, letterSpacing: 0.2 }}>{t('title')}</strong>
      </div>

      {items.filter((item) => item.show).map((item) => {
        const on = filter === item.key
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={on}
            onClick={() => onFilter(item.key)}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, width: '100%',
              padding: '9px 10px', borderRadius: 9, cursor: 'pointer', fontFamily: 'inherit',
              border: 'none', background: on ? 'var(--dsw-alias-interactive-bg-hover-accent)' : 'transparent',
              color: on ? TEXT : MUTED, fontSize: 13, fontWeight: on ? 600 : 400, textAlign: 'left',
              transition: 'background 0.12s ease',
            }}
          >
            <span style={{ width: 18, textAlign: 'center' }}>{item.icon}</span>
            <span style={{ flex: 1 }}>{item.label}</span>
            <span style={{
              fontSize: 11, minWidth: 20, textAlign: 'center', padding: '1px 6px', borderRadius: 8,
              background: on ? 'var(--dsw-alias-bg-layer-2)' : 'transparent', color: on ? TEXT : MUTED,
            }}>{counts[item.key]}</span>
          </button>
        )
      })}

      <div style={{ marginTop: 16, padding: '14px 8px 4px', borderTop: `1px solid ${BORDER}` }}>
        <div style={{ fontSize: 10.5, fontWeight: 600, color: MUTED, letterSpacing: 0.6, textTransform: 'uppercase', marginBottom: 10 }}>
          {t('typeDistribution')}
        </div>
        {total > 0 && (
          <div style={{ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', marginBottom: 12, background: 'var(--dsw-alias-bg-layer-2)' }}>
            {types.map((type) => {
              const count = byType(type)
              if (count === 0) return null
              return <div key={type} style={{ width: `${(count / total) * 100}%`, background: TYPE_META[type].accent }} />
            })}
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {types.map((type) => {
            const on = filter === type
            return (
              <button
                key={type}
                type="button"
                aria-pressed={on}
                onClick={() => onFilter(type)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '5px 6px',
                  borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit', border: 'none',
                  background: on ? 'var(--dsw-alias-interactive-bg-hover-accent)' : 'transparent',
                  color: on ? TEXT : MUTED, fontSize: 11.5, textAlign: 'left',
                  transition: 'background 0.12s ease',
                }}
              >
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: TYPE_META[type].accent, flexShrink: 0 }} />
                <span style={{ flex: 1 }}>{t(TYPE_META[type].label)}</span>
                <span style={{ color: byType(type) > 0 ? TEXT : MUTED, fontWeight: byType(type) > 0 ? 600 : 400 }}>{byType(type)}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: `1px solid ${BORDER}`, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {(payload.lastExtractionAt !== null || payload.lastConsolidationAt !== null) && (
          <div style={{ fontSize: 10.5, color: MUTED, lineHeight: 1.6 }}>
            {payload.lastExtractionAt !== null && <div>{t('lastExtraction')}: {timeOf(payload.lastExtractionAt)}</div>}
            {payload.lastConsolidationAt !== null && <div>{t('lastConsolidation')}: {timeOf(payload.lastConsolidationAt)}</div>}
          </div>
        )}
        {/* Store switcher: on a desktop host the session-cwd resolution misses,
            so without this the panel pins on whichever store was written last
            and the user cannot reach their own workspace's memories. */}
        {payload.stores.length > 1 && (
          <label style={{ fontSize: 10, color: MUTED, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{t('storeLabel')}</span>
            <select
              value={store}
              onChange={(e) => onStoreChange(e.target.value === '__auto__' ? '' : e.target.value)}
              style={{
                flex: 1, minWidth: 0, fontSize: 10, padding: '4px 6px', borderRadius: 6,
                border: `1px solid ${BORDER}`, background: SURFACE, color: TEXT, cursor: 'pointer',
                fontFamily: 'inherit',
              }}
              title={payload.locations.project}
            >
              <option value="__auto__">{t('storeAuto')}</option>
              {payload.stores.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.path.replace(/.*[\\/]/, '')}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </aside>
  )
}

// ─── Memory card ─────────────────────────────────────────────

function MemoryCard({ memory, t, onEdit, onForget }: {
  memory: Memory; t: Translate; onEdit: () => void; onForget: () => void
}): ReactNode {
  const meta = TYPE_META[memory.type]
  return (
    <div
      style={{ ...memoryCardStyle, borderLeftColor: meta.accent, padding: '13px 16px', display: 'flex', gap: 12, alignItems: 'flex-start' }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, color: TEXT, wordBreak: 'break-word' }}>{memory.name}</span>
          <Badge color={memory.type === 'user' ? 'info' : memory.type === 'feedback' ? 'warning' : memory.type === 'project' ? 'success' : 'default'}>
            {meta.icon} {t(meta.label)}
          </Badge>
        </div>
        {memory.description.length > 0 && (
          <div style={{ fontSize: 12.5, color: MUTED, marginTop: 5, lineHeight: 1.55, wordBreak: 'break-word' }}>{memory.description}</div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8, fontSize: 11, color: MUTED }}>
          <span>{dayOf(memory.updated)}</span>
          {memory.recalledCount !== undefined && memory.recalledCount > 0 && (
            <span>· {t('recalledTimes').replace('{count}', String(memory.recalledCount))}</span>
          )}
          {memory.pin === true && <span>· 📌</span>}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
        <Button variant="ghost" size="sm" onClick={onEdit} title={t('editMemory')} aria-label={t('editMemory')}>{t('editMemory')}</Button>
        <Button variant="ghost" size="sm" onClick={onForget} title={t('forget')} aria-label={t('forget')} style={{ color: TONE.error }}>{t('forget')}</Button>
      </div>
    </div>
  )
}

function MemoryFeed({ payload, filter, onEdit, onForget, t }: {
  payload: PanelPayload
  /** 'all' (default) renders every type group; a MemoryType renders only that
   * type — the rail's distribution rows are the picker for it. */
  filter: Filter
  onEdit: (memory: Memory) => void
  onForget: (memory: Memory) => void
  t: Translate
}): ReactNode {
  const typeFilter = filter !== 'all' && filter !== 'expiry' ? filter : undefined
  return (
    <div style={feedInnerStyle}>
      {(['user', 'feedback', 'project', 'reference'] as MemoryType[]).map((type) => {
        // A type filter keeps only its own group; 'all' keeps every populated one.
        if (filter !== 'all' && filter !== 'expiry' && filter !== type) return null
        const memories = payload.active.filter((memory) => memory.type === type)
        if (memories.length === 0) return null
        return (
          <section key={type}>
            <div style={{ ...groupTitleStyle, marginBottom: 8 }}>
              <span style={{ color: TYPE_META[type].accent }}>{TYPE_META[type].icon}</span>
              {t(TYPE_META[type].label)}
              <span style={{ fontSize: 11.5, color: MUTED, fontWeight: 400 }}>{memories.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {memories.map((memory) => (
                <MemoryCard
                  key={memory.name}
                  memory={memory}
                  t={t}
                  onEdit={() => onEdit(memory)}
                  onForget={() => onForget(memory)}
                />
              ))}
            </div>
          </section>
        )
      })}
      {payload.active.length === 0 && (
        // No button here: the top bar's Add memory is always reachable, and
        // repeating it in the empty state doubles the closest action.
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '56px 20px', textAlign: 'center' }}>
          <div style={{ fontSize: 44, opacity: 0.35, marginBottom: 16 }}>📭</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: TEXT, marginBottom: 8 }}>{t('empty')}</div>
          <p style={{ margin: 0, maxWidth: 420, fontSize: 12.5, color: MUTED, lineHeight: 1.7 }}>{t('emptyHint')}</p>
        </div>
      )}
      {/* A type filter whose group is empty renders nothing above; say so
          instead of leaving the feed blank. */}
      {typeFilter !== undefined && !payload.active.some((memory) => memory.type === typeFilter) && (
        <EmptyState message={t('noTypeMemories')} />
      )}
    </div>
  )
}

// ─── Expiry feed ─────────────────────────────────────────────

function ExpiryFeed({ entries, onApprove, onReject, t }: {
  entries: PendingExpiryEntry[]; onApprove: () => void; onReject: () => void; t: Translate
}): ReactNode {
  return (
    <div style={feedInnerStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ ...groupTitleStyle, color: TONE.warning }}>⏳ {t('expiryTitle')}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button variant="danger" size="sm" onClick={onApprove}>{t('approveExpiry')}</Button>
          <Button variant="secondary" size="sm" onClick={onReject}>{t('rejectExpiry')}</Button>
        </div>
      </div>
      <p style={{ margin: '0 0 10px', fontSize: 12, color: MUTED }}>{t('expiryHint')}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {entries.map((entry) => (
          <div key={entry.name} style={{ ...memoryCardStyle, borderLeftColor: TONE.warning, padding: '13px 16px' }}>
            <div style={{ flex: 1 }}>
              <strong style={{ fontSize: 13, color: TEXT }}>{entry.name}</strong>
              <div style={{ fontSize: 11.5, color: MUTED, marginTop: 3 }}>
                [{entry.type}] {entry.ageDays}d / ttl {entry.ttlDays ?? t('ttlInfinite')}
              </div>
              {entry.reason.length > 0 && <div style={{ fontSize: 11.5, color: MUTED, marginTop: 3 }}>{t('reason')}: {entry.reason}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Search block ───────────────────────────────────────────

/** Wrap every query occurrence in a hit's text so a ranking is readable at a glance. */
function highlighted(text: string, query: string): ReactNode {
  if (query.length === 0) return text
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))
  return parts.map((part, i) => part.toLowerCase() === query.toLowerCase()
    ? <mark key={i} style={{ background: 'var(--dsw-alias-interactive-bg-hover-accent)', color: TEXT, borderRadius: 3, padding: '0 2px' }}>{part}</mark>
    : part)
}

function SearchBlock({ hits, error, query, onEdit, onForget, t }: {
  hits: RecallHit[] | null; error: string | null; query: string
  onEdit: (memory: Memory) => void
  onForget: (memory: Memory) => void
  t: Translate
}): ReactNode {
  if (hits === null && error === null) return null
  const rows = hits ?? []
  return (
    <section>
      <div style={{ ...groupTitleStyle, marginBottom: 8 }}>🔍 {t('searchResults')}</div>
      {error !== null ? (
        <Card><p role="alert" style={{ margin: 0, fontSize: 12.5, color: TONE.error }}>{t('searchFailed')}: {error}</p></Card>
      ) : rows.length === 0 ? <EmptyState message={t('noResults')} /> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((hit) => {
            const meta = TYPE_META[hit.memory.type]
            return (
              <div key={hit.memory.name} style={{ ...memoryCardStyle, borderLeftColor: meta.accent, padding: '13px 16px', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: TEXT }}>{highlighted(hit.memory.name, query)}</span>
                    <Badge color={hit.memory.type === 'user' ? 'info' : hit.memory.type === 'feedback' ? 'warning' : hit.memory.type === 'project' ? 'success' : 'default'}>
                      {meta.icon} {t(meta.label)}
                    </Badge>
                  </div>
                  <div style={{ fontSize: 12, color: MUTED, marginTop: 2 }}>{highlighted(hit.memory.description, query)}</div>
                  <div style={{ fontSize: 11, color: MUTED, marginTop: 4 }}>{hit.why}</div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, flexShrink: 0 }}>
                  <Badge color="info">{hit.score.toFixed(2)}</Badge>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <Button variant="ghost" size="sm" onClick={() => onEdit(hit.memory)} title={t('editMemory')} aria-label={t('editMemory')}>{t('editMemory')}</Button>
                    <Button variant="ghost" size="sm" onClick={() => onForget(hit.memory)} style={{ color: TONE.error }}>{t('forget')}</Button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

// ─── Copied controls ─────────────────────────────────────────
// dsh-doc practices.md: plugins must not runtime-import ui-primitives; instead
// copy its markup/CSS/behavior under the plugin's own name, keep --dsw-* only.
// These two are that copy of the host's Switch and SegmentedControl.

/** Host Switch's shape: 36×20 capsule, sliding 16px thumb, state read off aria-checked. */
function MemorySwitch({ checked, onChange, label }: {
  checked: boolean; onChange: (next: boolean) => void; label: string
}): ReactNode {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      onClick={() => { onChange(!checked) }}
      style={{
        boxSizing: 'border-box', position: 'relative', flex: '0 0 auto',
        width: 36, height: 20, padding: 2, border: '0', borderRadius: 999,
        background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l3)',
        cursor: 'pointer', transition: 'background 120ms ease',
      }}>
      <span style={{
        display: 'block', width: 16, height: 16, borderRadius: '50%',
        background: checked ? 'var(--dsw-alias-label-primary-foreground)' : 'var(--dsw-alias-switch-thumb)',
        transform: checked ? 'translateX(16px)' : 'none',
        transition: 'transform 120ms ease',
      }} />
    </button>
  )
}

/** Host SegmentedControl's shape: equal-width grid, one sliding indicator pill
 * placed arithmetically from the segment count/index custom properties, with
 * the WAI-ARIA tablist walk keys. */
function MemoryTypeControl({ value, onChange, t }: {
  value: MemoryType; onChange: (next: MemoryType) => void; t: Translate
}): ReactNode {
  const types = Object.keys(TYPE_META) as MemoryType[]
  const selected = types.indexOf(value)
  return (
    <div role="tablist" aria-label={t('memoryType')} style={{
      position: 'relative', display: 'inline-grid', gridAutoFlow: 'column',
      gridTemplateColumns: `repeat(${types.length}, 1fr)`, gap: 2, padding: 4,
      borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-interactive-bg-hover)',
      '--dsh-segment-count': String(types.length), '--dsh-segment-index': String(selected),
    } as CSSProperties}>
      <span aria-hidden="true" style={{
        position: 'absolute', top: 4, left: 4,
        width: 'calc((100% - 8px - 2px * (var(--dsh-segment-count) - 1)) / var(--dsh-segment-count))',
        height: 'calc(100% - 8px)', border: '0', borderRadius: 'var(--dsw-radius-sm)',
        background: 'var(--dsw-alias-bg-layer-1)', boxShadow: 'var(--dsw-elevation-soft)',
        transform: 'translateX(calc(var(--dsh-segment-index) * (100% + 2px)))',
        transition: 'transform 160ms ease', pointerEvents: 'none',
      }} />
      {types.map((key) => {
        const meta = TYPE_META[key]
        const active = value === key
        return (
          <button key={key} type="button" role="tab" aria-selected={active}
            tabIndex={active ? 0 : -1} onClick={() => { if (!active) onChange(key) }}
            onKeyDown={(event) => {
              const walkKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'] as const
              if (!walkKeys.includes(event.key as never)) return
              event.preventDefault()
              const enabled = types.filter((k) => k !== undefined)
              let target: MemoryType | undefined
              if (event.key === 'Home') target = enabled[0]
              else if (event.key === 'End') target = enabled[enabled.length - 1]
              else {
                const step = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1
                for (let offset = 1; offset <= enabled.length; offset += 1) {
                  const candidate = enabled[((selected + step * offset) % enabled.length + enabled.length) % enabled.length]
                  if (candidate !== undefined) { target = candidate; break }
                }
              }
              if (target !== undefined && target !== value) onChange(target)
            }}
            style={{
              boxSizing: 'border-box', position: 'relative', zIndex: 1,
              height: 28, padding: '0 16px', border: '0',
              borderRadius: 'var(--dsw-radius-sm)', background: 'transparent',
              color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
              font: 'inherit', fontSize: 13, lineHeight: '20px', fontWeight: 500,
              whiteSpace: 'nowrap', cursor: 'pointer', transition: 'color 120ms ease',
            }}>
            {meta.icon} {t(meta.label)}
          </button>
        )
      })}
    </div>
  )
}

// ─── Memory modal ────────────────────────────────────────────

/** Common TTL choices offered as one-click chips next to the manual input. */
const TTL_PRESETS = [7, 30, 90, 180]

/** Style for a TTL preset chip; `on` marks the selected value. */
function ttlChipStyle(on: boolean): CSSProperties {
  return {
    flexShrink: 0, padding: '7px 12px', borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${on ? 'var(--dsw-alias-state-business-primary)' : BORDER}`,
    background: on ? 'var(--dsw-alias-interactive-bg-hover-accent)' : SURFACE,
    color: on ? TEXT : MUTED, fontSize: 12, fontWeight: on ? 600 : 400,
    transition: 'border-color 0.15s ease, background 0.15s ease',
  }
}

function MemoryModal({ t, memory, onClose, onSaved }: {
  t: Translate; memory: Memory | null; onClose: () => void; onSaved: () => void
}): ReactNode {
  const toast = useToast()
  const [name, setName] = useState(memory?.name ?? '')
  const [description, setDescription] = useState(memory?.description ?? '')
  const [type, setType] = useState<MemoryType>(memory?.type ?? 'project')
  const [content, setContent] = useState(memory?.content ?? '')
  const [pin, setPin] = useState(memory?.pin ?? false)
  const [ttl, setTtl] = useState(memory?.ttl === undefined ? '' : String(memory.ttl))
  const [saving, setSaving] = useState(false)
  const ttlDays = ttl.trim() === '' ? null : Number(ttl)
  const ttlInvalid = ttlDays !== null && (!Number.isFinite(ttlDays) || ttlDays < 0)
  // Live validation hints: the save button stays enabled so the toast flow
  // keeps working, but an empty required field is flagged in-place instead of
  // only surfacing on click.
  const nameInvalid = name.trim().length === 0
  const contentInvalid = content.trim().length === 0

  const handleSave = useCallback(async () => {
    if (name.trim().length === 0) { toast('error', t('nameRequired')); return }
    if (content.trim().length === 0) { toast('error', t('contentRequired')); return }
    if (ttlInvalid) { toast('error', t('ttlInvalid')); return }
    setSaving(true)
    try {
      const result = await postJson(REMEMBER_PATH, {
        name: name.trim(),
        description: description.trim().length > 0 ? description.trim() : content.trim().slice(0, 120),
        type,
        content,
        pin,
        ...(ttl.trim() === '' ? {} : { ttl: Number(ttl) }),
        source: 'user',
      })
      if (result.ok) { toast('success', t('memoryAdded')); onSaved(); onClose() }
      else toast('error', `${t('addFailed')}: ${result.message}`)
    } finally {
      setSaving(false)
    }
  }, [name, description, type, content, memory, pin, ttl, t, toast, onSaved, onClose])

  return (
    <Modal title={memory === null ? t('addMemory') : t('editMemory')} onClose={onClose} width={560}
      footer={<><Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={saving} onClick={handleSave}>{saving ? <Spinner size={14} /> : null} {t('save')}</Button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 4 }}>
        {/* Identity: name is the memory's identity (read-only on edit), the
            one-line summary under it, then the type as a segmented control that
            mirrors the rail's type icons instead of a native select. */}
        <Field label={t('memoryName')} {...(memory !== null ? { hint: t('nameReadonlyHint') } : {})}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} disabled={memory !== null}
            style={{ borderColor: nameInvalid ? TONE.error : undefined }} />
        </Field>
        <Field label={t('memoryDescription')}>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('descPlaceholder')} />
        </Field>
        <Field label={t('memoryType')}>
          <MemoryTypeControl value={type} onChange={setType} t={t} />
        </Field>

        {/* Body: the payload, on its own group below a divider. */}
        <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Field label={t('memoryContent')} {...(contentInvalid ? { hint: t('contentRequired') } : {})}>
            <Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={9} placeholder={t('contentPlaceholder')}
              style={{ borderColor: contentInvalid ? TONE.error : undefined }} />
          </Field>
        </div>

        {/* Behavior: pin as the same toggle the settings panel uses; TTL with
            quick presets so common values are one click, not typed. */}
        <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: TEXT }}>{t('pin')}</div>
              <div style={{ fontSize: 11, color: MUTED, marginTop: 3, lineHeight: 1.5 }}>{t('pinHint')}</div>
            </div>
            <MemorySwitch checked={pin} onChange={setPin} label={t('pin')} />
          </div>
          <Field label={t('ttlDays')} hint={ttlInvalid ? t('ttlInvalid') : t('ttlHint')}>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" onClick={() => setTtl('')} style={ttlChipStyle(ttl.trim() === '' && !ttlInvalid)}>
                {t('ttlInfinite')}
              </button>
              {TTL_PRESETS.map((days) => (
                <button key={days} type="button" onClick={() => setTtl(String(days))}
                  style={ttlChipStyle(ttlDays === days)}>{days}</button>
              ))}
              <div style={{ flex: 1, minWidth: 0 }}>
                <Input value={ttl} onChange={(e) => setTtl(e.target.value)} placeholder={t('neverExpire')} inputMode="numeric"
                  style={{ borderColor: ttlInvalid ? TONE.error : undefined }} />
              </div>
            </div>
          </Field>
        </div>
      </div>
    </Modal>
  )
}

// ─── Skills modal (procedural memory) ─────────────────────────

/** One skill as the feed and viewer see it. */
export interface SkillSummary {
  category: string
  name: string
  description: string
  whenToUse?: string
}

const SKILL_PATH = '/api/context-memory.skill'
const REVIEW_PATH = '/api/context-memory.review'

/** One skill as the feed and viewer see it. */
export interface SkillView extends SkillSummary { content?: string }

/** The procedural-memory segment of the main area: the distilled skills for
 * this project, grouped by category, each with view/delete, plus the manual
 * distillation button (the panel counterpart of DevEco's /auto-skill slash
 * command). */
function SkillsFeed({ skills, onView, onChanged, t }: {
  skills: readonly SkillSummary[]
  onView: (skill: SkillSummary) => void
  onChanged: () => void
  t: Translate
}): ReactNode {
  const toast = useToast()
  // Manual distillation: runs the same reviewSkillsNow the skill-review-trigger
  // tool runs; the review fork distills the current turn in the background.
  const [distilling, setDistilling] = useState(false)

  const handleDelete = useCallback(async (skill: SkillSummary) => {
    const result = await postJson(SKILL_PATH, { category: skill.category, name: skill.name })
    if (result.ok) { toast('success', t('skillDeleted')); onChanged() }
    else toast('error', `${t('actionFailed')}: ${result.message}`)
  }, [t, toast, onChanged])

  const handleDistill = useCallback(async () => {
    setDistilling(true)
    try {
      const response = await fetch(REVIEW_PATH, { method: 'POST' })
      const result = (await response.json()) as { ok: boolean; reason?: string; written: number }
      if (result.ok && result.written > 0) toast('success', t('distillDone', { count: result.written }))
      else if (result.ok) toast('info', t('distillNothing'))
      else toast('error', `${t('actionFailed')}: ${result.reason ?? 'unknown'}`)
      onChanged()
    } catch (e) {
      toast('error', `${t('actionFailed')}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setDistilling(false)
    }
  }, [t, toast, onChanged])

  // Group by category (DevEco's skill-list layout): one section per category.
  const groups = skills.reduce<Record<string, SkillSummary[]>>((acc, skill) => {
    (acc[skill.category] ??= []).push(skill)
    return acc
  }, {})

  return (
    <div style={{ ...feedInnerStyle, padding: '16px 20px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: TEXT }}>{t('skillsTitle')}</span>
        <span style={{ flex: 1 }} />
        <Button variant="secondary" size="sm" onClick={() => void handleDistill()} disabled={distilling}>
          {distilling ? t('distillRunning') : t('distillNow')}
        </Button>
      </div>
      {skills.length === 0 ? (
        <EmptyState message={t('noSkills')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {Object.entries(groups).map(([category, items]) => (
            <div key={category} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: MUTED, textTransform: 'uppercase', letterSpacing: 0.4 }}>
                {category} ﾷ {items.length}
              </div>
              {items.map((skill) => (
                <div key={`${skill.category}/${skill.name}`} style={{ ...memoryCardStyle, padding: '12px 16px', display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: TEXT, wordBreak: 'break-word' }}>{skill.name}</div>
                    {skill.description.length > 0 && <div style={{ fontSize: 12, color: MUTED, marginTop: 3 }}>{skill.description}</div>}
                  </div>
                  <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                    <Button variant="ghost" size="sm" onClick={() => onView(skill)}>{t('viewSkill')}</Button>
                    <Button variant="ghost" size="sm" onClick={() => void handleDelete(skill)} style={{ color: TONE.error }}>{t('forget')}</Button>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Viewer for one skill, opened from the feed's View button. Reads the full
 * SKILL.md on demand. */
function SkillsModal({ t, skill, onClose, onChanged }: {
  t: Translate
  skill: SkillSummary | null
  onClose: () => void
  onChanged: () => void
}): ReactNode {
  const toast = useToast()
  const [viewing, setViewing] = useState<SkillView | null>(null)
  const [viewError, setViewError] = useState<string | null>(null)

  useEffect(() => {
    if (skill === null) return
    void (async () => {
      setViewError(null)
      try {
        const response = await fetch(`${SKILL_PATH}?category=${encodeURIComponent(skill.category)}&name=${encodeURIComponent(skill.name)}`)
        if (!response.ok) throw new Error(String(response.status))
        setViewing((await response.json()) as SkillView)
      } catch (e) {
        setViewError(e instanceof Error ? e.message : String(e))
      }
    })()
  }, [skill])

  const handleDelete = useCallback(async () => {
    if (skill === null) return
    const result = await postJson(SKILL_PATH, { category: skill.category, name: skill.name })
    if (result.ok) { toast('success', t('skillDeleted')); onChanged() }
    else toast('error', `${t('actionFailed')}: ${result.message}`)
  }, [skill, t, toast, onChanged])

  return (
    <Modal title={viewing !== null ? `${viewing.category}/${viewing.name}` : t('skillsTitle')} onClose={onClose} width={640}
      footer={<Button variant="primary" onClick={onClose}>{t('done')}</Button>}>
      {viewing === null && viewError === null && <Spinner />}
      {viewError !== null && <p role="alert" style={{ margin: 0, fontSize: 12.5, color: TONE.error }}>{viewError}</p>}
      {viewing !== null && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: TEXT, wordBreak: 'break-word' }}>{viewing.name}</div>
              {viewing.description.length > 0 && <div style={{ fontSize: 12, color: MUTED, marginTop: 4 }}>{viewing.description}</div>}
              {viewing.whenToUse !== undefined && viewing.whenToUse.length > 0 && (
                <div style={{ fontSize: 11.5, color: MUTED, marginTop: 4 }}>{viewing.whenToUse}</div>
              )}
            </div>
            <Button variant="ghost" size="sm" onClick={() => void handleDelete()} style={{ color: TONE.error }}>{t('forget')}</Button>
          </div>
          <pre style={{
            margin: 0, padding: 14, borderRadius: 10, background: SURFACE,
            border: `1px solid ${BORDER}`, fontFamily: 'var(--dsw-font-mono)', fontSize: 12,
            lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            maxHeight: 320, overflowY: 'auto',
          }}>{viewing.content}</pre>
        </div>
      )}
    </Modal>
  )
}

// ─── Settings panel ───────────────────────────────────────────

/** The five memory switches (DevEco Memory settings panel's DSH
 * counterpart). Toggling writes memory-config.json; the plugin hot-reloads
 * on mtime, so the next request already runs on the new value. */
function SettingsBlock({ onClose, t }: { onClose: () => void; t: Translate }): ReactNode {
  const toast = useToast()
  const [rows, setRows] = useState<SwitchRow[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const response = await fetch(CONFIG_PATH)
      if (!response.ok) throw new Error(String(response.status))
      setRows((await response.json() as SwitchRow[]).map((r) => ({ ...r, hintKey: HINTS[r.key] })))
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggle = useCallback(async (row: SwitchRow) => {
    if (rows === null || busy !== null) return
    setBusy(row.key)
    try {
      const response = await fetch(CONFIG_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: row.key, value: !row.value }),
      })
      if (!response.ok) throw new Error(String(response.status))
      setRows((await response.json() as SwitchRow[]).map((r) => ({ ...r, hintKey: HINTS[r.key] })))
      toast('success', t('settingsSaved'))
    } catch {
      toast('error', t('settingsSaveFailed'))
    } finally {
      setBusy(null)
    }
  }, [rows, busy, t, toast])

  if (rows === null) {
    return (
      <Modal title={t('settings')} onClose={onClose} width={520}
        footer={failed ? (
          <Button variant="primary" onClick={() => void load()}>{t('retry')}</Button>
        ) : undefined}>
        {failed ? (
          // The footer's retry stays the single action; an inline copy doubles
          // the closest action, same reason the feed empty state has no button.
          <div style={{ textAlign: 'center', padding: '24px 0' }}>
            <div style={{ fontSize: 13, color: MUTED, marginBottom: 12 }}>{t('failed')}</div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '8px 0' }}>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} style={{ height: 44, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)' }} />
            ))}
          </div>
        )}
      </Modal>
    )
  }

  return (
    <Modal title={t('settings')} onClose={onClose} width={520}
      footer={<Button variant="primary" onClick={onClose}>{t('done')}</Button>}>
      <p style={{ margin: '0 0 14px', fontSize: 12, color: MUTED, lineHeight: 1.6 }}>{t('settingsHint')}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {rows.map((row, i) => (
          <div key={row.key} style={{
            display: 'flex', alignItems: 'center', gap: 12, padding: '12px 4px',
            // The last row's bottom rule would hang in empty space; drop it there.
            borderBottom: i === rows.length - 1 ? 'none' : `1px solid ${BORDER}`,
          }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: TEXT }}>{t(LABELS[row.key] ?? row.label)}</div>
              {row.hintKey !== undefined && (
                <div style={{ fontSize: 11.5, color: MUTED, marginTop: 3, lineHeight: 1.5 }}>{t(row.hintKey)}</div>
              )}
            </div>
            <span style={{ fontSize: 10.5, color: MUTED, minWidth: 44, textAlign: 'right' }}>
              {row.source === 'config' ? t('sourceConfig') : t('default')}
            </span>
            <span style={{ opacity: busy === row.key ? 0.5 : 1, flexShrink: 0, display: 'inline-flex' }}>
              <MemorySwitch checked={row.value} onChange={() => void toggle(row)} label={row.label} />
            </span>
          </div>
        ))}
      </div>
    </Modal>
  )
}

const HINTS: Record<string, keyof typeof zh> = {
  'memory.enabled': 'switchMemoryHint',
  'memoryRecall.enabled': 'switchRecallHint',
  'extraction.enabled': 'switchExtractionHint',
  'autoDream.enabled': 'switchDreamHint',
  'skills.enabled': 'switchSkillsHint',
  'skills.autoTrigger': 'switchAutoTriggerHint',
}

const LABELS: Record<string, keyof typeof zh> = {
  'memory.enabled': 'switchMemory',
  'memoryRecall.enabled': 'switchRecall',
  'extraction.enabled': 'switchExtraction',
  'autoDream.enabled': 'switchDream',
  'skills.enabled': 'switchSkills',
  'skills.autoTrigger': 'switchAutoTrigger',
}

// ─── Panel ───────────────────────────────────────────────────

function PanelInner({ t }: PanelProps): ReactNode {
  // The pinned store slug; '' means automatic session-cwd resolution. Changing it
  // re-fetches so the panel, expiry queue, and the modal all land on the same
  // store the user picked.
  const [store, setStore] = useState('')
  const { payload, error, reload } = usePanel<PanelPayload>(`${PANEL_PATH}${store === '' ? '' : `?store=${encodeURIComponent(store)}`}`)
  const toast = useToast()
  const [filter, setFilter] = useState<Filter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<RecallHit[] | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [editing, setEditing] = useState<Memory | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [forgetTarget, setForgetTarget] = useState<Memory | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [skillsOpen, setSkillsOpen] = useState(false)
  /** The skill being viewed; carries its category so the viewer fetches it. */
  const [viewingSkill, setViewingSkill] = useState<SkillSummary | null>(null)
  // Which memory bank the main area shows: declarative memories or the
  // distilled procedural skills. Two banks, one console page.
  const [segment, setSegment] = useState<'memories' | 'skills'>('memories')
  // Monotonic request id: a slow earlier search must not overwrite a newer one's
  // results. Every search bumps this; a response whose id is stale is dropped.
  const searchSeq = useRef(0)

  const handleSearch = useCallback(async () => {
    const query = searchQuery.trim()
    const seq = ++searchSeq.current
    if (query.length === 0) { setSearchHits(null); setSearchError(null); setSearching(false); return }
    setSearching(true)
    setSearchError(null)
    try {
      const response = await fetch(`${RECALL_PATH}?q=${encodeURIComponent(query)}&limit=10`)
      if (seq !== searchSeq.current) return
      if (response.ok) { setSearchHits((await response.json() as { hits: RecallHit[] }).hits); setSearchError(null) }
      else { setSearchHits(null); setSearchError(String(response.status)) }
    } catch (error) {
      if (seq === searchSeq.current) { setSearchHits(null); setSearchError(error instanceof Error ? error.message : String(error)) }
    } finally {
      if (seq === searchSeq.current) setSearching(false)
    }
  }, [searchQuery])

  // Leaving the search view must drop its results, or a stale hit list lingers
  // over whatever filter the user picks next.
  const clearSearch = useCallback(() => {
    searchSeq.current += 1 // invalidate any in-flight search
    setSearchQuery('')
    setSearchHits(null)
    setSearchError(null)
    setSearching(false)
  }, [])

  const changeFilter = useCallback((next: Filter) => {
    setFilter(next)
    clearSearch()
  }, [clearSearch])

  const handleForget = useCallback(async () => {
    if (forgetTarget === null) return
    const result = await postJson(FORGET_PATH, { name: forgetTarget.name })
    if (result.ok) {
      toast('success', t('forgotten'))
      setForgetTarget(null)
      reload()
      // A forget from the search view must refresh the hit list too, or the
      // deleted memory keeps rendering in stale results.
      if (searchHits !== null) void handleSearch()
    }
    else toast('error', `${t('actionFailed')}: ${result.message}`)
  }, [forgetTarget, t, toast, reload, searchHits, handleSearch])

  const decideExpiry = useCallback(async (action: 'approve' | 'reject') => {
    const result = await postJson(EXPIRY_PATH, { action })
    if (!result.ok) { toast('error', `${t('actionFailed')}: ${result.message}`); return }
    if (action === 'approve') toast('success', t('expiryDeleted').replace('{count}', String((result.value as { deleted: number }).deleted)))
    reload()
  }, [t, toast, reload])

  if (error !== null) {
    return (
      <div style={consoleStyle}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
          <div style={{ fontSize: 34, opacity: 0.4 }}>⚠️</div>
          <div style={{ color: TONE.error, fontSize: 13, textAlign: 'center', maxWidth: 420 }}>{t('failed')}: {error}</div>
          <Button variant="secondary" size="sm" onClick={reload}>⟳ {t('retry')}</Button>
        </div>
      </div>
    )
  }
  if (payload === null) {
    const shimmer = (width: string, height: number): CSSProperties => ({
      width, height, borderRadius: 6, background: 'var(--dsw-alias-bg-layer-1)',
    })
    return (
      <div style={consoleStyle}>
        <aside style={railStyle}>
          <div style={{ ...shimmer('70%', 16), marginBottom: 20 }} />
          {[0, 1, 2].map((i) => <div key={i} style={{ ...shimmer('100%', 32), marginBottom: 6 }} />)}
        </aside>
        <div style={mainStyle}>
          <div style={topbarStyle}><div style={shimmer('260px', 32)} /></div>
          <div style={feedStyle}>
            <div style={{ ...feedInnerStyle }}>
              {[0, 1, 2, 3].map((i) => <div key={i} style={{ ...shimmer('100%', 72), borderRadius: 12 }} />)}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div style={consoleStyle}>
      <Rail payload={payload} filter={filter} onFilter={changeFilter} store={store} onStoreChange={setStore} t={t} />

      <div style={mainStyle}>
        <div style={topbarStyle}>
          {/* The two memory banks: declarative memories and procedural skills. */}
          <div style={{ display: 'flex', padding: 3, borderRadius: 10, gap: 2, background: 'var(--dsw-alias-bg-layer-2)', flexShrink: 0 }}>
            {(['memories', 'skills'] as const).map((key) => {
              const on = segment === key
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => { setSegment(key); clearSearch() }}
                  style={{
                    padding: '5px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                    background: on ? 'var(--dsw-alias-interactive-bg-hover-accent)' : 'transparent',
                    color: on ? TEXT : MUTED, fontSize: 12.5, fontWeight: on ? 600 : 400,
                  }}
                >
                  {key === 'memories' ? `🧠 ${t('segmentMemories')}` : `🧩 ${t('segmentSkills')}`}
                </button>
              )
            })}
          </div>
          {segment === 'memories' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, maxWidth: 360, minWidth: 0 }}>
              <div style={{ position: 'relative', flex: 1 }}>
                <span style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', fontSize: 12, color: MUTED, pointerEvents: 'none' }}>🔍</span>
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('searchPlaceholder')}
                  style={{ paddingLeft: 32 }}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleSearch(); if (e.key === 'Escape') clearSearch() }}
                />
              </div>
              {(searchHits !== null || searchError !== null) && (
                <Button variant="ghost" size="sm" onClick={clearSearch} title={t('clearSearch')} aria-label={t('clearSearch')}>✕</Button>
              )}
              {searching && <Spinner size={14} />}
            </div>
          )}
          <span style={{ flex: 1 }} />
          <Button variant="secondary" size="sm" onClick={() => { clearSearch(); reload() }} title={t('refresh')} aria-label={t('refresh')}>⟳</Button>
          <Button variant="secondary" size="sm" onClick={() => setSettingsOpen(true)} title={t('settings')} aria-label={t('settings')}>⚙️</Button>
          {segment === 'memories' && (
            <Button variant="primary" size="sm" onClick={() => { setEditing(null); setModalOpen(true) }}>➕ {t('addMemory')}</Button>
          )}
        </div>

        <div style={feedStyle}>
          {segment === 'skills' ? (
            <SkillsFeed skills={payload.skills ?? []} onView={(skill) => { setViewingSkill(skill); setSkillsOpen(true) }} onChanged={reload} t={t} />
          ) : searchHits !== null || searchError !== null ? (
            <SearchBlock hits={searchHits} error={searchError} query={searchQuery}
              onEdit={(memory) => { setEditing(memory); setModalOpen(true) }}
              onForget={(memory) => setForgetTarget(memory)} t={t} />
          ) : filter === 'expiry' ? (
            <ExpiryFeed entries={payload.pendingExpiry} onApprove={() => void decideExpiry('approve')} onReject={() => void decideExpiry('reject')} t={t} />
          ) : (
            <>
              {filter === 'all' && payload.pendingExpiry.length > 0 && (
                <ExpiryFeed entries={payload.pendingExpiry} onApprove={() => void decideExpiry('approve')} onReject={() => void decideExpiry('reject')} t={t} />
              )}
              <MemoryFeed payload={payload} filter={filter} onEdit={(memory) => { setEditing(memory); setModalOpen(true) }} onForget={(memory) => setForgetTarget(memory)} t={t} />
            </>
          )}
        </div>
      </div>

      {modalOpen && <MemoryModal t={t} memory={editing} onClose={() => setModalOpen(false)} onSaved={reload} />}
      {settingsOpen && <SettingsBlock onClose={() => setSettingsOpen(false)} t={t} />}
      {skillsOpen && <SkillsModal t={t} skill={viewingSkill} onClose={() => { setSkillsOpen(false); setViewingSkill(null) }} onChanged={reload} />}
      {forgetTarget !== null && (
        <ConfirmDialog title={t('forget')} message={t('confirmForget')} confirmLabel={t('forget')} danger
          onConfirm={() => { void handleForget() }} onClose={() => setForgetTarget(null)} />
      )}
    </div>
  )
}

export function ContextMemoryPanel({ t }: PanelProps): ReactNode {
  return <ToastProvider><PanelInner t={t} /></ToastProvider>
}
