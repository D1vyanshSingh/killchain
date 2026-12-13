import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Miniflare } from 'miniflare'
import { createApp } from '../src/worker/app'
import { currentUser, type Env } from '../src/worker/auth'

const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: 'test-db',
        compatibilityDate: '2026-11-11',
        manifest: {
          mainModule: 'index.js',
          modules: {
            'index.js': {
              type: 'esm',
              contents:
                'export default { fetch() { return new Response("test") } }',
            },
          },
        },
        env: { DB: { type: 'd1', name: 'rooms-test' } },
      },
    },
  ],
  port: 0,
})
let env: Env
beforeAll(async () => {
  const db = await runtime.getD1Database('DB')
  env = {
    DB: db as unknown as D1Database,
    APP_ORIGIN: 'https://app.example.test',
    ASSETS: {
      fetch: async () => new Response('public page'),
    } as unknown as Fetcher,
  }
}, 20_000)
afterAll(() => runtime.dispose())

// This identity seam exists only in the app factory. The Worker entrypoint
// never reads these test headers and always calls the real auth SDK.
const app = createApp(async (request) => {
  const sub = request.headers.get('test-user')
  return sub ? { sub } : null
})
const call = (
  path: string,
  user?: string,
  method = 'GET',
  body?: unknown,
  origin = env.APP_ORIGIN!,
) =>
  app.request(
    `https://app.example.test${path}`,
    {
      method,
      headers: {
        ...(user ? { 'test-user': user } : {}),
        Origin: origin,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )

const room = (overrides: Record<string, unknown> = {}) => ({
  name: 'Blue',
  difficulty: 'medium',
  targetIp: '10.10.12.34',
  body: '## Recon\n\nnmap first.',
  ...overrides,
})

test('unauthenticated room routes refuse access and public assets remain public', async () => {
  for (const [path, method] of [
    ['/api/rooms', 'GET'],
    ['/api/rooms', 'POST'],
    ['/api/rooms/absent', 'GET'],
    ['/api/rooms/absent', 'PATCH'],
    ['/api/rooms/absent', 'DELETE'],
  ]) {
    const response = await call(path!, undefined, method)
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect(await (await call('/')).text()).toBe('public page')
  expect((await call('/api/health')).status).toBe(200)
})

test('a room round-trips and stays with its owner', async () => {
  const created = await call('/api/rooms', 'alice', 'POST', room())
  expect(created.status).toBe(201)
  const { room: saved } = (await created.json()) as {
    room: { id: string; name: string; difficulty: string; body: string }
  }
  expect(saved.name).toBe('Blue')
  expect(saved.difficulty).toBe('medium')
  expect(saved.body).toBe('## Recon\n\nnmap first.')

  const list = (await (await call('/api/rooms', 'alice')).json()) as {
    rooms: { id: string; name: string }[]
  }
  expect(list.rooms).toHaveLength(1)
  expect(list.rooms[0]).toMatchObject({ id: saved.id, name: 'Blue' })
  expect(
    ((await (await call('/api/rooms', 'bob')).json()) as { rooms: unknown[] })
      .rooms,
  ).toHaveLength(0)

  expect((await call(`/api/rooms/${saved.id}`, 'bob')).status).toBe(404)
  expect(
    (await call(`/api/rooms/${saved.id}`, 'bob', 'DELETE')).status,
  ).toBe(404)

  const patched = await call(`/api/rooms/${saved.id}`, 'alice', 'PATCH', {
    status: 'complete',
  })
  expect(patched.status).toBe(200)
  const after = (await patched.json()) as { room: { status: string } }
  expect(after.room.status).toBe('complete')

  expect((await call(`/api/rooms/${saved.id}`, 'alice', 'DELETE')).status).toBe(
    200,
  )
  expect((await call(`/api/rooms/${saved.id}`, 'alice')).status).toBe(404)
})

test('rejects foreign origins, spoofed owners, malformed input and oversized notes', async () => {
  expect(
    (
      await call(
        '/api/rooms',
        'alice',
        'POST',
        room(),
        'https://foreign.example',
      )
    ).status,
  ).toBe(403)
  expect(
    (
      await app.request(
        'https://app.example.test/api/rooms',
        { method: 'POST', headers: { 'test-user': 'alice' } },
        env,
      )
    ).status,
  ).toBe(403)

  for (const body of [
    { name: 'Room', difficulty: 'nightmare' },
    { name: 'Room', status: 'done' },
    { name: 'x'.repeat(121) },
    { name: 'Room', owner_sub: 'bob' },
    [],
    null,
  ]) {
    expect((await call('/api/rooms', 'alice', 'POST', body)).status).toBe(400)
  }

  expect(
    (
      await call('/api/rooms', 'alice', 'POST', {
        name: 'Huge',
        body: 'x'.repeat(300_000),
      })
    ).status,
  ).toBe(413)
})

test('missing database reports setup and local preview identity never activates on hosted origins', async () => {
  const noDb = await app.request(
    'https://app.example.test/api/rooms',
    { headers: { 'test-user': 'alice' } },
    { ...env, DB: undefined },
  )
  expect(noDb.status).toBe(503)
  expect(
    await currentUser(new Request('https://app.example.test/'), {} as Env),
  ).toBeNull()
  expect(
    await currentUser(new Request('http://localhost:5000/'), {
      APP_ORIGIN: 'https://app.example.test',
    } as Env),
  ).toBeNull()
  expect(
    await currentUser(new Request('http://localhost:5000/'), {} as Env),
  ).toMatchObject({ sub: 'local-preview' })
})
