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

import { useCallback, useRef, useState } from 'react'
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
  Modal, Select, Spinner, Textarea, ToastProvider, usePanel, useToast,
} from './ui.js'

export type Translate = TranslateNS<'contextMemory'>
export interface PanelProps { t: Translate }

const PANEL_PATH = '/api/context-memory.panel'
const RECALL_PATH = '/api/context-memory.recall'
const REMEMBER_PATH = '/api/context-memory.remember'
const FORGET_PATH = '/api/context-memory.forget'
const EXPIRY_PATH = '/api/context-memory.expiry'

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

/** The rail's two populations: everything, or the pending-expiry queue. */
type Filter = 'all' | 'expiry'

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

function Rail({ payload, filter, onFilter, t }: {
  payload: PanelPayload
  filter: Filter
  onFilter: (filter: Filter) => void
  t: Translate
}): ReactNode {
  const counts: Record<Filter, number> = {
    all: payload.totals.active,
    expiry: payload.totals.pendingExpiry,
  }
  const items: { key: Filter; label: string; icon: string; show: boolean }[] = [
    { key: 'all', label: t('filterAll'), icon: '🗂', show: true },
    { key: 'expiry', label: t('pendingExpiry'), icon: '⏳', show: payload.totals.pendingExpiry > 0 },
  ]
  const total = payload.active.length
  const byType = (type: MemoryType): number =>
    payload.active.filter((memory) => memory.type === type).length
  const types: MemoryType[] = ['user', 'feedback', 'project', 'reference']
  return (
    <aside style={railStyle}>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          {types.map((type) => (
            <div key={type} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: MUTED }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: TYPE_META[type].accent, flexShrink: 0 }} />
              <span style={{ flex: 1 }}>{t(TYPE_META[type].label)}</span>
              <span style={{ color: byType(type) > 0 ? TEXT : MUTED, fontWeight: byType(type) > 0 ? 600 : 400 }}>{byType(type)}</span>
            </div>
          ))}
        </div>
      </div>

      <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: `1px solid ${BORDER}`, display: 'flex', flexDirection: 'column', gap: 5 }}>
        {(payload.lastExtractionAt !== null || payload.lastConsolidationAt !== null) && (
          <div style={{ fontSize: 10.5, color: MUTED, lineHeight: 1.6 }}>
            {payload.lastExtractionAt !== null && <div>{t('lastExtraction')}: {timeOf(payload.lastExtractionAt)}</div>}
            {payload.lastConsolidationAt !== null && <div>{t('lastConsolidation')}: {timeOf(payload.lastConsolidationAt)}</div>}
          </div>
        )}
        <div style={{ fontSize: 10, color: MUTED, lineHeight: 1.5, wordBreak: 'break-all', opacity: 0.75 }} title={payload.locations.project}>
          📁 {payload.locations.project}
        </div>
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
        <Button variant="ghost" size="sm" onClick={onEdit} title={t('editMemory')} aria-label={t('editMemory')}>编辑</Button>
        <Button variant="ghost" size="sm" onClick={onForget} title={t('forget')} aria-label={t('forget')} style={{ color: TONE.error }}>删除</Button>
      </div>
    </div>
  )
}

function MemoryFeed({ payload, onEdit, onForget, onAdd, t }: {
  payload: PanelPayload
  onEdit: (memory: Memory) => void
  onForget: (memory: Memory) => void
  onAdd: () => void
  t: Translate
}): ReactNode {
  return (
    <div style={feedInnerStyle}>
      {(['user', 'feedback', 'project', 'reference'] as MemoryType[]).map((type) => {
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
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '56px 20px', textAlign: 'center' }}>
          <div style={{ fontSize: 44, opacity: 0.35, marginBottom: 16 }}>📭</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: TEXT, marginBottom: 8 }}>{t('empty')}</div>
          <p style={{ margin: '0 0 20px', maxWidth: 420, fontSize: 12.5, color: MUTED, lineHeight: 1.7 }}>{t('emptyHint')}</p>
          <Button variant="primary" size="sm" onClick={onAdd}>➕ {t('addMemory')}</Button>
        </div>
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

function SearchBlock({ hits, error, t }: { hits: RecallHit[] | null; error: string | null; t: Translate }): ReactNode {
  if (hits === null && error === null) return null
  const rows = hits ?? []
  return (
    <section>
      <div style={{ ...groupTitleStyle, marginBottom: 8 }}>🔍 {t('searchResults')}</div>
      {error !== null ? (
        <Card><p role="alert" style={{ margin: 0, fontSize: 12.5, color: TONE.error }}>{t('searchFailed')}: {error}</p></Card>
      ) : rows.length === 0 ? <EmptyState message={t('noResults')} /> : (        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((hit) => (
            <div key={hit.memory.name} style={{ ...memoryCardStyle, borderLeftColor: 'var(--dsw-alias-state-business-primary)', padding: '13px 16px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: TEXT }}>{hit.memory.name}</div>
                <div style={{ fontSize: 12, color: MUTED, marginTop: 2 }}>{hit.memory.description}</div>
                <div style={{ fontSize: 11, color: MUTED, marginTop: 4 }}>{hit.why}</div>
              </div>
              <Badge color="info">{hit.score.toFixed(2)}</Badge>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

// ─── Memory modal ────────────────────────────────────────────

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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label={t('memoryName')} {...(memory !== null ? { hint: t('nameReadonlyHint') } : {})}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} disabled={memory !== null} />
        </Field>
        <Field label={t('memoryDescription')}><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('descPlaceholder')} /></Field>
        <Field label={t('memoryType')}>
          <Select value={type} onChange={(e) => setType(e.target.value as MemoryType)} style={{ width: '100%' }}>
            <option value="user">{t('typeUser')}</option>
            <option value="feedback">{t('typeFeedback')}</option>
            <option value="project">{t('typeProject')}</option>
            <option value="reference">{t('typeReference')}</option>
          </Select>
        </Field>
        <Field label={t('memoryContent')}><Textarea value={content} onChange={(e) => setContent(e.target.value)} rows={8} placeholder={t('contentPlaceholder')} /></Field>
        <Field label={t('pin')} hint={t('pinHint')}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />
            <span>{t('pin')}</span>
          </label>
        </Field>
        <Field label={t('ttlDays')} hint={ttlInvalid ? t('ttlInvalid') : t('ttlHint')}>
          <Input value={ttl} onChange={(e) => setTtl(e.target.value)} placeholder={t('neverExpire')} inputMode="numeric" style={{ borderColor: ttlInvalid ? TONE.error : undefined }} />
        </Field>
      </div>
    </Modal>
  )
}

// ─── Panel ───────────────────────────────────────────────────

function PanelInner({ t }: PanelProps): ReactNode {
  const { payload, error, reload } = usePanel<PanelPayload>(PANEL_PATH)
  const toast = useToast()
  const [filter, setFilter] = useState<Filter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<RecallHit[] | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [editing, setEditing] = useState<Memory | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [forgetTarget, setForgetTarget] = useState<Memory | null>(null)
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
    if (result.ok) { toast('success', t('forgotten')); setForgetTarget(null); reload() }
    else toast('error', `${t('actionFailed')}: ${result.message}`)
  }, [forgetTarget, t, toast, reload])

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
      <Rail payload={payload} filter={filter} onFilter={changeFilter} t={t} />

      <div style={mainStyle}>
        <div style={topbarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, maxWidth: 360 }}>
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
          <span style={{ flex: 1 }} />
          <Button variant="secondary" size="sm" onClick={() => { clearSearch(); reload() }} title={t('refresh')} aria-label={t('refresh')}>⟳</Button>
          <Button variant="primary" size="sm" onClick={() => { setEditing(null); setModalOpen(true) }}>➕ {t('addMemory')}</Button>
        </div>

        <div style={feedStyle}>
          {searchHits !== null || searchError !== null ? (
            <SearchBlock hits={searchHits} error={searchError} t={t} />
          ) : filter === 'expiry' ? (
            <ExpiryFeed entries={payload.pendingExpiry} onApprove={() => void decideExpiry('approve')} onReject={() => void decideExpiry('reject')} t={t} />
          ) : (
            <>
              {filter === 'all' && payload.pendingExpiry.length > 0 && (
                <ExpiryFeed entries={payload.pendingExpiry} onApprove={() => void decideExpiry('approve')} onReject={() => void decideExpiry('reject')} t={t} />
              )}
              <MemoryFeed payload={payload} onEdit={(memory) => { setEditing(memory); setModalOpen(true) }} onForget={(memory) => setForgetTarget(memory)} onAdd={() => { setEditing(null); setModalOpen(true) }} t={t} />
            </>
          )}
        </div>
      </div>

      {modalOpen && <MemoryModal t={t} memory={editing} onClose={() => setModalOpen(false)} onSaved={reload} />}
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
