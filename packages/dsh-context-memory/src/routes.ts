/**
 * Host routes for the panel and CLI bridge.
 *
 * DSH 0.3.0-rc.4 exposes routes on the `webServer` service: `register()` takes
 * a `resource` (Fetch Request → Response, answers GET/HEAD) or a `handler`
 * (node IncomingMessage → ServerResponse, owns the response lifecycle). The
 * earlier `connection.fetch.register()` surface no longer exists, so the old
 * injection never fired and every route 404'd while the rest of the plugin
 * kept working.
 *
 * A host without a web server (headless, Electron IPC) has no faces to serve;
 * registration is reported on both branches so a missing service is visible
 * instead of silent.
 *
 * @module context-memory/routes
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { writeMemoryConfigSwitch } from './prefs.js'
import { MEMORY_SWITCHES } from './index.js'
import type { MemoryService } from './index.js'

export const MEMORY_PANEL_PATH = '/api/context-memory.panel'
export const MEMORY_RECALL_PATH = '/api/context-memory.recall'
export const MEMORY_REMEMBER_PATH = '/api/context-memory.remember'
export const MEMORY_FORGET_PATH = '/api/context-memory.forget'
export const MEMORY_STATS_PATH = '/api/context-memory.stats'
export const MEMORY_SKILL_PATH = '/api/context-memory.skill'
export const MEMORY_REVIEW_PATH = '/api/context-memory.review'
export const MEMORY_DREAM_PATH = '/api/context-memory.dream'
export const MEMORY_EXPIRY_PATH = '/api/context-memory.expiry'
export const MEMORY_CONFIG_PATH = '/api/context-memory.config'

/** The panel-facing switch set: dotted key, label, effective value, source.
 * Defined in index.ts (single source of truth). */
export type { MemorySwitch } from './index.js'

type NodeHandler = (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>

/** One route on the host web server, as DSH registers it. */
interface WebRouteLike {
  kind: 'exact' | 'prefix'
  path: string
  /** Answers GET and HEAD requests and in-process reads. */
  resource?: (request: Request, peer?: unknown) => Promise<Response>
  /** Owns the full response lifecycle; the only way a POST route can read its body. */
  handler?: NodeHandler
  /** Defaults to required in the host; stated here because every route is UI-facing. */
  auth?: 'anonymous' | 'required' | 'deny'
}

interface WebServerLike {
  /** Returns the route's disposer. */
  register(route: WebRouteLike): () => void
  /** The host's exact-route table; consulted so registration stays idempotent. */
  exact?: Map<string, unknown>
}

const NO_STORE = { 'cache-control': 'no-store' }

/** Adapt a Fetch-style responder to the node lifecycle a POST route needs. */
function nodeHandler(run: (request: Request) => Promise<Response>): NodeHandler {
  return (req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers.set(key, value)
        else if (Array.isArray(value)) headers.set(key, value.join(', '))
      }
      const method = req.method ?? 'GET'
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
      const request = new Request(url, {
        method,
        headers,
        ...(body === undefined || method === 'GET' || method === 'HEAD' ? {} : { body: new Uint8Array(body) }),
      })
      const response = await run(request)
      res.statusCode = response.status
      response.headers.forEach((value, key) => res.setHeader(key, value))
      res.end(Buffer.from(await response.arrayBuffer()))
    })().catch((error: unknown) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.setHeader('content-type', 'application/json')
      }
      res.end(JSON.stringify({ error: (error as Error).message }))
    })
  }
}

export function registerMemoryRoutes(
  ctx: Context,
  service: MemoryService,
  report?: (note: string) => void,
): void {
  // DSH 0.3.0-rc.4 replaced `connection.fetch.register()` with
  // `webServer.register()`. The old call threw, and because registration ran
  // inside a deferred inject nothing ever reported the missing routes: every
  // panel route answered 404 while the rest of the plugin looked healthy.
  //
  // The instance is read through reflect.get, which answers before inject
  // (reading ctx.webServer directly throws then), and reflect.props is only a
  // list of type declarations, not of mounted services.
  const reflect = (ctx as unknown as { reflect?: { get(n: string, strict?: boolean): unknown } }).reflect
  const webServer = reflect?.get?.('webServer', false) as WebServerLike | undefined
  if (webServer === undefined || typeof webServer.register !== 'function') {
    report?.('routes: webServer instance absent; no panel routes registered')
    return
  }
  {
    // The host keys exact routes by path and refuses a second registration for
    // one, while this apply can run more than once per activation. Reading the
    // host's own table keeps registration idempotent.
    const taken = (path: string): boolean =>
      (webServer.exact as Map<string, unknown> | undefined)?.has?.(path) === true
    const add = (route: WebRouteLike): (() => void) =>
      taken(route.path) ? () => {} : webServer.register(route)

    // Registrations are effects owned by the injecting scope: teardown of this
    // scope removes them, matching how the host composes plugin routes.
    ctx.effect(() => {
      const disposers = [
        add({
          kind: 'exact',
          path: MEMORY_PANEL_PATH,
          auth: 'required',
          resource: async (request: Request) => {
            // The store switcher: ?store=<slug> pins the panel on that store
            // for this host process; omitting it reverts to session-cwd
            // resolution. The list itself stays in the payload either way.
            const slug = new URL(request.url).searchParams.get('store')
            if (slug !== null) service.selectStore(slug)
            return Response.json(await service.panel(), { headers: NO_STORE })
          },
        }),

        // One path holds one route in the host's table, so GET and POST share it.
        add({
          kind: 'exact',
          path: MEMORY_CONFIG_PATH,
          auth: 'required',
          handler: nodeHandler(async (request: Request) => {
            if (request.method === 'GET') return Response.json(service.configSwitches(), { headers: NO_STORE })
            let body: { key?: string; value?: boolean }
            try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
            const key = body.key
            const value = body.value
            if (typeof key !== 'string' || !MEMORY_SWITCHES.some((s) => s.key === key)) {
              return Response.json({ error: 'unknown switch' }, { status: 400 })
            }
            if (typeof value !== 'boolean') return Response.json({ error: 'value must be boolean' }, { status: 400 })
            writeMemoryConfigSwitch(key, value)
            return Response.json(service.configSwitches(), { headers: NO_STORE })
          }),
        }),

        add({
          kind: 'exact',
          path: MEMORY_STATS_PATH,
          auth: 'required',
          resource: async () => Response.json(service.stats(), { headers: NO_STORE }),
        }),

        // Procedural memory: GET reads one skill in full for the panel's
        // viewer; POST { category, name } deletes it (the panel's trash action).
        add({
          kind: 'exact',
          path: MEMORY_SKILL_PATH,
          auth: 'required',
          handler: nodeHandler(async (request: Request) => {
            if (request.method === 'GET') {
              const url = new URL(request.url)
              const category = url.searchParams.get('category') ?? ''
              const name = url.searchParams.get('name') ?? ''
              const skill = service.readSkill(category, name)
              if (skill === undefined) return Response.json({ error: 'not found' }, { status: 404 })
              return Response.json(skill, { headers: NO_STORE })
            }
            let body: { category?: string; name?: string }
            try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
            if (body.category === undefined || body.category.length === 0 || body.name === undefined || body.name.length === 0) {
              return Response.json({ error: 'missing category or name' }, { status: 400 })
            }
            return service.deleteSkill(body.category, body.name)
              ? Response.json({ ok: true })
              : Response.json({ error: 'not found' }, { status: 404 })
          }),
        }),

        // Manual skill distillation: the panel's button counterpart of DevEco's
        // /auto-skill slash command. Runs the same reviewSkillsNow the
        // skill-review-trigger tool runs, so both entries share one path.
        add({
          kind: 'exact',
          path: MEMORY_REVIEW_PATH,
          auth: 'required',
          handler: nodeHandler(async () => Response.json(await service.reviewSkillsNow(), { headers: NO_STORE })),
        }),

        add({
          kind: 'exact',
          path: MEMORY_RECALL_PATH,
          auth: 'required',
          resource: async (request: Request) => {
            const url = new URL(request.url)
            const query = url.searchParams.get('q') ?? ''
            const limit = Number(url.searchParams.get('limit') ?? '10')
            return Response.json({ hits: await service.recall(query, limit) }, { headers: NO_STORE })
          },
        }),

        add({
          kind: 'exact',
          path: MEMORY_REMEMBER_PATH,
          auth: 'required',
          handler: nodeHandler(async (request: Request) => {
            let body: { name?: string; description?: string; type?: string; content?: string; pin?: boolean; ttl?: number }
            try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
            if (body.content === undefined || body.content.trim().length === 0) {
              return Response.json({ error: 'missing content' }, { status: 400 })
            }
            try {
              return Response.json(service.remember({
                content: body.content,
                ...(body.name === undefined ? {} : { name: body.name }),
                ...(body.description === undefined ? {} : { description: body.description }),
                ...(body.type === 'user' || body.type === 'feedback' || body.type === 'project' || body.type === 'reference' ? { type: body.type } : {}),
                ...(body.pin === undefined ? {} : { pin: body.pin }),
                ...(body.ttl === undefined ? {} : { ttl: body.ttl }),
                source: 'user',
              }))
            } catch (error) {
              return Response.json({ error: (error as Error).message }, { status: 422 })
            }
          }),
        }),

        add({
          kind: 'exact',
          path: MEMORY_FORGET_PATH,
          auth: 'required',
          handler: nodeHandler(async (request: Request) => {
            let body: { name?: string }
            try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
            if (body.name === undefined || body.name.length === 0) return Response.json({ error: 'missing name' }, { status: 400 })
            const ok = service.forget(body.name)
            return ok ? Response.json({ ok: true }) : Response.json({ error: 'not found' }, { status: 404 })
          }),
        }),

        add({
          kind: 'exact',
          path: MEMORY_DREAM_PATH,
          auth: 'required',
          handler: nodeHandler(async (request: Request) => {
            let body: { force?: boolean } = {}
            try { body = await request.json() as typeof body } catch { /* empty body is fine */ }
            return Response.json(await service.dreamNow(body.force === true), { headers: NO_STORE })
          }),
        }),

        add({
          kind: 'exact',
          path: MEMORY_EXPIRY_PATH,
          auth: 'required',
          handler: nodeHandler(async (request: Request) => {
            let body: { action?: string }
            try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
            if (body.action === 'approve') return Response.json({ deleted: service.approveExpiry() })
            if (body.action === 'reject') return Response.json({ ok: service.rejectExpiry() })
            return Response.json({ error: 'action must be approve or reject' }, { status: 400 })
          }),
        }),
      ]
      report?.(`routes: registered ${disposers.length} webServer routes`)
      return () => { for (const dispose of disposers) dispose() }
    }, 'context-memory: webServer routes')
  }
}
