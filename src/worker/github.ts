import type { Room } from '../shared/types'

const API = 'https://api.github.com'
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/** A publish failure that already carries the status to report. */
export type GitHubStatus = 400 | 401 | 403 | 404 | 409 | 502

const STATUSES: GitHubStatus[] = [400, 401, 403, 404, 409, 502]

function statusOf(value: number): GitHubStatus {
  return STATUSES.includes(value as GitHubStatus)
    ? (value as GitHubStatus)
    : 502
}

export class GitHubError extends Error {
  status: GitHubStatus
  constructor(message: string, status = 502) {
    super(message)
    this.status = statusOf(status)
  }
}

export type RepoInfo = {
  fullName: string
  htmlUrl: string
  branch: string
  private: boolean
}

export type Attachment = { id: string; mime: string; data: string }

export function validRepo(repo: string): boolean {
  return REPO_PATTERN.test(repo)
}

/** Requests carry the user's token; it is never stored in a response or log. */
async function api(token: string, path: string, init: RequestInit = {}) {
  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'Killchain-notes',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    })
  } catch {
    throw new GitHubError('Could not reach GitHub just now. Try again.', 502)
  }
  return response
}

async function failure(response: Response): Promise<GitHubError> {
  const detail = (await response.json().catch(() => null)) as {
    message?: string
  } | null
  if (response.status === 401)
    return new GitHubError(
      'GitHub rejected that token. Check it is copied in full and still valid.',
      401,
    )
  if (response.status === 403)
    return new GitHubError(
      `GitHub refused the upload (${detail?.message || 'forbidden'}). The token needs Contents: read and write on this repository.`,
      403,
    )
  if (response.status === 404)
    return new GitHubError(
      'That repository was not found for this token. Check the owner/name and that the token can see it.',
      404,
    )
  return new GitHubError(
    `GitHub said: ${detail?.message || `request failed (${response.status})`}`,
    502,
  )
}

export async function repoInfo(token: string, repo: string): Promise<RepoInfo> {
  const response = await api(token, `/repos/${repo}`)
  if (!response.ok) throw await failure(response)
  const body = (await response.json()) as {
    full_name?: string
    html_url?: string
    default_branch?: string
    private?: boolean
  }
  if (!body.full_name || !body.html_url || !body.default_branch)
    throw new GitHubError('GitHub returned an unexpected repository.', 502)
  return {
    fullName: body.full_name,
    htmlUrl: body.html_url,
    branch: body.default_branch,
    private: Boolean(body.private),
  }
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return btoa(binary)
}

function pathUrl(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/** Create or update one file, reusing the blob sha when it already exists. */
async function putFile(
  token: string,
  repo: string,
  path: string,
  base64: string,
  message: string,
) {
  const existing = await api(token, `/repos/${repo}/contents/${pathUrl(path)}`)
  let sha: string | undefined
  if (existing.ok) {
    const body = (await existing.json()) as { sha?: string }
    sha = body.sha
  } else if (existing.status !== 404) throw await failure(existing)

  const response = await api(token, `/repos/${repo}/contents/${pathUrl(path)}`, {
    method: 'PUT',
    body: JSON.stringify({
      message,
      content: base64,
      ...(sha ? { sha } : {}),
    }),
  })
  if (!response.ok) throw await failure(response)
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

function slug(value: string): string {
  const cleaned = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  return cleaned || 'room'
}

/**
 * The editor accepts `#Heading`; GitHub needs the space. Fenced blocks are
 * left alone so commented shell output keeps its leading hashes.
 */
function normalizeHeadings(markdown: string): string {
  let fenced = false
  return markdown
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('```')) {
        fenced = !fenced
        return line
      }
      if (fenced) return line
      return line.replace(/^(#{1,6})([^#\s])/, '$1 $2')
    })
    .join('\n')
}

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' })

function describeRoom(room: Room, repoHtml: string): string {
  const lines = [
    `# ${room.name}`,
    '',
    `**Difficulty:** ${room.difficulty[0]!.toUpperCase()}${room.difficulty.slice(1)} · **Status:** ${
      room.status === 'complete' ? 'Complete' : 'In progress'
    }`,
  ]
  if (room.targetIp) lines.push(`**Target:** \`${room.targetIp}\``)
  if (room.thmUrl) lines.push(`**Room:** ${room.thmUrl}`)
  lines.push(
    `**Published:** ${DAY.format(new Date())} · from [Killchain](${repoHtml}) notes`,
    '',
    '---',
    '',
  )
  return lines.join('\n')
}

/**
 * Commits `<slug>/<slug>.md` plus every screenshot the note references into
 * `rooms/`, so the repository reads like a set of write-ups.
 */
export async function publishRoom(opts: {
  token: string
  repo: string
  room: Room
  attachments: Attachment[]
}): Promise<{ url: string; path: string; images: number }> {
  const { token, repo, room, attachments } = opts
  const info = await repoInfo(token, repo)
  const folder = `rooms/${slug(room.name)}-${room.id.slice(0, 6)}`
  const byId = new Map(attachments.map((item) => [item.id, item]))

  let images = 0
  const used = new Map<string, Attachment>()
  const body = room.body.replace(
    /\/api\/attachments\/([A-Za-z0-9-]{6,64})/g,
    (original, id: string) => {
      const file = byId.get(id)
      const extension = file ? EXTENSIONS[file.mime] : undefined
      if (!file || !extension) return original
      used.set(id, file)
      return `./images/${id}.${extension}`
    },
  )

  for (const file of used.values()) {
    const extension = EXTENSIONS[file.mime] ?? 'png'
    await putFile(
      token,
      repo,
      `${folder}/images/${file.id}.${extension}`,
      file.data,
      `Add screenshot to ${room.name}`,
    )
    images++
  }

  const path = `${folder}/${slug(room.name)}.md`
  await putFile(
    token,
    repo,
    path,
    encodeBase64(
      `${describeRoom(room, info.htmlUrl)}\n${normalizeHeadings(body).trim()}\n`,
    ),
    `Notes for ${room.name}`,
  )

  return {
    url: `${info.htmlUrl}/blob/${encodeURIComponent(info.branch)}/${path
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')}`,
    path,
    images,
  }
}
