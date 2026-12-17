/**
 * Host routes for the panel and CLI bridge.
 *
 * Registered on the host's web connection when one exists; a headless host
 * simply skips registration and every other part keeps working.
 *
 * @module context-memory/routes
 */

import type { Context } from '@deepseek-ai/cordis'

import type { MemoryService } from './index.js'

export const MEMORY_PANEL_PATH = '/api/context-memory.panel'
export const MEMORY_RECALL_PATH = '/api/context-memory.recall'
export const MEMORY_REMEMBER_PATH = '/api/context-memory.remember'
export const MEMORY_FORGET_PATH = '/api/context-memory.forget'
export const MEMORY_STATS_PATH = '/api/context-memory.stats'
export const MEMORY_DREAM_PATH = '/api/context-memory.dream'
export const MEMORY_EXPIRY_PATH = '/api/context-memory.expiry'

interface FetchRegistrar {
  fetch: {
    register(route: {
      path: string
      methods: readonly string[]
      requestBody: string
      fetch: (request: Request) => Promise<Response>
    }): void
  }
}

const NO_STORE = { 'cache-control': 'no-store' }

export function registerMemoryRoutes(ctx: Context, service: MemoryService): void {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = (connectionCtx as unknown as { connection: FetchRegistrar }).connection

    connection.fetch.register({
      path: MEMORY_PANEL_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => Response.json(await service.panel(), { headers: NO_STORE }),
    })

    connection.fetch.register({
      path: MEMORY_STATS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => Response.json(service.stats(), { headers: NO_STORE }),
    })

    connection.fetch.register({
      path: MEMORY_RECALL_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        const url = new URL(request.url)
        const query = url.searchParams.get('q') ?? ''
        const limit = Number(url.searchParams.get('limit') ?? '10')
        return Response.json({ hits: await service.recall(query, limit) }, { headers: NO_STORE })
      },
    })

    connection.fetch.register({
      path: MEMORY_REMEMBER_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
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
      },
    })

    connection.fetch.register({
      path: MEMORY_FORGET_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        let body: { name?: string }
        try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
        if (body.name === undefined || body.name.length === 0) return Response.json({ error: 'missing name' }, { status: 400 })
        const ok = service.forget(body.name)
        return ok ? Response.json({ ok: true }) : Response.json({ error: 'not found' }, { status: 404 })
      },
    })

    connection.fetch.register({
      path: MEMORY_DREAM_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        let body: { force?: boolean } = {}
        try { body = await request.json() as typeof body } catch { /* empty body is fine */ }
        return Response.json(await service.dreamNow(body.force === true), { headers: NO_STORE })
      },
    })

    connection.fetch.register({
      path: MEMORY_EXPIRY_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        let body: { action?: string }
        try { body = await request.json() as typeof body } catch { return Response.json({ error: 'invalid JSON' }, { status: 400 }) }
        if (body.action === 'approve') return Response.json({ deleted: service.approveExpiry() })
        if (body.action === 'reject') return Response.json({ ok: service.rejectExpiry() })
        return Response.json({ error: 'action must be approve or reject' }, { status: 400 })
      },
    })
  })
}
