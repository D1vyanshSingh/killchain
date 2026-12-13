export type Difficulty = 'easy' | 'medium' | 'hard' | 'insane'
export type RoomStatus = 'in_progress' | 'complete'

export type Room = {
  id: string
  name: string
  thmUrl: string
  targetIp: string
  difficulty: Difficulty
  status: RoomStatus
  body: string
  createdAt: number
  updatedAt: number
}

export type RoomSummary = {
  id: string
  name: string
  targetIp: string
  difficulty: Difficulty
  status: RoomStatus
  updatedAt: number
}

export type GitHubLink = {
  configured: boolean
  repo: string
  url?: string
}

export type PublishResult = {
  repo: string
  path: string
  url: string
  images: number
}

export type Session = {
  user: { sub: string; name?: string; email?: string } | null
  mode: 'local' | 'freebuff' | 'setup'
  database: boolean
}
