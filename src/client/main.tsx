import { useEffect, useMemo, useRef, useState } from 'react'
import type { ClipboardEvent, FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type {
  Difficulty,
  GitHubLink,
  PublishResult,
  Room,
  RoomStatus,
  RoomSummary,
  Session,
} from '../shared/types'
import { Markdown } from './markdown'
import './style.css'

const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard', 'insane']
const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
  insane: 'Insane',
}
const DIFFICULTY_LEVEL: Record<Difficulty, number> = {
  easy: 1,
  medium: 2,
  hard: 3,
  insane: 4,
}

type Template = { id: string; name: string; blurb: string; body: string }

type InstallPrompt = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const runningAsApp = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  window.matchMedia('(display-mode: fullscreen)').matches

const TEMPLATES: Template[] = [
  {
    id: 'boot2root',
    name: 'Boot2root',
    blurb: 'Recon, enumeration, foothold, privilege escalation.',
    body: '## Recon\n\n## Enumeration\n\n## Foothold\n\n## Privilege escalation\n\n## Takeaways\n',
  },
  {
    id: 'web',
    name: 'Web app',
    blurb: 'Recon, enumeration, exploitation, flags.',
    body: '## Recon\n\n## Enumeration\n\n## Exploitation\n\n## Flags\n\n## Takeaways\n',
  },
  {
    id: 'ad',
    name: 'Active Directory',
    blurb: 'Credentials, domain enumeration, lateral movement.',
    body: '## Scope and credentials\n\n## Initial access\n\n## Domain enumeration\n\n## Lateral movement\n\n## Domain admin\n',
  },
]

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch {
    // A restarted local server can miss the first request; one retry covers it.
    await new Promise((resolve) => setTimeout(resolve, 700))
    try {
      response = await fetch(url, init)
    } catch {
      throw new Error(
        'Cannot reach the notes server. Open the Killchain app shortcut to start it, then retry.',
      )
    }
  }
  const body = (await response.json().catch(() => {
    throw new Error('Could not reach your workspace. Please try again.')
  })) as T & { error?: string }
  if (!response.ok)
    throw new Error(body.error || 'The request failed. Please try again.')
  return body
}

const describe = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback

const SCREENSHOT_EDGE = 1600
const SCREENSHOT_BYTES = 700_000

/** Screenshots are shrunk in the browser so they stay small rows in D1. */
async function shrinkImage(
  file: File,
): Promise<{ blob: Blob; mime: string }> {
  if (file.type === 'image/gif') return { blob: file, mime: file.type }
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(
      1,
      SCREENSHOT_EDGE / Math.max(bitmap.width, bitmap.height),
    )
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    for (const quality of [0.82, 0.62, 0.45]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', quality),
      )
      if (blob && (blob.size <= SCREENSHOT_BYTES || quality === 0.45))
        return { blob, mime: 'image/webp' }
    }
    return { blob: file, mime: file.type }
  } catch {
    return { blob: file, mime: file.type }
  }
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return btoa(binary)
}

async function uploadScreenshot(roomId: string, file: File): Promise<string> {
  const { blob, mime } = await shrinkImage(file)
  const result = await request<{ url: string }>(
    `/api/rooms/${roomId}/attachments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mime, data: await toBase64(blob) }),
    },
  )
  return result.url
}

function summaryOf(room: Room): RoomSummary {
  return {
    id: room.id,
    name: room.name,
    targetIp: room.targetIp,
    difficulty: room.difficulty,
    status: room.status,
    updatedAt: room.updatedAt,
  }
}

function roomLink(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const url = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.toString()
      : null
  } catch {
    return null
  }
}

function Dots({
  difficulty,
  onChange,
}: {
  difficulty: Difficulty
  onChange?: (difficulty: Difficulty) => void
}) {
  return (
    <span className="dots" role="group" aria-label="Difficulty">
      {DIFFICULTIES.map((level) => {
        const on = DIFFICULTY_LEVEL[level] <= DIFFICULTY_LEVEL[difficulty]
        if (!onChange)
          return (
            <span
              key={level}
              className="dot"
              data-on={on}
              aria-hidden="true"
            />
          )
        return (
          <button
            key={level}
            type="button"
            className="dot"
            data-on={on}
            aria-pressed={difficulty === level}
            aria-label={DIFFICULTY_LABEL[level]}
            title={DIFFICULTY_LABEL[level]}
            onClick={() => onChange(level)}
          />
        )
      })}
    </span>
  )
}

function SaveState({ state }: { state: 'idle' | 'saving' | 'saved' | 'error' }) {
  const label =
    state === 'saving'
      ? 'Saving'
      : state === 'saved'
        ? 'Saved'
        : state === 'error'
          ? 'Not saved'
          : 'Up to date'
  return (
    <span className="save" data-state={state} role="status">
      {label}
    </span>
  )
}

function CaseFile({
  room,
  onChange,
  onDelete,
}: {
  room: Room
  onChange: (change: Partial<Room>, delay?: number) => void
  onDelete: () => void
}) {
  const link = roomLink(room.thmUrl)
  return (
    <header className="case-file">
      <input
        className="room-title"
        value={room.name}
        aria-label="Room name"
        placeholder="Room name"
        onChange={(event) => onChange({ name: event.target.value })}
      />
      <div className="meta-row">
        <Dots
          difficulty={room.difficulty}
          onChange={(difficulty) => onChange({ difficulty }, 0)}
        />
        <button
          type="button"
          className="status"
          data-status={room.status}
          onClick={() =>
            onChange(
              {
                status:
                  room.status === 'complete' ? 'in_progress' : 'complete',
              },
              0,
            )
          }
        >
          <span className="status-dot" aria-hidden="true" />
          {room.status === 'complete' ? 'Complete' : 'In progress'}
        </button>
        <label className="field">
          target
          <input
            value={room.targetIp}
            placeholder="10.10.12.34"
            aria-label="Target IP"
            spellCheck={false}
            onChange={(event) => onChange({ targetIp: event.target.value })}
          />
        </label>
        <label className="field">
          link
          <input
            value={room.thmUrl}
            placeholder="tryhackme.com/room/…"
            aria-label="TryHackMe room link"
            spellCheck={false}
            onChange={(event) => onChange({ thmUrl: event.target.value })}
          />
        </label>
        {link && (
          <a className="external" href={link} target="_blank" rel="noreferrer">
            Open on TryHackMe
          </a>
        )}
        <button type="button" className="quiet danger" onClick={onDelete}>
          Delete room
        </button>
      </div>
    </header>
  )
}

function StartRoom({
  onCreate,
  busy,
}: {
  onCreate: (template?: Template) => void
  busy: boolean
}) {
  return (
    <div className="empty">
      <h2>Open a room</h2>
      <p>
        Pick a shape to start from. Everything saves as you type, and only you
        can see it.
      </p>
      <div className="templates">
        {TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            disabled={busy}
            onClick={() => onCreate(template)}
          >
            <strong>{template.name}</strong>
            <span>{template.blurb}</span>
          </button>
        ))}
        <button type="button" disabled={busy} onClick={() => onCreate()}>
          <strong>Blank</strong>
          <span>Just the title, target and your own headings.</span>
        </button>
      </div>
    </div>
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [rooms, setRooms] = useState<RoomSummary[]>([])
  const [room, setRoom] = useState<Room | null>(null)
  const [save, setSave] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [query, setQuery] = useState('')
  const [difficulty, setDifficulty] = useState<Difficulty | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<RoomStatus | 'all'>('all')
  const [preview, setPreview] = useState(false)
  const [railOpen, setRailOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [install, setInstall] = useState<InstallPrompt | null>(null)
  const [installed, setInstalled] = useState(runningAsApp)
  const [github, setGithub] = useState<GitHubLink | null>(null)
  const [publishOpen, setPublishOpen] = useState(false)
  const [publishBusy, setPublishBusy] = useState(false)
  const [publishNote, setPublishNote] = useState<{
    text: string
    url?: string
  } | null>(null)
  const [tokenDraft, setTokenDraft] = useState('')
  const [repoDraft, setRepoDraft] = useState('D1vyanshSingh/Try-Hack-Me-Notes')
  const [attempt, setAttempt] = useState(0)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<Room | null>(null)
  const ticket = useRef(0)
  const active = useRef<string | null>(null)
  const latest = useRef<Room | null>(null)
  latest.current = room

  const enabled = Boolean(session?.user && session.database)

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault()
      setInstall(event as InstallPrompt)
    }
    const onInstalled = () => {
      setInstall(null)
      setInstalled(true)
    }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  async function installApp() {
    if (!install) return
    setInstall(null)
    await install.prompt()
    const choice = await install.userChoice.catch(() => null)
    if (choice?.outcome === 'accepted') setInstalled(true)
  }

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const current = await request<Session>('/api/session')
        if (!live) return
        setSession(current)
        if (current.user && current.database) {
          const result = await request<{ rooms: RoomSummary[] }>('/api/rooms')
          if (!live) return
          setRooms(result.rooms)
          const link = await request<GitHubLink>('/api/github').catch(
            () => null,
          )
          if (!live) return
          if (link) {
            setGithub(link)
            if (link.repo) setRepoDraft(link.repo)
          }
          if (result.rooms[0]) await open(result.rooms[0].id)
        }
      } catch (caught) {
        if (live) setError(describe(caught, 'Could not load your rooms.'))
      } finally {
        if (live) setLoaded(true)
      }
    })()
    return () => {
      live = false
    }
  }, [attempt])

  async function open(id: string) {
    if (pending.current && pending.current.id !== id) {
      const leftover = pending.current
      pending.current = null
      window.clearTimeout(timer.current)
      void persist(leftover)
    }
    active.current = id
    setSave('idle')
    setPreview(false)
    setRailOpen(false)
    setError('')
    try {
      const result = await request<{ room: Room }>(`/api/rooms/${id}`)
      if (active.current !== id) return
      setRoom(result.room)
    } catch (caught) {
      setError(describe(caught, 'Could not open that room.'))
    }
  }

  async function persist(next: Room) {
    const current = ++ticket.current
    if (active.current === next.id) setSave('saving')
    try {
      const result = await request<{ room: Room }>(`/api/rooms/${next.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: next.name,
          thmUrl: next.thmUrl,
          targetIp: next.targetIp,
          difficulty: next.difficulty,
          status: next.status,
          body: next.body,
        }),
      })
      setRooms((previous) =>
        previous.map((summary) =>
          summary.id === result.room.id
            ? summaryOf({ ...result.room })
            : summary,
        ),
      )
      if (active.current === next.id && current === ticket.current)
        setSave('saved')
    } catch (caught) {
      if (active.current === next.id && current === ticket.current) {
        setSave('error')
        setError(describe(caught, 'Could not save this room.'))
      }
    }
  }

  function apply(next: Room, delay = 600) {
    setRoom(next)
    if (pending.current && pending.current.id !== next.id)
      void persist(pending.current)
    pending.current = next
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      pending.current = null
      void persist(next)
    }, delay)
  }

  function change(patch: Partial<Room>, delay = 600) {
    if (!room) return
    apply({ ...room, ...patch }, delay)
  }

  function setBody(body: string, delay = 600) {
    const current = latest.current
    if (!current) return
    const next = { ...current, body }
    latest.current = next
    apply(next, delay)
  }

  async function pasteImages(files: File[], element: HTMLTextAreaElement) {
    const current = latest.current
    if (!current || !files.length) return
    const start = element.selectionStart
    const end = element.selectionEnd
    const marks = files.map(
      (_, index) => `![uploading screenshot ${index + 1}…]()`,
    )
    const body = current.body
    setBody(body.slice(0, start) + marks.join('\n') + body.slice(end), 0)
    for (let index = 0; index < files.length; index++) {
      try {
        const url = await uploadScreenshot(current.id, files[index]!)
        setBody(
          (latest.current?.body ?? '').replace(
            marks[index]!,
            `![screenshot](${url})`,
          ),
          0,
        )
      } catch (caught) {
        setBody((latest.current?.body ?? '').replace(marks[index]!, ''), 0)
        setError(describe(caught, 'Could not upload that screenshot.'))
      }
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (!files.length) return
    event.preventDefault()
    void pasteImages(files, event.currentTarget)
  }

  async function create(template?: Template) {
    if (!enabled || creating) return
    setCreating(true)
    setError('')
    try {
      const result = await request<{ room: Room }>('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: template ? `${template.name} room` : 'Untitled room',
          difficulty: 'easy',
          body: template?.body ?? '',
        }),
      })
      active.current = result.room.id
      setRoom(result.room)
      setRooms((previous) => [summaryOf(result.room), ...previous])
      setPreview(false)
      setRailOpen(false)
      setSave('saved')
    } catch (caught) {
      setError(describe(caught, 'Could not create a room.'))
    } finally {
      setCreating(false)
    }
  }

  async function removeRoom() {
    if (!room) return
    if (!window.confirm(`Delete “${room.name}” and its notes?`)) return
    setError('')
    try {
      await request(`/api/rooms/${room.id}`, { method: 'DELETE' })
      window.clearTimeout(timer.current)
      pending.current = null
      const remaining = rooms.filter((summary) => summary.id !== room.id)
      setRooms(remaining)
      setRoom(null)
      active.current = null
      if (remaining[0]) await open(remaining[0].id)
    } catch (caught) {
      setError(describe(caught, 'Could not delete that room.'))
    }
  }

  async function uploadToGithub() {
    const current = room
    if (!current) return
    setError('')
    setPublishNote(null)
    // Push pending keystrokes first so GitHub gets what is on screen.
    const leftover = pending.current
    if (leftover) {
      pending.current = null
      window.clearTimeout(timer.current)
      await persist(leftover)
    }
    const result = await request<PublishResult>(
      `/api/rooms/${current.id}/publish`,
      { method: 'POST' },
    )
    const shots = result.images
      ? ` and ${result.images} screenshot${result.images === 1 ? '' : 's'}`
      : ''
    setPublishNote({
      text: `Uploaded to ${result.repo}${shots}.`,
      url: result.url,
    })
    setPublishOpen(false)
  }

  async function publish() {
    if (!room || publishBusy) return
    if (!github?.configured) {
      setPublishNote(null)
      setPublishOpen(true)
      return
    }
    setPublishBusy(true)
    try {
      await uploadToGithub()
    } catch (caught) {
      const message = describe(caught, 'Could not upload to GitHub.')
      setPublishNote({ text: message })
      if (/Connect a GitHub repository first/i.test(message))
        setPublishOpen(true)
    } finally {
      setPublishBusy(false)
    }
  }

  async function saveGitHub(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (publishBusy) return
    setPublishBusy(true)
    setError('')
    try {
      const saved = await request<GitHubLink>('/api/github', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: tokenDraft.trim(),
          repo: repoDraft.trim(),
        }),
      })
      setGithub(saved)
      setRepoDraft(saved.repo)
      setTokenDraft('')
      await uploadToGithub()
    } catch (caught) {
      setPublishNote({
        text: describe(caught, 'Could not connect that repository.'),
      })
    } finally {
      setPublishBusy(false)
    }
  }

  const visible = useMemo(() => {
    const search = query.trim().toLowerCase()
    return rooms.filter((summary) => {
      if (difficulty !== 'all' && summary.difficulty !== difficulty) return false
      if (statusFilter !== 'all' && summary.status !== statusFilter) return false
      if (!search) return true
      return (
        summary.name.toLowerCase().includes(search) ||
        summary.targetIp.toLowerCase().includes(search)
      )
    })
  }, [rooms, difficulty, statusFilter, query])

  if (!loaded)
    return (
      <div className="launch">
        <p>Opening your rooms…</p>
      </div>
    )

  if (!session?.user)
    return (
      <div className="gate">
        <div className="gate-card">
          <p className="wordmark">Killchain</p>
          <h1>Room notes, kept in one place.</h1>
          <p>
            Targets and the things worth remembering from each TryHackMe
            room.
          </p>
          {session?.mode === 'freebuff' ? (
            <a className="button" href="/auth/freebuff/signin?returnTo=%2F">
              Sign in with Freebuff
            </a>
          ) : (
            <p className="notice">
              This app is still being set up. Please try again later.
            </p>
          )}
        </div>
      </div>
    )

  if (!session.database)
    return (
      <div className="gate">
        <div className="gate-card">
          <p className="wordmark">Killchain</p>
          <p className="notice">
            The notes database is still being set up. Please try again later.
          </p>
        </div>
      </div>
    )

  return (
    <div className="app">
      <aside className="rail" data-open={railOpen}>
        <div className="rail-head">
          <div>
            <p className="wordmark">Killchain</p>
            <p className="wordmark-sub">tryhackme notes</p>
          </div>
          <button
            type="button"
            className="rail-close quiet"
            aria-label="Close rooms"
            onClick={() => setRailOpen(false)}
          >
            ×
          </button>
        </div>
        <button
          type="button"
          className="new-room"
          disabled={creating}
          onClick={() => void create()}
        >
          <span>New room</span>
          <span aria-hidden="true">+</span>
        </button>
        <label className="search">
          <span className="visually-hidden">Search rooms</span>
          <input
            type="search"
            value={query}
            placeholder="Search rooms or targets"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="filters" role="group" aria-label="Filter by difficulty">
          {(['all', ...DIFFICULTIES] as const).map((level) => (
            <button
              key={level}
              type="button"
              className="chip"
              aria-pressed={difficulty === level}
              onClick={() => setDifficulty(level)}
            >
              {level === 'all' ? 'All' : DIFFICULTY_LABEL[level]}
            </button>
          ))}
        </div>
        <div className="filters" role="group" aria-label="Filter by status">
          {(
            [
              ['all', 'Any status'],
              ['in_progress', 'In progress'],
              ['complete', 'Complete'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="chip"
              aria-pressed={statusFilter === value}
              onClick={() => setStatusFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <ul className="room-list">
          {visible.map((summary) => (
            <li key={summary.id}>
              <button
                type="button"
                className="room-item"
                data-active={summary.id === room?.id}
                onClick={() => void open(summary.id)}
              >
                <span className="room-item-name">{summary.name}</span>
                <span className="room-meta">
                  <Dots difficulty={summary.difficulty} />
                  <span>{summary.targetIp || 'no target'}</span>
                </span>
              </button>
            </li>
          ))}
          {!visible.length && (
            <li className="rail-empty">
              {rooms.length ? 'No rooms match those filters.' : 'No rooms yet.'}
            </li>
          )}
        </ul>
        {install && !installed && (
          <button
            type="button"
            className="install-bar"
            onClick={() => void installApp()}
          >
            <span>Install app</span>
            <span aria-hidden="true">↓</span>
          </button>
        )}
        <div className="rail-foot">
          {github?.configured && (
            <button
              type="button"
              className="quiet"
              title="Change the GitHub token or repository"
              onClick={() => setPublishOpen((open) => !open)}
            >
              GitHub
            </button>
          )}
          {session.mode === 'local' ? (
            <>
              <SaveState state={save} />
              <span className="badge">Local preview</span>
            </>
          ) : (
            <>
              <SaveState state={save} />
              <form method="post" action="/auth/freebuff/signout">
                <button className="quiet">Sign out</button>
              </form>
            </>
          )}
        </div>
      </aside>
      {railOpen && (
        <div className="scrim" onClick={() => setRailOpen(false)} aria-hidden="true" />
      )}

      <div className="workspace">
        <div className="editor">
          <div className="mobile-bar">
            <button
              type="button"
              className="rail-trigger quiet"
              aria-label="Open rooms"
              onClick={() => setRailOpen(true)}
            >
              ☰
            </button>
            <span>{room?.name || 'Killchain'}</span>
          </div>
          {error && (
            <p role="alert" className="error">
              <span>{error}</span>
              <button
                type="button"
                className="error-retry"
                onClick={() => {
                  setError('')
                  setLoaded(false)
                  setAttempt((count) => count + 1)
                }}
              >
                Retry
              </button>
            </p>
          )}
          {room ? (
            <>
              <CaseFile room={room} onChange={change} onDelete={() => void removeRoom()} />
              <div className="toolbar">
                <div className="seg" role="group" aria-label="Note view">
                  <button
                    type="button"
                    aria-pressed={!preview}
                    onClick={() => setPreview(false)}
                  >
                    Notes
                  </button>
                  <button
                    type="button"
                    aria-pressed={preview}
                    onClick={() => setPreview(true)}
                  >
                    Preview
                  </button>
                </div>
                <div className="toolbar-actions">
                  <span className="paste-hint">
                    Ctrl+V pastes a screenshot
                  </span>
                  <button
                    type="button"
                    className="publish-button"
                    disabled={publishBusy}
                    onClick={() => void publish()}
                  >
                    {publishBusy ? 'Uploading…' : 'Publish to GitHub'}
                  </button>
                </div>
              </div>
              {publishOpen && (
                <form
                  className="publish-panel"
                  onSubmit={(event) => void saveGitHub(event)}
                >
                  <p className="publish-lead">
                    Upload this room to GitHub. Paste a token with{' '}
                    <strong>Contents: read and write</strong> on the repository —
                    it is kept on this machine and never shown again.
                  </p>
                  <label className="publish-field">
                    Token
                    <input
                      type="password"
                      value={tokenDraft}
                      placeholder="ghp_…"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setTokenDraft(event.target.value)}
                    />
                  </label>
                  <label className="publish-field">
                    Repository
                    <input
                      value={repoDraft}
                      placeholder="you/my-notes"
                      spellCheck={false}
                      onChange={(event) => setRepoDraft(event.target.value)}
                    />
                  </label>
                  <div className="publish-actions">
                    <button
                      type="submit"
                      className="button"
                      disabled={publishBusy || !tokenDraft.trim()}
                    >
                      {publishBusy ? 'Uploading…' : 'Save and publish'}
                    </button>
                    <a
                      className="external"
                      href="https://github.com/settings/tokens/new?scopes=repo&description=Killchain%20notes"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Create a token
                    </a>
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => setPublishOpen(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {publishNote && (
                <p className="publish-note" role="status">
                  <span>{publishNote.text}</span>
                  {publishNote.url && (
                    <a
                      className="external"
                      href={publishNote.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open on GitHub
                    </a>
                  )}
                </p>
              )}
              {preview ? (
                <div className="preview">
                  <Markdown text={room.body} />
                </div>
              ) : (
                <textarea
                  className="body-editor"
                  value={room.body}
                  aria-label="Room notes"
                  spellCheck={false}
                  placeholder={'## Recon\n\nWhat did the scans show?'}
                  onChange={(event) => setBody(event.target.value)}
                  onPaste={onPaste}
                />
              )}
            </>
          ) : (
            <StartRoom onCreate={(template) => void create(template)} busy={creating} />
          )}
        </div>

      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // Offline launch is a bonus; the app still works online.
    })
  })
}
