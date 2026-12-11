export type Station = 'desk' | 'shelf' | 'terminal' | 'web' | 'board' | 'coffee'

export type WorkerStatus = 'working' | 'idle' | 'done' | 'error'

export type Worker = {
  id: string
  name: string
  role: string
  status: WorkerStatus
  station: Station
  tool: string | null
  task: string
  tools: number
  startedAt: number
}

// `at` is the epoch ms when an API response reported the reading. Missing or 0 means the
// age is unknown (e.g. a reading from the session's start, which may be an old response).
export type LimitReading = { kind: string; percentUsed: number; resetsAt: string | null; at?: number }

export type Usage = {
  contextPercent: number | null
  contextTokens: number | null
  contextWindow: number
  limits: LimitReading[]
  usd: number | null
}

// A file a chat changed through Edit, Write, MultiEdit or NotebookEdit.
export type FileChange = { path: string; at: number; tool: string }

// What a chat is for, kept on the board: its title (the one Claude Code shows for the
// session), its first task, its latest tasks and the files it changed.
export type BoardInfo = { name: string; purpose: string; tasks: string[]; files: FileChange[] }

// Another chat's team, as its own session last wrote it to the shared live folder.
// `activeAt`: when its main loop last started or finished a turn (absent from chats
// that run an older version of the mod).
// `jobs`: its background jobs (absent from chats that run an older version of the mod).
export type Peer = BoardInfo & {
  sessionId: string
  slot: number
  project: string
  task: string
  workers: Worker[]
  activeAt?: number
  jobs?: Job[]
  repo?: RepoInfo
}

// The live folder as this session sees it: the slot it writes, the chats it reads.
export type Live = { slot: number | null; peers: Peer[] }

// A chat's journal entry, kept after the chat ends: the board's history.
export type Chronicle = BoardInfo & {
  sessionId: string
  label: string
  project: string
  startedAt: number
  updatedAt: number
  ended?: true
}

// A turn's tokens as the API counted them.
export type TurnTokens = { input: number; cacheRead: number; cacheWrite: number; output: number }

// The last turn's tokens and when the main loop last heard from the model: the prompt
// cache's clock the HUD shows.
export type TokenStats = {
  last: TurnTokens | null
  lastResponseAt: number | null
}

// A subagent's report kept for the other chats, so they need not research it again.
export type Finding = {
  id: string
  sessionId: string
  label: string
  project: string
  type: string
  description: string
  prompt: string
  summary: string
  at: number
}

// Work a chat left running in the background: a shell command or a monitor started with
// `run_in_background`, or a subagent sent to the background. `output` is the file it
// writes (a shell's or a monitor's `.output`, a subagent's transcript), readable by
// every chat on the machine.
export type JobKind = 'shell' | 'monitor' | 'agent'

export type JobStatus = 'running' | 'stopping' | 'completed' | 'failed' | 'killed' | 'ended'

export type Job = {
  id: string
  kind: JobKind
  tool: string
  title: string
  command: string
  output: string | null
  by: string
  startedAt: number
  endedAt: number | null
  status: JobStatus
  // How it ended, as the task's notification summed it up.
  summary: string
}

// A job as the list shows it: with the chat it belongs to.
export type SharedJob = Job & {
  sessionId: string
  label: string
  chat: string
  isOwn: boolean
  // Nobody in its chat works: a running job there may have been forgotten.
  isChatIdle: boolean
}

// What the pane shows: the office (`key` null) or one job by `sessionId:id`; which
// page of its output, the newest 0; how far a stop has been confirmed.
export type JobView = { key: string | null; page: number; confirm: 0 | 1 | 2 }

// The pane's tab: the office, or the group chat. `seen`: how many of the chat's timeline
// entries the person has seen; `limit`: how many of the latest it shows.
export type ChatView = { tab: 'office' | 'chat'; limit: number; seen: number }

// A subagent the group chat has seen work, with the name, role and status it last had:
// kept after the workers list drops it, so the chat's history keeps its names.
export type ChatMember = { id: string; name: string; role: string; status: WorkerStatus }

// One team in the drawing: this chat's or a peer's. `waitingMs` is how long the chat
// has been waiting for its next task, null while anyone in it works.
export type Team = {
  label: string
  color: string
  isSelf: boolean
  title: string
  task: string
  files: number
  workers: Worker[]
  waitingMs: number | null
}

// The checkout a chat works in, when it is the watched project's: its top folder and
// branch, as the chat last read them. Other chats are told of a merge by it.
export type RepoInfo = { top: string; branch: string }

// A pytest run waits for its turn so only one runs on the machine at a time.
export type TicketKind = 'full' | 'layout' | 'other'

export type TicketState = 'waiting' | 'granted' | 'running'

// One chat's place in the queue. `requester`: `main`, or the id of the subagent that
// asked; `jobId`: the background task the run moved into.
export type Ticket = {
  id: string
  kind: TicketKind
  command: string
  worktree: string
  requester: string
  state: TicketState
  createdAt: number
  grantedAt?: number
  startedAt?: number
  jobId?: string
}

// A ticket as every chat lists it: with the chat it belongs to.
export type QueueEntry = Ticket & { sessionId: string; label: string; chat: string }

// A pytest process that no ticket stands behind.
export type ProcessHit = { pid: number; name: string; command: string }

// A pull request that moved the main branch.
export type MergeEvent = { sha: string; number: number; title: string; head: string; mergedAt: number; at: number }

// What the pane shows of the queue: the tickets of every chat, the pytest processes
// outside it, and the merges of the last hours.
export type QueueBoard = { entries: QueueEntry[]; outsiders: ProcessHit[]; news: MergeEvent[] }

declare module 'claude-code' {
  interface PluginState {
    'pixel-ofis': {
      workers: Shaped<Worker[]>
      usage: Shaped<Usage | null>
      sharedLimits: Shaped<LimitReading[]>
      live: Shaped<Live>
      board: Shaped<BoardInfo>
      history: Shaped<Chronicle[]>
      tokens: Shaped<TokenStats>
      cacheTtl: Shaped<number | null>
      activeAt: Shaped<number>
      newer: Shaped<{ loaded: string; disk: string } | null>
      jobs: Shaped<Job[]>
      jobView: Shaped<JobView>
      chatView: Shaped<ChatView>
      chatCrew: Shaped<ChatMember[]>
      queueTickets: Shaped<Ticket[]>
      queueBoard: Shaped<QueueBoard>
    }
  }
}
