import type { Difficulty, Room, RoomStatus, RoomSummary } from '../shared/types'

const schema = [
  `CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    user_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    thm_url TEXT NOT NULL DEFAULT '',
    target_ip TEXT NOT NULL DEFAULT '',
    difficulty TEXT NOT NULL DEFAULT 'easy',
    status TEXT NOT NULL DEFAULT 'in_progress',
    body TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS rooms_owner_updated ON rooms(user_sub, updated_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    user_sub TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS attachments_room ON attachments(room_id)`,
  // One GitHub destination per account. The token stays on this machine.
  `CREATE TABLE IF NOT EXISTS github_settings (
    user_sub TEXT PRIMARY KEY,
    repo TEXT NOT NULL,
    token TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
]

const ready = new WeakMap<D1Database, Promise<void>>()
export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = db
      .batch(schema.map((sql) => db.prepare(sql)))
      .then(() => undefined)
      .catch((error) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, pending)
  }
  return pending
}

export type RoomRow = {
  id: string
  name: string
  thm_url: string
  target_ip: string
  difficulty: string
  status: string
  body: string
  created_at: number
  updated_at: number
}

const difficulties: Difficulty[] = ['easy', 'medium', 'hard', 'insane']
const statuses: RoomStatus[] = ['in_progress', 'complete']

export const mapRoom = (row: RoomRow): Room => ({
  id: row.id,
  name: row.name,
  thmUrl: row.thm_url,
  targetIp: row.target_ip,
  difficulty: difficulties.includes(row.difficulty as Difficulty)
    ? (row.difficulty as Difficulty)
    : 'easy',
  status: statuses.includes(row.status as RoomStatus)
    ? (row.status as RoomStatus)
    : 'in_progress',
  updatedAt: row.updated_at,
  body: row.body,
  createdAt: row.created_at,
})
export const mapSummary = (row: RoomRow): RoomSummary => ({
  id: row.id,
  name: row.name,
  targetIp: row.target_ip,
  difficulty: difficulties.includes(row.difficulty as Difficulty)
    ? (row.difficulty as Difficulty)
    : 'easy',
  status: statuses.includes(row.status as RoomStatus)
    ? (row.status as RoomStatus)
    : 'in_progress',
  updatedAt: row.updated_at,
})
