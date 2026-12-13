import { isSameOriginRequest } from '@freebuff/auth'
import type { FreebuffUser } from '@freebuff/auth'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { appOrigin, currentUser, isLocalPreview, type Env } from './auth'
import {
  ensureSchema,
  mapRoom,
  mapSummary,
  type RoomRow,
} from './db'
import { GitHubError, publishRoom, repoInfo, validRepo } from './github'
import type { Difficulty, RoomStatus } from '../shared/types'

type AppContext = {
  Bindings: Env
  Variables: { user: FreebuffUser; db: D1Database }
}
type Authenticate = (request: Request, env: Env) => Promise<FreebuffUser | null>

const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard', 'insane']
const STATUSES: RoomStatus[] = ['in_progress', 'complete']
const LIMITS = {
  name: 120,
  url: 500,
  ip: 64,
  body: 60_000,
  attachment: 5_600_000,
}

const NOTE_BYTES = 256 * 1024
const UPLOAD_BYTES = 6 * 1024 * 1024
const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

/** A rejected request body; reported to the client as 400. */
class Invalid extends Error {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Invalid('Send an object describing the room.')
  return value as Record<string, unknown>
}

function str(
  value: unknown,
  max: number,
  label: string,
  trim = true,
): string {
  if (typeof value !== 'string') throw new Invalid(`${label} must be text.`)
  if (value.length > max)
    throw new Invalid(`${label} is longer than ${max} characters.`)
  return trim ? value.trim() : value
}

function oneOf<T extends string>(
  value: unknown,
  allowed: T[],
  label: string,
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T))
    throw new Invalid(`${label} must be one of ${allowed.join(', ')}.`)
  return value as T
}

function entryId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]{6,64}$/.test(value))
    throw new Invalid('An entry has an invalid id.')
  return value
}

async function loadRoom(
  db: D1Database,
  owner: string,
  roomId: string,
) {
  const row = await db
    .prepare(
      'SELECT id, name, thm_url, target_ip, difficulty, status, body, created_at, updated_at FROM rooms WHERE id = ? AND user_sub = ?',
    )
    .bind(roomId, owner)
    .first<RoomRow>()
  if (!row) return null
  return mapRoom(row)
}

/** Tests inject identities; production always uses the Freebuff SDK. */
export function createApp(authenticate: Authenticate = currentUser) {
  const app = new Hono<AppContext>()
  app.get('/api/health', (c) => c.json({ ok: true }))
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: UPLOAD_BYTES,
      onError: (c) =>
        c.json(
          { error: 'That upload is too large. Keep screenshots under 4 MB.' },
          413,
        ),
    }),
  )
  app.get('/api/session', async (c) =>
    c.json({
      user: await authenticate(c.req.raw, c.env),
      mode: isLocalPreview(c.req.raw, c.env)
        ? 'local'
        : c.env.FREEBUFF_CLIENT_ID && c.env.APP_ORIGIN
          ? 'freebuff'
          : 'setup',
      database: Boolean(c.env.DB),
    }),
  )

  // Every room request needs a session, then a same-origin check for writes,
  // then the database. Ownership is applied per query by the user's sub.
  const guard: MiddlewareHandler<AppContext> = async (c, next) => {
    const user = await authenticate(c.req.raw, c.env)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (!['GET', 'HEAD'].includes(c.req.method)) {
      const origin = appOrigin(c.req.raw, c.env)
      if (!origin || !isSameOriginRequest(c.req.raw, origin))
        return c.json({ error: 'Cross-origin request refused.' }, 403)
      // Screenshot uploads are the only large bodies this app accepts.
      if (
        !c.req.path.endsWith('/attachments') &&
        Number(c.req.header('content-length') ?? 0) > NOTE_BYTES
      )
        return c.json(
          { error: 'That note is too large to save. Trim it down a little.' },
          413,
        )
    }
    if (!c.env.DB)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await ensureSchema(c.env.DB)
    c.set('user', user)
    c.set('db', c.env.DB)
    await next()
  }
  app.use('/api/rooms', guard)
  app.use('/api/rooms/*', guard)
  app.use('/api/attachments/*', guard)
  app.use('/api/github', guard)

  app.get('/api/rooms', async (c) => {
    const result = await c
      .get('db')
      .prepare(
        `SELECT r.id, r.name, r.difficulty, r.status, r.target_ip, r.updated_at
        FROM rooms r WHERE r.user_sub = ?
        ORDER BY r.updated_at DESC, r.id DESC LIMIT 200`,
      )
      .bind(c.get('user').sub)
      .all<RoomRow>()
    return c.json({ rooms: result.results.map(mapSummary) })
  })

  app.get('/api/rooms/:id', async (c) => {
    const room = await loadRoom(
      c.get('db'),
      c.get('user').sub,
      c.req.param('id'),
    )
    return room ? c.json({ room }) : c.json({ error: 'Room not found.' }, 404)
  })

  app.post('/api/rooms', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    try {
      const input = record(raw)
      const name = str(input.name ?? '', LIMITS.name, 'Room name') || 'Untitled room'
      const thmUrl = str(input.thmUrl ?? '', LIMITS.url, 'Room link')
      const targetIp = str(input.targetIp ?? '', LIMITS.ip, 'Target IP')
      const difficulty =
        input.difficulty === undefined
          ? 'easy'
          : oneOf(input.difficulty, DIFFICULTIES, 'Difficulty')
      const status =
        input.status === undefined
          ? 'in_progress'
          : oneOf(input.status, STATUSES, 'Status')
      const note = str(input.body ?? '', LIMITS.body, 'Room notes', false)
      const id = crypto.randomUUID()
      const now = Date.now()
      const db = c.get('db')
      const owner = c.get('user').sub
      await db
        .prepare(
          'INSERT INTO rooms (id, user_sub, name, thm_url, target_ip, difficulty, status, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(id, owner, name, thmUrl, targetIp, difficulty, status, note, now, now)
        .run()
      const room = await loadRoom(db, owner, id)
      return c.json({ room }, 201)
    } catch (error) {
      if (error instanceof Invalid) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  app.patch('/api/rooms/:id', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    const db = c.get('db')
    const owner = c.get('user').sub
    const roomId = c.req.param('id')
    try {
      const input = record(raw)
      const current = await db
        .prepare(
          'SELECT id, name, thm_url, target_ip, difficulty, status, body, created_at, updated_at FROM rooms WHERE id = ? AND user_sub = ?',
        )
        .bind(roomId, owner)
        .first<RoomRow>()
      if (!current) return c.json({ error: 'Room not found.' }, 404)
      const name =
        input.name === undefined
          ? current.name
          : str(input.name, LIMITS.name, 'Room name') || 'Untitled room'
      const thmUrl =
        input.thmUrl === undefined
          ? current.thm_url
          : str(input.thmUrl, LIMITS.url, 'Room link')
      const targetIp =
        input.targetIp === undefined
          ? current.target_ip
          : str(input.targetIp, LIMITS.ip, 'Target IP')
      const difficulty =
        input.difficulty === undefined
          ? (current.difficulty as Difficulty)
          : oneOf(input.difficulty, DIFFICULTIES, 'Difficulty')
      const status =
        input.status === undefined
          ? (current.status as RoomStatus)
          : oneOf(input.status, STATUSES, 'Status')
      const note =
        input.body === undefined
          ? current.body
          : str(input.body, LIMITS.body, 'Room notes', false)
      const now = Date.now()
      await db
        .prepare(
          'UPDATE rooms SET name = ?, thm_url = ?, target_ip = ?, difficulty = ?, status = ?, body = ?, updated_at = ? WHERE id = ? AND user_sub = ?',
        )
        .bind(
          name,
          thmUrl,
          targetIp,
          difficulty,
          status,
          note,
          now,
          roomId,
          owner,
        )
        .run()
      return c.json({ room: await loadRoom(db, owner, roomId) })
    } catch (error) {
      if (error instanceof Invalid) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  app.delete('/api/rooms/:id', async (c) => {
    const db = c.get('db')
    const roomId = c.req.param('id')
    const removed = await db
      .prepare('DELETE FROM rooms WHERE id = ? AND user_sub = ? RETURNING id')
      .bind(roomId, c.get('user').sub)
      .first<{ id: string }>()
    if (!removed) return c.json({ error: 'Room not found.' }, 404)
    await db
      .prepare('DELETE FROM attachments WHERE room_id = ?')
      .bind(roomId)
      .run()
    return c.json({ ok: true })
  })

  // Screenshots are stored beside the room and served back to its owner only.
  app.post('/api/rooms/:id/attachments', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const roomId = c.req.param('id')
    const owned = await db
      .prepare('SELECT id FROM rooms WHERE id = ? AND user_sub = ?')
      .bind(roomId, owner)
      .first<{ id: string }>()
    if (!owned) return c.json({ error: 'Room not found.' }, 404)
    const raw: unknown = await c.req.json().catch(() => null)
    try {
      const input = record(raw)
      const mime = str(input.mime ?? '', 60, 'Image type')
      if (!IMAGE_TYPES.has(mime))
        throw new Invalid('Paste a PNG, JPEG, WebP or GIF image.')
      const data = str(input.data ?? '', LIMITS.attachment, 'An image', false)
      if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
        throw new Invalid('That image could not be read.')
      const id = crypto.randomUUID()
      await db
        .prepare(
          'INSERT INTO attachments (id, room_id, user_sub, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          id,
          roomId,
          owner,
          mime,
          Math.floor((data.length * 3) / 4),
          data,
          Date.now(),
        )
        .run()
      return c.json({ id, url: `/api/attachments/${id}` }, 201)
    } catch (error) {
      if (error instanceof Invalid) return c.json({ error: error.message }, 400)
      throw error
    }
  })

  app.get('/api/attachments/:id', async (c) => {
    const row = await c
      .get('db')
      .prepare(
        `SELECT a.mime, a.data FROM attachments a
         JOIN rooms r ON r.id = a.room_id
         WHERE a.id = ? AND r.user_sub = ?`,
      )
      .bind(c.req.param('id'), c.get('user').sub)
      .first<{ mime: string; data: string }>()
    if (!row) return c.json({ error: 'Image not found.' }, 404)
    const binary = atob(row.data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++)
      bytes[index] = binary.charCodeAt(index)
    return new Response(bytes.buffer as ArrayBuffer, {
      headers: {
        'Content-Type': row.mime,
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })

  // Where notes are uploaded. The token is write-only: it never leaves the server.
  app.get('/api/github', async (c) => {
    const row = await c
      .get('db')
      .prepare('SELECT repo FROM github_settings WHERE user_sub = ?')
      .bind(c.get('user').sub)
      .first<{ repo: string }>()
    return c.json({ configured: Boolean(row), repo: row?.repo ?? '' })
  })

  app.put('/api/github', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null)
    try {
      const input = record(raw)
      const token = str(input.token ?? '', 255, 'GitHub token')
      const repo = str(input.repo ?? '', 140, 'Repository')
      if (!token) throw new Invalid('Paste a GitHub token.')
      if (!validRepo(repo))
        throw new Invalid('Use owner/repository, for example you/my-notes.')
      // GitHub is the authority: a token that cannot reach the repo is refused.
      const info = await repoInfo(token, repo)
      await c
        .get('db')
        .prepare(
          `INSERT INTO github_settings (user_sub, repo, token, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(user_sub) DO UPDATE SET repo = excluded.repo,
             token = excluded.token, updated_at = excluded.updated_at`,
        )
        .bind(c.get('user').sub, info.fullName, token, Date.now())
        .run()
      return c.json({
        configured: true,
        repo: info.fullName,
        url: info.htmlUrl,
      })
    } catch (error) {
      if (error instanceof Invalid) return c.json({ error: error.message }, 400)
      if (error instanceof GitHubError)
        return c.json({ error: error.message }, error.status)
      throw error
    }
  })

  app.post('/api/rooms/:id/publish', async (c) => {
    const db = c.get('db')
    const owner = c.get('user').sub
    const room = await loadRoom(db, owner, c.req.param('id'))
    if (!room) return c.json({ error: 'Room not found.' }, 404)
    const settings = await db
      .prepare('SELECT repo, token FROM github_settings WHERE user_sub = ?')
      .bind(owner)
      .first<{ repo: string; token: string }>()
    if (!settings)
      return c.json(
        { error: 'Connect a GitHub repository first.', needsGithub: true },
        409,
      )
    const attachments = await db
      .prepare(
        'SELECT id, mime, data FROM attachments WHERE room_id = ? AND user_sub = ?',
      )
      .bind(room.id, owner)
      .all<{ id: string; mime: string; data: string }>()
    try {
      const result = await publishRoom({
        token: settings.token,
        repo: settings.repo,
        room,
        attachments: attachments.results,
      })
      return c.json({ ...result, repo: settings.repo })
    } catch (error) {
      if (error instanceof GitHubError)
        return c.json({ error: error.message }, error.status)
      throw error
    }
  })

  app.notFound((c) =>
    c.req.path === '/api' || c.req.path.startsWith('/api/')
      ? c.json({ error: 'Endpoint not found.' }, 404)
      : c.env.ASSETS.fetch(c.req.raw),
  )
  app.onError((_error, c) =>
    c.json({ error: 'Something went wrong. Please try again.' }, 500),
  )
  return app
}
