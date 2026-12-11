import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage, SessionCost, SessionRateLimit, Timer } from 'claude-code'

import type {
  BoardInfo,
  ChatMember,
  ChatView,
  Chronicle,
  Finding,
  Job,
  JobKind,
  JobStatus,
  JobView,
  LimitReading,
  Live,
  MergeEvent,
  Peer,
  ProcessHit,
  QueueBoard,
  QueueEntry,
  RepoInfo,
  SharedJob,
  Station,
  Team,
  Ticket,
  Usage,
  Worker,
} from '../types'
import { feedChat, newFeed, timeline, toolsLine } from './chat'
import type { ChatFeed } from './chat'
import {
  boardNote,
  boardSignature,
  clipDiff,
  COMPACT_MARK,
  compactInstructions,
  conflictsFor,
  conflictText,
  EMPTY_BOARD,
  FINDING_SUMMARY,
  FINDING_WINDOW_MS,
  findingText,
  heldWriteText,
  matchingFinding,
  parseChronicle,
  parseFindings,
  pathKey,
  titleOf,
  transcriptTitle,
  withFile,
  withTask,
} from './board'
import {
  changeJob,
  dirOf,
  durationText,
  ended,
  isLive,
  jobKey,
  jobStatusWord,
  KIND_WORDS,
  outputPathFrom,
  pageRange,
  pageText,
  parseJobs,
  parseNotices,
  parseStops,
  prunedJobs,
  sortedJobs,
  STOP_REQUEST_MS,
  withJob,
} from './jobs'
import { currentLimits, limitsText, mergeLimits, parseLimits } from './limits'
import {
  agoText,
  EMPTY_MERGES,
  isPrMerge,
  MERGE_POLL_MS,
  MERGE_SHOWN_MS,
  mergesText,
  needsNews,
  parseMerges,
  parsePrList,
  parseRemoteSha,
  pickMerged,
  recentEvents,
  toEvent,
  withEvent,
} from './merges'
import type { MergesFile } from './merges'
import { CONFIG_FILE, mergeListArgv, mergeNewsText, NEWS_MARK, parseProjectConfig, type ProjectConfig } from './project'
import {
  backgroundIdOf,
  changeTicket,
  denyText,
  detectPytest,
  entryLine,
  GRANT_MS,
  judge,
  newTicketId,
  orderedEntries,
  outsidersText,
  parseProcessHits,
  parseQueueFile,
  PROCESS_CHECK_ARGV,
  PROCESS_CHECK_MS,
  QUEUE_MARK,
  queueFileText,
  resolveDir,
  RUN_LIMIT_MS,
  setState,
  statusText,
  turnText,
  withoutTicket,
} from './queue'
import type { PytestCall, QueueFile } from './queue'
import { LEAVE_AFTER_MS, officeAlt, officeSvg } from './scene'
import type { CacheGauge } from './scene'
import { EMPTY_TOKENS, fromUsage, hitPercent, learnTtl, warmth, warmthText, withTurn } from './tokens'

const PANE = 'pixel-ofis'
const TITLE = 'Piksel Ofis'

const MAIN: Worker = {
  id: 'main',
  name: 'Şef',
  role: 'ana oturum',
  status: 'idle',
  station: 'coffee',
  tool: null,
  task: '',
  tools: 0,
  startedAt: 0,
}

// Change a tag when that value's fields change: an earlier version's value
// outlives a reload and is then read as the initial one.
const workers = atom({ plugin: 'pixel-ofis', key: 'workers' } as const, [MAIN], { shape: 'workers-1' })
const usage = atom({ plugin: 'pixel-ofis', key: 'usage' } as const, null, { shape: 'usage-1' })
// The account's rate-limit windows at the latest reading any chat on this machine took.
const sharedLimits = atom({ plugin: 'pixel-ofis', key: 'sharedLimits' } as const, [], { shape: 'shared-limits-1' })
const live = atom({ plugin: 'pixel-ofis', key: 'live' } as const, { slot: null, peers: [] }, { shape: 'live-3' })
const board = atom({ plugin: 'pixel-ofis', key: 'board' } as const, EMPTY_BOARD, { shape: 'board-1' })
const history = atom({ plugin: 'pixel-ofis', key: 'history' } as const, [], { shape: 'history-1' })
const tokens = atom({ plugin: 'pixel-ofis', key: 'tokens' } as const, EMPTY_TOKENS, { shape: 'tokens-2' })
const cacheTtl = atom({ plugin: 'pixel-ofis', key: 'cacheTtl' } as const, null, { shape: 'cache-ttl-1' })
// When this chat's main loop last started or finished a turn: how long it has waited.
const activeAt = atom({ plugin: 'pixel-ofis', key: 'activeAt' } as const, 0, { shape: 'active-at-1' })
// A newer version of the mod on disk than this chat runs: what the pane warns of.
const newer = atom({ plugin: 'pixel-ofis', key: 'newer' } as const, null, { shape: 'newer-1' })
// This chat's background jobs, running and lately finished.
const jobs = atom({ plugin: 'pixel-ofis', key: 'jobs' } as const, [], { shape: 'jobs-1' })
// The office, or one job's output in its place.
const OFFICE_VIEW: JobView = { key: null, page: 0, confirm: 0 }
const jobView = atom({ plugin: 'pixel-ofis', key: 'jobView' } as const, OFFICE_VIEW, { shape: 'job-view-1' })
// The office or the group chat; the chat's messages seen so far, and how many of the latest it shows.
const CHAT_PAGE = 60
const CHAT_START: ChatView = { tab: 'office', limit: CHAT_PAGE, seen: 0 }
const chatView = atom({ plugin: 'pixel-ofis', key: 'chatView' } as const, CHAT_START, { shape: 'chat-view-1' })
// The subagents the group chat has seen work: kept when the workers list drops them.
const chatCrew = atom({ plugin: 'pixel-ofis', key: 'chatCrew' } as const, [] as ChatMember[], { shape: 'chat-crew-1' })
// This chat's place in the pytest queue, and the queue as every chat's files tell it.
const queueTickets = atom({ plugin: 'pixel-ofis', key: 'queueTickets' } as const, [] as Ticket[], { shape: 'queue-tickets-1' })
const EMPTY_QUEUE: QueueBoard = { entries: [], outsiders: [], news: [] }
const queueBoard = atom({ plugin: 'pixel-ofis', key: 'queueBoard' } as const, EMPTY_QUEUE, { shape: 'queue-board-1' })

// Kept across sessions in the plugin's store.
const STORE_TTL = 'cacheTtlMs'
// The pane offers a compaction from this share of the context window on.
const COMPACT_OFFER_PERCENT = 60
// And says so once, in a toast, from this share on.
const COMPACT_HINT_PERCENT = 70
// A subagent's answer shorter than this is no report worth keeping.
const MIN_FINDING_CHARS = 200
const FINDINGS_KEPT = 10
const FINDINGS_SHOWN = 12

// Every chat writes its team to a slot file of one folder and reads the others':
// a fixed pool, so nothing has to be deleted when a chat goes away.
const SLOT_COUNT = 12
const TICK_MS = 3000
const HEARTBEAT_MS = 10000
const STALE_MS = 45000
// The journal folder is read every tenth tick: ended chats change seldom.
const HISTORY_EVERY = 10
// The other chats' limit readings every fifth tick: a whole point takes minutes to spend.
const LIMITS_EVERY = 5
const REDRAW_EVERY = 20
const HISTORY_SPAN_MS = 24 * 60 * 60 * 1000
const HISTORY_SHOWN = 6
// A conflict note after an Edit is repeated for one path at most this often.
const CONFLICT_NOTE_MS = 10 * 60 * 1000

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const MESSAGE_TOOL = 'mcp__pixel-ofis__ofis_mesaj'

const TEAM_COLORS = ['#4fd1ff', '#ff7ab6', '#9dff6a', '#ffb347', '#c39bff', '#ff6b6b']
const SELF_COLOR = '#ffd700'

// The group chat: a message's text shown in full up to these lengths (the report longer).
const CHAT_CLIP = 1500
const CHAT_REPORT_CLIP = 6000
// One read of a transcript's new bytes at most this long: an engine read copies at most 4 MiB.
const CHAT_CATCH_UP_BYTES = 4 * 1024 * 1024
// While the office is shown, the group chat is read every this many ticks (15 s).
const CHAT_IDLE_EVERY = 5
// An agent's bubble border, by its order of first appearance in the chat.
const CHAT_COLORS = ['suggestion', 'success', 'warning', 'merged', 'claude', 'permission', 'planMode', 'autoAccept']

type Snapshot = BoardInfo & {
  sessionId: string
  project: string
  task: string
  workers: Worker[]
  activeAt?: number
  jobs?: Job[]
  repo?: RepoInfo
  updatedAt: number
  ended?: true
}

type Link = {
  dir: string
  configDir: string
  cwd: string
  sessionId: string
  project: string
  startedAt: number
  lastText: string
  lastAt: number
  lastJournal: string
  ticks: number
  failed: boolean
  // The session's transcript, once found; whether the projects folder was searched.
  transcript: string | null
  searched: boolean
  // The folder Claude Code writes this session's background output to, once found.
  tasksDir: string | null
}

// Module values start over on a reload, when `session.start` sets them again.
let link: Link | null = null
// The version this chat loaded, from the manifest as it stood at the load.
let loadedVersion: string | null = null
let timer: Timer | null = null
// The board note the model last read, so an unchanged board costs no tokens again,
// and whether it was told how to message another chat in this conversation.
let lastNote = ''
let howToSaid = false
// Paths whose overwrite was held back once, and when a conflict note was last added.
const heldWrites = new Set<string>()
const notedAt = new Map<string, number>()
// The subagents this chat started, by id: the brief a finished report answers.
const briefs = new Map<string, { type: string; description: string; prompt: string }>()
// Agent calls held back once for another chat's report: the finding and the brief.
const heldAgents = new Set<string>()
// Each subagent's transcript as the group chat has read it so far, by agent id.
const chatFeeds = new Map<string, ChatFeed>()
// When the main loop's current turn started, and how full the context was then.
let turnStartedAt = 0
let contextAtStart: number | null = null
let compactHinted = false

const ROLE_NAMES: Record<string, string> = {
  'general-purpose': 'Usta',
  Explore: 'Kaşif',
  Plan: 'Mimar',
  fork: 'İkiz',
  'claude-code-guide': 'Rehber',
  'web-fetch': 'Muhabir',
}

const STATIONS: Record<string, Station> = {
  Read: 'shelf',
  Grep: 'shelf',
  Glob: 'shelf',
  LSP: 'shelf',
  Edit: 'desk',
  Write: 'desk',
  MultiEdit: 'desk',
  NotebookEdit: 'desk',
  Bash: 'terminal',
  PowerShell: 'terminal',
  Monitor: 'terminal',
  BashOutput: 'terminal',
  KillShell: 'terminal',
  TaskStop: 'terminal',
  WebFetch: 'web',
  WebSearch: 'web',
  Agent: 'board',
  Task: 'board',
  TodoWrite: 'board',
  Skill: 'board',
  ToolSearch: 'board',
  EnterPlanMode: 'board',
  ExitPlanMode: 'board',
  AskUserQuestion: 'board',
}

function stationOf(tool: string): Station {
  if (STATIONS[tool]) return STATIONS[tool]
  if (tool.startsWith('mcp__')) return 'web'

  return 'desk'
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// A task's first written line: what the board shows, without the attachment list.
const headline = (text: string): string => text.split(/\r?\n/).find(line => line.trim()) ?? ''

const baseName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// `at` is when the response reported these limits (epoch ms); 0 when that age is unknown.
function toUsage(context: SessionContextUsage, rateLimits: SessionRateLimit[], cost: SessionCost | undefined, at: number): Usage {
  return {
    contextPercent: context.percent ?? null,
    contextTokens: context.tokens ?? null,
    contextWindow: context.window,
    limits: rateLimits.map(limit => ({
      kind: limit.kind,
      percentUsed: limit.percentUsed,
      resetsAt: limit.resetsAt ?? null,
      ...(at > 0 ? { at } : {}),
    })),
    usd: cost?.usd ?? null,
  }
}

async function nameFor($: EngineInterface, role: string): Promise<string> {
  const base = ROLE_NAMES[role] ?? clip(role, 8)
  const same = (await read($, workers)).filter(worker => worker.role === role).length

  return same === 0 ? base : `${base} ${same + 1}`
}

// Applies `change` to the worker `id`, hiring it first when it is not on the floor yet.
async function touch($: EngineInterface, id: string, change: (worker: Worker) => Worker, hire?: Worker): Promise<void> {
  await update($, workers, list => {
    if (list.some(worker => worker.id === id)) return list.map(worker => (worker.id === id ? change(worker) : worker))

    return hire ? [...list, change(hire)] : list
  })
}

async function hireHelper($: EngineInterface, role: string, description: string, agentId: string): Promise<void> {
  const name = await nameFor($, role)
  const at = await $.clock.now()
  const hire: Worker = {
    id: agentId,
    name,
    role,
    status: 'working',
    station: 'board',
    tool: null,
    task: clip(description, 60),
    tools: 0,
    startedAt: at,
  }
  await touch($, agentId, worker => ({ ...worker, name, role, task: hire.task }), hire)
}

// ---- Other chats: the shared live folder -------------------------------------------

const slotPath = (dir: string, slot: number): string => `${dir}/slot-${slot}.json`

function parseSnapshot(text: string): Snapshot | null {
  try {
    const value = JSON.parse(text) as Partial<Snapshot>
    if (typeof value.sessionId !== 'string' || typeof value.updatedAt !== 'number' || !Array.isArray(value.workers)) return null

    return { project: '', task: '', ...EMPTY_BOARD, ...value } as Snapshot
  } catch {
    return null
  }
}

const limitsPath = (dir: string): string => `${dir}/limits.json`

// Joins the rate-limit readings this chat knows (its own and those it already took from
// the other chats) with the shared file's, and shows the latest of all. Every write
// merges, so a later reading a racing write lost is written back on the next tick.
// `mine`: a reading this chat's response just reported.
async function shareLimits($: EngineInterface, mine: LimitReading[] = []): Promise<void> {
  let latest = mergeLimits(await read($, sharedLimits), mine)
  if (link) {
    const path = limitsPath(link.dir)
    const text = await $.fs.read(path).catch(() => '')
    const stored = typeof text === 'string' ? parseLimits(text) : []
    latest = mergeLimits(stored, latest)
    if (limitsText(latest) !== limitsText(stored)) await $.fs.write(path, limitsText(latest))
  }
  if (limitsText(latest) !== limitsText(await read($, sharedLimits))) await update($, sharedLimits, () => latest)
}

const journalDir = (dir: string): string => `${dir}/journal`
const journalPath = (dir: string, sessionId: string): string => `${journalDir(dir)}/${sessionId}.json`

// The chat's lasting entry on the board: written when what it is or did changes.
async function writeJournal($: EngineInterface, ended = false): Promise<void> {
  if (!link) return
  const info = await read($, board)
  const { slot } = await read($, live)
  const body = {
    sessionId: link.sessionId,
    label: slot === null ? '' : `#${slot + 1}`,
    project: link.project,
    startedAt: link.startedAt,
    ...info,
    ...(ended ? { ended: true as const } : {}),
  }
  const text = JSON.stringify(body)
  if (text === link.lastJournal) return
  await $.fs.write(journalPath(link.dir, link.sessionId), JSON.stringify({ ...body, updatedAt: await $.clock.now() }))
  link.lastJournal = text
}

async function changeBoard($: EngineInterface, change: (info: BoardInfo) => BoardInfo): Promise<void> {
  await update($, board, change)
  await writeJournal($).catch((error: unknown) => $.ui.log(`Pano günlüğü yazılamadı: ${errorText(error)}`))
}

// Ended or silent chats of the last day, newest first: what the board guards remember.
async function readHistory($: EngineInterface, now: number, liveIds: Set<string>): Promise<Chronicle[]> {
  if (!link) return []
  const dir = journalDir(link.dir)
  const entries = (await $.fs.list(dir).catch(() => []))
    .filter(entry => entry.kind === 'file' && entry.name.endsWith('.json') && now - entry.mtimeMs < HISTORY_SPAN_MS)
    .filter(entry => !liveIds.has(entry.name.slice(0, -5)))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, HISTORY_SHOWN)
  const found: Chronicle[] = []
  for (const entry of entries) {
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    const past = typeof text === 'string' ? parseChronicle(text) : null
    if (past && !liveIds.has(past.sessionId)) found.push(past)
  }

  return found
}

const findingsDir = (dir: string): string => `${dir}/findings`

// The other chats' subagent reports of the last two hours, newest first.
async function readFindings($: EngineInterface, now: number): Promise<Finding[]> {
  if (!link) return []
  const dir = findingsDir(link.dir)
  const own = `${link.sessionId}.json`
  const entries = (await $.fs.list(dir).catch(() => [])).filter(
    entry => entry.kind === 'file' && entry.name.endsWith('.json') && entry.name !== own && now - entry.mtimeMs < FINDING_WINDOW_MS,
  )
  const found: Finding[] = []
  for (const entry of entries) {
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    if (typeof text === 'string') found.push(...parseFindings(text).filter(one => now - one.at < FINDING_WINDOW_MS))
  }

  return found.sort((a, b) => b.at - a.at).slice(0, FINDINGS_SHOWN)
}

// A finished subagent's report, kept in this chat's findings file for the others.
async function saveFinding($: EngineInterface, agentId: string, answer: string): Promise<void> {
  const brief = briefs.get(agentId)
  if (!link || !brief) return
  briefs.delete(agentId)
  const { slot } = await read($, live)
  const path = `${findingsDir(link.dir)}/${link.sessionId}.json`
  const before = await $.fs.read(path).catch(() => '')
  const kept = typeof before === 'string' ? parseFindings(before) : []
  const finding: Finding = {
    id: `${link.sessionId}:${agentId}`,
    sessionId: link.sessionId,
    label: slot === null ? '' : `#${slot + 1}`,
    project: link.project,
    type: brief.type,
    description: clip(brief.description, 80),
    prompt: clip(brief.prompt, 600),
    summary: answer.trim().slice(0, FINDING_SUMMARY),
    at: await $.clock.now(),
  }
  await $.fs.write(path, JSON.stringify([finding, ...kept.filter(one => one.id !== finding.id)].slice(0, FINDINGS_KEPT)))
}

// The file's uncommitted changes, as git tells them; nothing when git cannot.
async function fileDiff($: EngineInterface, path: string): Promise<string> {
  const dir = path.replace(/[\\/][^\\/]*$/, '') || '.'
  const ran = await $.process
    .run(['git', '-C', dir, 'diff', '--no-color', '--unified=2', '--', path], { timeoutMs: 5000 })
    .catch(() => null)
  if (!ran || ran.exitCode !== 0) return ''

  return clipDiff(ran.stdout)
}

async function readSlots($: EngineInterface, dir: string): Promise<(Snapshot | null)[]> {
  const slots: (Snapshot | null)[] = Array.from({ length: SLOT_COUNT }, () => null)
  const names = new Set((await $.fs.list(dir).catch(() => [])).map(entry => entry.name))
  for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
    if (!names.has(`slot-${slot}.json`)) continue
    const text = await $.fs.read(slotPath(dir, slot)).catch(() => '')
    slots[slot] = typeof text === 'string' ? parseSnapshot(text) : null
  }

  return slots
}

const isFresh = (snap: Snapshot | null, now: number): snap is Snapshot =>
  snap !== null && !snap.ended && now - snap.updatedAt < STALE_MS

async function writeSlot($: EngineInterface, slot: number, now: number, ended: boolean): Promise<void> {
  if (!link) return
  const team = await read($, workers)
  const info = await read($, board)
  const body = {
    sessionId: link.sessionId,
    project: link.project,
    task: team.find(worker => worker.id === 'main')?.task ?? '',
    workers: team,
    activeAt: await read($, activeAt),
    jobs: await read($, jobs),
    ...(repo ? { repo } : {}),
    ...info,
    ...(ended ? { ended: true as const } : {}),
  }
  const text = JSON.stringify(body)
  // Unchanged teams are written only as a heartbeat, so the folder is not churned.
  if (!ended && text === link.lastText && now - link.lastAt < HEARTBEAT_MS) return
  await $.fs.write(slotPath(link.dir, slot), JSON.stringify({ ...body, updatedAt: now }))
  link.lastText = text
  link.lastAt = now
}

async function tick($: EngineInterface): Promise<void> {
  if (!link) return
  const now = await $.clock.now()
  // After a /clear the process goes on under another id: it then claims afresh.
  const sessionId = await $.session.id()
  if (sessionId !== link.sessionId) {
    // The queue file of the conversation that ended goes quiet; tickets do not follow the new one.
    await leaveQueue($, now).catch(() => undefined)
    link.sessionId = sessionId
    link.lastText = ''
    link.transcript = null
    link.searched = false
    link.tasksDir = null
    chatFeeds.clear()
    await update($, chatCrew, () => [])
    await update($, chatView, view => ({ ...view, seen: 0 }))
    await update($, live, held => ({ ...held, slot: null }))
  }
  // This chat's jobs first: what the slot written below says of them.
  await tendJobs($, now)
  const snaps = await readSlots($, link.dir)
  let { slot } = await read($, live)
  // Two chats that took one slot together: the one whose write stands keeps it.
  if (slot !== null) {
    const there = snaps[slot]
    if (there && isFresh(there, now) && there.sessionId !== link.sessionId) slot = null
  }
  if (slot === null) {
    const own = snaps.findIndex(snap => snap?.sessionId === link?.sessionId)
    const free = own >= 0 ? own : snaps.findIndex(snap => !isFresh(snap, now))
    if (free >= 0) {
      slot = free
      link.lastText = ''
    }
  }
  if (link.ticks % REPO_EVERY === 0) {
    await loadConfig($).catch((error: unknown) => logOnce($, 'config', `Proje ayarı okunamadı: ${errorText(error)}`))
    await refreshRepo($).catch((error: unknown) => logOnce($, 'repo', `Çalışılan dal okunamadı: ${errorText(error)}`))
  }
  if (slot !== null) await writeSlot($, slot, now, false)
  // What the other chats' responses said of the account's limits meanwhile.
  if (link.ticks % LIMITS_EVERY === 0) await shareLimits($)
  // The queue first (it holds a chat's turn), then the remote's news.
  // Off without a project file, except to let go of tickets a removed file left behind.
  if (config || (await read($, queueTickets)).length > 0) await tendQueue($, now).catch((error: unknown) => logOnce($, 'queue', `Pytest kuyruğu işlenemedi: ${errorText(error)}`))
  await tendMerges($, now).catch((error: unknown) => logOnce($, 'merges', `Merge haberi alınamadı: ${errorText(error)}`))

  const peers: Peer[] = []
  snaps.forEach((snap, index) => {
    if (index === slot || !isFresh(snap, now) || snap.sessionId === link?.sessionId) return
    const { sessionId, project, task, workers: crew, name, purpose, tasks, files } = snap
    const peer: Peer = {
      sessionId,
      slot: index,
      project,
      task,
      workers: crew,
      name,
      purpose,
      tasks,
      files,
      jobs: parseJobs(snap.jobs),
      ...(validRepo(snap.repo) ? { repo: { top: snap.repo.top, branch: snap.repo.branch } } : {}),
    }
    peers.push(typeof snap.activeAt === 'number' ? { ...peer, activeAt: snap.activeAt } : peer)
  })
  const next: Live = { slot, peers }
  const held = await read($, live)
  // Only a change redraws the pane: a heartbeat alone moves nothing.
  if (JSON.stringify(held) !== JSON.stringify(next)) {
    await update($, live, () => next)
    // The journal carries the chat's label: it follows a new slot.
    if (held.slot !== slot) await writeJournal($)
  }

  if (link.ticks % HISTORY_EVERY === 0) {
    await checkVersion($)
    const liveIds = new Set([link.sessionId, ...peers.map(peer => peer.sessionId)])
    const past = await readHistory($, now, liveIds)
    if (JSON.stringify(past) !== JSON.stringify(await read($, history))) await update($, history, () => past)
  }
  // The group chat's new messages: every tick while the chat is shown, else every few ticks
  // (the unread count moves slowly enough). Opening the chat reads it at once.
  if ((await read($, chatView)).tab === 'chat' || link.ticks % CHAT_IDLE_EVERY === 0) {
    await refreshChat($).catch((error: unknown) => $.ui.log(`Ekip sohbeti okunamadı: ${errorText(error)}`))
  }
  // Waiting minutes, the cache's clock and the limits' countdowns move with time alone;
  // a running job's output, every tick while the pane shows it.
  if (link.ticks % REDRAW_EVERY === 0 || (await viewingLiveJob($))) $.ui.invalidate('ui.render')
  link.ticks += 1
}

function startLive($: EngineInterface): void {
  timer?.cancel()
  const run = (): void => {
    void tick($).catch((error: unknown) => {
      if (link && !link.failed) {
        link.failed = true
        $.ui.log(`Diğer sohbetler okunamadı: ${errorText(error)}`)
      }
    })
  }
  timer = $.clock.every(TICK_MS, run)
  run()
}

// ---- The pytest queue and the main branch's merges ---------------------------------------

const queueDir = (dir: string): string => `${dir}/queue`
const queuePath = (dir: string, sessionId: string): string => `${queueDir(dir)}/${sessionId}.json`
const mergesPath = (dir: string): string => `${dir}/merges.json`
// The checkout's folder and branch are looked up every this many ticks (a minute).
const REPO_EVERY = 20
const PROJECT_CACHE_MS = 30 * 1000
// The most queue files one tick reads: the newest ones, the older chats are gone.
const QUEUE_FILES_READ = 24
// The process list shown in the pane is this fresh at most.
const OUTSIDERS_SHOWN_MS = 20 * 1000

// What the person wrote in the project file; null keeps the queue and the merge news off.
let config: ProjectConfig | null = null
// The checkout this chat works in, when it is the watched project's.
let repo: RepoInfo | null = null
let ticketSeq = 0
// Tickets whose run this chat's hook is waiting on: a running ticket nobody awaits is dead.
const inflight = new Set<string>()
// Tickets whose own call is deciding right now: the tick leaves them be, or it would grant
// a ticket the call is about to run (or refuse) itself and wake the model for nothing.
const deciding = new Set<string>()
// When a ticket's background task id was attached: a task the job list does not know yet
// is given this long to appear, whichever hook the engine runs first.
const attachedAt = new Map<string, number>()
let processSeen: { at: number; hits: ProcessHit[] | null } | null = null
const projectTops = new Map<string, { at: number; top: string | null }>()
// When this chat asked to poll the remote, until the next tick confirms it holds the right.
let mergeClaim: number | null = null
let newsNow: MergeEvent[] = []
let lastStatus: string | undefined
// Nothing was ever written to this chat's queue file, or the last write was empty.
let queueQuiet = true
let queueBusy = false
let mergeBusy = false
const logged = new Set<string>()

function resetQueueState(): void {
  config = null
  repo = null
  ticketSeq = 0
  inflight.clear()
  deciding.clear()
  attachedAt.clear()
  processSeen = null
  projectTops.clear()
  mergeClaim = null
  newsNow = []
  lastStatus = undefined
  queueQuiet = true
  queueBusy = false
  mergeBusy = false
  logged.clear()
}

// A line for the log the first time a kind of failure happens, not on every tick.
function logOnce($: EngineInterface, key: string, text: string): void {
  if (logged.has(key)) return
  logged.add(key)
  $.ui.log(text)
}

// What git printed, or null when it failed.
async function git($: EngineInterface, args: string[]): Promise<string | null> {
  const ran = await $.process.run(['git', ...args], { timeoutMs: 8000 }).catch(() => null)

  return ran && ran.exitCode === 0 ? ran.stdout.trim() : null
}

// The top folder of the checkout `hint` (a folder a command named, null: the session's)
// lies in, when that checkout is the watched project's.
async function projectTop($: EngineInterface, hint: string | null, now: number): Promise<string | null> {
  if (!config) return null
  const cwd = await $.session.cwd()
  const dir = hint ? resolveDir(hint, cwd) : cwd
  const held = projectTops.get(dir)
  if (held && now - held.at < PROJECT_CACHE_MS) return held.top
  const top = (await git($, ['-C', dir, 'rev-parse', '--show-toplevel']))?.split(/\r?\n/)[0] ?? null
  const marked = top && (await $.fs.exists(`${top}/${config.marker}`).catch(() => false)) ? top : null
  projectTops.set(dir, { at: now, top: marked })

  return marked
}

// The person's project file, read again when it changed: with none (or a broken one) the
// queue and the merge news stay off. The missing and the broken file are told once each.
async function loadConfig($: EngineInterface): Promise<void> {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  if (!home) return
  const text = await $.fs.read(`${home}/.claude/${CONFIG_FILE}`).catch(() => null)
  let next: ProjectConfig | null = null
  if (typeof text !== 'string') logOnce($, 'config-missing', `Pytest kuyruğu ve merge haberi kapalı: ${CONFIG_FILE} yok.`)
  else {
    const parsed = parseProjectConfig(text)
    if ('error' in parsed) logOnce($, 'config-broken', `Pytest kuyruğu ve merge haberi kapalı: ${CONFIG_FILE} okunamadı (${parsed.error}).`)
    else next = parsed.config
  }
  if (JSON.stringify(next) === JSON.stringify(config)) return
  config = next
  projectTops.clear()
  mergeClaim = null
  if (!next) repo = null
}

async function refreshRepo($: EngineInterface): Promise<void> {
  const top = config ? await projectTop($, null, await $.clock.now()) : null
  if (!top) {
    repo = null

    return
  }
  repo = { top, branch: (await git($, ['-C', top, 'rev-parse', '--abbrev-ref', 'HEAD'])) ?? '' }
}

const validRepo = (value: unknown): value is RepoInfo =>
  !!value && typeof value === 'object' && typeof (value as RepoInfo).top === 'string' && typeof (value as RepoInfo).branch === 'string'

async function ownQueueFile($: EngineInterface, now: number): Promise<QueueFile> {
  const { slot } = await read($, live)
  const info = await read($, board)

  return {
    sessionId: link?.sessionId ?? '',
    label: slot === null ? '' : `#${slot + 1}`,
    chat: clip(info.name || info.purpose, 60),
    updatedAt: now,
    tickets: await read($, queueTickets),
  }
}

// This chat's queue file, the tickets as they stand: a heartbeat while it has any.
async function writeQueue($: EngineInterface, now: number, ended = false): Promise<void> {
  if (!link) return
  const file = await ownQueueFile($, now)
  if (queueQuiet && file.tickets.length === 0) return
  const body: QueueFile = ended ? { ...file, tickets: [], ended: true } : file
  await $.fs.write(queuePath(link.dir, link.sessionId), queueFileText(body))
  queueQuiet = body.tickets.length === 0
}

// Changes this chat's tickets, whatever else changes them meanwhile, and writes the file.
async function mutateTickets($: EngineInterface, change: (list: Ticket[]) => Ticket[]): Promise<Ticket[]> {
  const list = await update($, queueTickets, change)
  await writeQueue($, await $.clock.now())

  return list
}

async function readQueueFiles($: EngineInterface): Promise<QueueFile[]> {
  if (!link) return []
  const dir = queueDir(link.dir)
  const own = `${link.sessionId}.json`
  const names = (await $.fs.list(dir).catch(() => []))
    .filter(entry => entry.kind === 'file' && entry.name.endsWith('.json') && entry.name !== own)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, QUEUE_FILES_READ)
  const found: QueueFile[] = []
  for (const entry of names) {
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    const file = typeof text === 'string' ? parseQueueFile(text) : null
    if (file) found.push(file)
  }

  return found
}

// Every ticket of the chats still writing, this chat's from its own state, in turn order.
async function queueEntries($: EngineInterface, now: number): Promise<QueueEntry[]> {
  return orderedEntries([...(await readQueueFiles($)), await ownQueueFile($, now)], now)
}

// The python and pytest processes running outside the queue. A check that cannot run
// counts as clean (once logged): the queue then guards the chats' own runs only.
async function outsideProcesses($: EngineInterface, now: number): Promise<ProcessHit[]> {
  if (processSeen && now - processSeen.at < PROCESS_CHECK_MS) return processSeen.hits ?? []
  const ran = await $.process.run([...PROCESS_CHECK_ARGV], { timeoutMs: 15000 }).catch(() => null)
  const hits = ran && ran.exitCode === 0 ? parseProcessHits(ran.stdout) : null
  if (!hits) logOnce($, 'process-check', 'Pytest süreç denetimi yapılamadı; kuyruk yalnız sohbetlerin kendi biletlerine bakıyor.')
  processSeen = { at: now, hits }

  return hits ?? []
}

// Tells the chat (or the subagent) that asked that its turn has come.
function wake($: EngineInterface, ticket: Ticket): void {
  const text = turnText(ticket)
  const failed = (error: unknown): void => $.ui.log(`Pytest sırası bildirilemedi: ${errorText(error)}`)
  try {
    if (ticket.requester === 'main') void $.prompt.submit({ text, wait: false }).catch(failed)
    else {
      void $.session
        .send({ to: { agentId: ticket.requester }, text })
        .then(sent => {
          if (!sent.isDelivered) failed(sent.reason)
        })
        .catch(failed)
    }
  } catch (error) {
    failed(error)
  }
}

// What a Bash or PowerShell call that runs pytest does before it runs: the turn of its
// ticket, or the refusal. null when the call is no queued run (another project's, say).
async function takeTurn(
  $: EngineInterface,
  agentId: string | undefined,
  call: PytestCall,
  command: string,
): Promise<{ id: string } | { deny: string } | null> {
  if (!link) return null
  const now = await $.clock.now()
  const top = await projectTop($, call.dirHint, now)
  if (!top) return null
  const requester = agentId ?? 'main'
  const shown = clip(command, 300)
  // A ticket this call cannot see through is withdrawn, so a failed gate leaves nothing
  // behind that holds the queue or wakes the model later; the run goes on without the queue.
  const withdraw = async (id: string): Promise<void> => {
    inflight.delete(id)
    await update($, queueTickets, list => withoutTicket(list, id)).catch(() => undefined)
  }
  const startRun = async (id: string): Promise<{ id: string }> => {
    inflight.add(id)
    await mutateTickets($, list => changeTicket(list, id, ticket => ({ ...setState(ticket, 'running', now), command: shown, kind: call.kind })))

    return { id }
  }
  const same = (ticket: Ticket, state: Ticket['state']): boolean => ticket.worktree === top && ticket.requester === requester && ticket.state === state
  const granted = (await read($, queueTickets)).find(ticket => same(ticket, 'granted'))
  if (granted) {
    try {
      return await startRun(granted.id)
    } catch (error) {
      await withdraw(granted.id)
      throw error
    }
  }

  const waiting = (await read($, queueTickets)).find(ticket => same(ticket, 'waiting'))
  const id = waiting?.id ?? newTicketId(now, ticketSeq++)
  deciding.add(id)
  try {
    await mutateTickets($, list =>
      waiting
        ? changeTicket(list, id, ticket => ({ ...ticket, command: shown, kind: call.kind }))
        : [...list, { id, kind: call.kind, command: shown, worktree: top, requester, state: 'waiting', createdAt: now }],
    )
    const entries = await queueEntries($, now)
    const verdict = judge(entries, { sessionId: link.sessionId, id }, now)
    if (!verdict.canGrant) return { deny: denyText(verdict, now) }
    const hits = await outsideProcesses($, now)
    if (hits.length === 0) return await startRun(id)

    return { deny: denyText(verdict, now, hits) }
  } catch (error) {
    await withdraw(id)
    throw error
  } finally {
    deciding.delete(id)
  }
}

// The run's end: its ticket goes, unless the run went on in the background, when the
// ticket stays with the task's id until the job list says it ended.
async function finishRun($: EngineInterface, id: string, jobId: string | null): Promise<void> {
  try {
    if (jobId) attachedAt.set(id, await $.clock.now())
    await mutateTickets($, list => (jobId ? changeTicket(list, id, ticket => ({ ...ticket, jobId })) : withoutTicket(list, id)))
  } finally {
    inflight.delete(id)
  }
}

// What a chat runs each tick for the queue: tickets whose run is over go, the first of
// the waiting ones is granted when nothing runs, and the pane's view is kept up.
async function tendQueue($: EngineInterface, now: number): Promise<void> {
  if (!link || queueBusy) return
  queueBusy = true
  try {
    const jobList = await read($, jobs)
    const own = await read($, queueTickets)
    const drop = new Set<string>()
    let lapsed = false
    for (const ticket of own) {
      if (ticket.state === 'running') {
        const since = ticket.startedAt ?? ticket.createdAt
        const job = ticket.jobId ? jobList.find(one => one.id === ticket.jobId) : undefined
        const over = ticket.jobId ? (job ? !isLive(job.status) : now - (attachedAt.get(ticket.id) ?? since) >= SETTLE_MS) : !inflight.has(ticket.id)
        if (over || now - since >= RUN_LIMIT_MS) drop.add(ticket.id)
      } else if (ticket.state === 'granted' && now - (ticket.grantedAt ?? ticket.createdAt) >= GRANT_MS) {
        drop.add(ticket.id)
        lapsed = true
      }
    }
    for (const id of drop) attachedAt.delete(id)
    if (drop.size > 0) await mutateTickets($, list => list.filter(ticket => !drop.has(ticket.id)))
    if (lapsed) void $.ui.toast('Pytest sırası alınmadığı için geçti; komutu yeniden çalıştırınca yeniden sıraya girersin.')

    let entries = await queueEntries($, now)
    const head = entries.find(entry => entry.state === 'waiting')
    if (head && head.sessionId === link.sessionId && !deciding.has(head.id) && judge(entries, head, now).canGrant && (await outsideProcesses($, now)).length === 0) {
      const list = await mutateTickets($, held => changeTicket(held, head.id, ticket => (ticket.state === 'waiting' ? setState(ticket, 'granted', now) : ticket)))
      const mine = list.find(ticket => ticket.id === head.id)
      if (mine?.state === 'granted' && mine.grantedAt === now) wake($, mine)
      entries = await queueEntries($, now)
    } else await writeQueue($, now)

    const first = entries.find(entry => entry.sessionId === link?.sessionId && entry.state === 'waiting')
    const status = first ? statusText(judge(entries, first, now).position) : undefined
    if (status !== lastStatus) {
      lastStatus = status
      $.ui.status(status)
    }
    const outsiders = processSeen && now - processSeen.at < OUTSIDERS_SHOWN_MS ? (processSeen.hits ?? []) : []
    const next: QueueBoard = { entries, outsiders, news: newsNow }
    if (JSON.stringify(next) !== JSON.stringify(await read($, queueBoard))) await update($, queueBoard, () => next)
  } finally {
    queueBusy = false
  }
}

// The chats on another branch are told the main branch moved: only the chat that wrote
// the merge down tells, so each merge is told once.
async function announceMerge($: EngineInterface, event: MergeEvent): Promise<void> {
  if (!config) return
  const text = mergeNewsText(event, (await read($, queueBoard)).entries.length, config)
  const main = config.mainBranch
  const failed = (error: unknown): void => $.ui.log(`Merge haberi iletilemedi: ${errorText(error)}`)
  for (const peer of (await read($, live)).peers) {
    if (!peer.repo || !needsNews(peer.repo.branch, event, main)) continue
    const sent = await $.session.send({ to: { sessionId: peer.sessionId }, text }).catch((error: unknown) => ({ isDelivered: false, reason: errorText(error) }))
    if (!sent.isDelivered) failed(sent.reason)
  }
  if (repo && needsNews(repo.branch, event, main)) void $.prompt.submit({ text, wait: false }).catch(failed)
}

// Asks the remote what main is now and, when it moved, which pull request moved it.
async function pollMain($: EngineInterface, file: MergesFile, now: number): Promise<MergesFile> {
  if (!repo || !config?.repo) return file
  const ran = await $.process.run(['git', '-C', repo.top, 'ls-remote', 'origin', `refs/heads/${config.mainBranch}`], { timeoutMs: 20000 }).catch(() => null)
  const sha = ran && ran.exitCode === 0 ? parseRemoteSha(ran.stdout, config.mainBranch) : null
  const checked = { ...file, checkedAt: now }
  if (!sha) {
    logOnce($, 'ls-remote', 'main dalının sürümü uzaktan okunamadı; merge haberi bekliyor.')

    return checked
  }
  if (!file.mainSha) return { ...checked, mainSha: sha }
  if (sha === file.mainSha) return checked
  const listed = await $.process.run(mergeListArgv(config.repo), { timeoutMs: 20000 }).catch(() => null)
  if (!listed || listed.exitCode !== 0) {
    logOnce($, 'gh-pr-list', 'Birleşen PR listesi okunamadı; merge haberi bekliyor.')

    return checked
  }
  const pr = pickMerged(parsePrList(listed.stdout), sha)
  // Main moved without a pull request: nothing to tell.
  if (!pr) return { ...checked, mainSha: sha }
  const event = toEvent(pr, sha, now)
  await announceMerge($, event).catch((error: unknown) => $.ui.log(`Merge haberi iletilemedi: ${errorText(error)}`))

  return withEvent({ ...checked, mainSha: sha }, event, now)
}

// The shared merge file, once a tick for a chat in the project: it polls the remote when
// the last poll is old. Two steps, so two chats do not both poll: write a claim, and poll
// on the next tick only if the claim still stands.
async function tendMerges($: EngineInterface, now: number): Promise<void> {
  if (!link || mergeBusy) return
  if (!repo || !config?.repo) {
    newsNow = []

    return
  }
  mergeBusy = true
  try {
    const path = mergesPath(link.dir)
    const text = await $.fs.read(path).catch(() => '')
    let file = parseMerges(typeof text === 'string' ? text : '')
    if (mergeClaim !== null) {
      const stands = file.checkedBy === link.sessionId && file.checkedAt === mergeClaim
      mergeClaim = null
      if (stands) {
        file = await pollMain($, file, now)
        await $.fs.write(path, mergesText({ ...file, checkedBy: link.sessionId }))
      }
    } else if (now - file.checkedAt >= MERGE_POLL_MS) {
      mergeClaim = now
      await $.fs.write(path, mergesText({ ...file, checkedAt: now, checkedBy: link.sessionId }))
    }
    newsNow = recentEvents(file, now)
  } finally {
    mergeBusy = false
  }
}

// This chat merged a pull request: the next tick asks the remote at once.
async function nudgeMerges($: EngineInterface): Promise<void> {
  if (!link || !repo || !config?.repo) return
  const text = await $.fs.read(mergesPath(link.dir)).catch(() => '')
  await $.fs.write(mergesPath(link.dir), mergesText({ ...parseMerges(typeof text === 'string' ? text : ''), checkedAt: 0 }))
}

// The queue and the merge file say nothing of a chat that is gone.
async function leaveQueue($: EngineInterface, now: number): Promise<void> {
  await writeQueue($, now, true).catch(() => undefined)
  await update($, queueTickets, () => [])
  inflight.clear()
  if (lastStatus !== undefined) {
    lastStatus = undefined
    $.ui.status(undefined)
  }
}

// ---- Background jobs: this chat's, and every other chat's through its slot ----------

const stopsPath = (dir: string, sessionId: string): string => `${dir}/stop/${sessionId}.json`
// Stop requests this chat already answered: task id → when the request was made.
const answeredStops = new Map<string, number>()
// Stops this pane asked of other chats, by job key: what the list says meanwhile.
const askedStops = new Map<string, number>()
// A stop asked of another chat shows as asked this long, then the job's own state again.
const ASKED_SHOWN_MS = 30 * 1000
// A job the engine's own list leaves out is taken as ended once it is this old: one
// started a moment ago may not be on it yet.
const SETTLE_MS = 5000

// The folder this session's background output goes to: beside a command's output file
// when one was seen, else looked for under the temp folder Claude Code writes in.
async function tasksDir($: EngineInterface): Promise<string | null> {
  if (!link) return null
  if (link.tasksDir) return link.tasksDir
  const known = (await read($, jobs)).find(job => job.kind !== 'agent' && job.output)?.output
  if (known) {
    link.tasksDir = dirOf(known)

    return link.tasksDir
  }
  const temp = (await $.env.get('TEMP')) || (await $.env.get('TMPDIR')) || (await $.env.get('TMP'))
  if (!temp) return null
  const root = `${temp}/claude`
  for (const entry of await $.fs.list(root).catch(() => [])) {
    if (entry.kind !== 'dir') continue
    const path = `${root}/${entry.name}/${link.sessionId}/tasks`
    if (await $.fs.exists(path).catch(() => false)) {
      link.tasksDir = path

      return path
    }
  }

  return null
}

// A subagent's transcript, beside the session's own: what its job view shows.
async function agentOutput($: EngineInterface, agentId: string): Promise<string | null> {
  const transcript = await findTranscript($)

  return transcript ? `${transcript.replace(/\.jsonl$/, '')}/subagents/agent-${agentId}.jsonl` : null
}

const workerName = async ($: EngineInterface, agentId: string | undefined): Promise<string> =>
  (await read($, workers)).find(worker => worker.id === (agentId ?? 'main'))?.name ?? 'Şef'

type NewJob = Pick<Job, 'id' | 'kind' | 'tool' | 'title' | 'command' | 'output' | 'by'>

async function addJob($: EngineInterface, job: NewJob): Promise<void> {
  const at = await $.clock.now()
  const known = (await read($, jobs)).find(one => one.id === job.id)
  // Seen again while it runs, it keeps its start; seen again after it ended (a
  // subagent resumed in the background), it runs anew.
  const startedAt = known && isLive(known.status) ? known.startedAt : at
  const fresh: Job = { ...job, startedAt, endedAt: null, status: 'running', summary: '' }
  await update($, jobs, list => withJob(list, fresh))
}

async function endJob($: EngineInterface, id: string, status: JobStatus, summary = ''): Promise<void> {
  const at = await $.clock.now()
  await update($, jobs, list => changeJob(list, id, job => ended(job, status, at, summary)))
}

// A Bash, PowerShell or Monitor call whose work goes on in the background: run with
// `run_in_background`, moved there by hand or by its timeout, or a monitor.
async function noteBackground(
  $: EngineInterface,
  tool: string,
  input: unknown,
  result: unknown,
  text: string | undefined,
  agentId: string | undefined,
): Promise<void> {
  const record = (result ?? {}) as { backgroundTaskId?: unknown; taskId?: unknown }
  const id = tool === 'Monitor' ? record.taskId : record.backgroundTaskId
  if (typeof id !== 'string' || !id) return
  const fields = input as { command?: unknown; description?: unknown }
  const command = typeof fields.command === 'string' ? fields.command : ''
  const description = typeof fields.description === 'string' ? fields.description : ''
  let output = outputPathFrom(text)
  if (output && link && !link.tasksDir) link.tasksDir = dirOf(output)
  if (!output) {
    const dir = await tasksDir($)
    output = dir ? `${dir}/${id}.output` : null
  }
  await addJob($, {
    id,
    kind: tool === 'Monitor' ? 'monitor' : 'shell',
    tool,
    title: clip(description || headline(command) || id, 80),
    command: command.slice(0, 1000),
    output,
    by: await workerName($, agentId),
  })
}

type RunningTask = { id: string; type: string; description: string; command?: string }

const KIND_OF_TASK: Record<string, JobKind> = { shell: 'shell', monitor: 'monitor', subagent: 'agent' }
const TOOL_OF_KIND: Record<JobKind, string> = { shell: 'Bash', monitor: 'Monitor', agent: 'Agent' }

// The engine's own list of the work it still runs, as a main-loop turn ends: a job
// not on it has ended, though no notification said so; one this chat never saw start
// (moved to the background by hand, or started under an older version) joins.
async function reconcileJobs($: EngineInterface, running: readonly RunningTask[]): Promise<void> {
  const now = await $.clock.now()
  const ids = new Set(running.map(task => task.id))
  for (const job of await read($, jobs)) {
    if (job.status === 'running' && !ids.has(job.id) && now - job.startedAt >= SETTLE_MS) await endJob($, job.id, 'ended')
  }
  const known = new Set((await read($, jobs)).map(job => job.id))
  for (const task of running) {
    const kind = KIND_OF_TASK[task.type]
    if (known.has(task.id) || !kind) continue
    const dir = kind === 'agent' ? null : await tasksDir($)
    await addJob($, {
      id: task.id,
      kind,
      tool: TOOL_OF_KIND[kind],
      title: clip(task.description || headline(task.command ?? '') || task.id, 80),
      command: (task.command ?? task.description).slice(0, 1000),
      output: kind === 'agent' ? await agentOutput($, task.id) : dir ? `${dir}/${task.id}.output` : null,
      by: 'Şef',
    })
  }
}

// Stops one of this chat's jobs as the model would, with TaskStop: an error's text,
// or null once it stopped (or had already ended).
async function stopOwnJob($: EngineInterface, id: string): Promise<string | null> {
  const job = (await read($, jobs)).find(one => one.id === id)
  if (!job || !isLive(job.status)) return null
  await update($, jobs, list => changeJob(list, id, one => ({ ...one, status: 'stopping' })))
  let failure: string
  try {
    const ran = await $.tool.call({ tool: 'TaskStop', task_id: id })
    if (ran.deny === undefined && !ran.isError) {
      await endJob($, id, 'killed', 'Piksel Ofis panelinden durduruldu.')

      return null
    }
    failure = ran.deny ?? ran.text ?? 'TaskStop bir hata döndürdü.'
  } catch (error) {
    failure = errorText(error)
  }
  // A task the engine no longer runs has ended by itself.
  if (/not found|no (running |such )?(background )?task|not running|already (stopped|finished|completed)/i.test(failure)) {
    await endJob($, id, 'ended')

    return null
  }
  await update($, jobs, list => changeJob(list, id, one => (one.status === 'stopping' ? { ...one, status: 'running' } : one)))

  return failure
}

// What a job's chat runs each tick: its subagents' standing, the stops other chats
// asked of it, and the finished jobs that aged off the list.
async function tendJobs($: EngineInterface, now: number): Promise<void> {
  if (!link) return
  const own = await read($, jobs)
  if (own.some(job => job.kind === 'agent' && job.status === 'running')) {
    const agents = await $.agent.list().catch(() => [])
    for (const job of own) {
      if (job.kind !== 'agent' || job.status !== 'running') continue
      const status = agents.find(agent => agent.id === job.id)?.status
      if (status === 'completed' || status === 'failed' || status === 'killed') await endJob($, job.id, status)
    }
  }
  const text = await $.fs.read(stopsPath(link.dir, link.sessionId)).catch(() => '')
  if (typeof text === 'string' && text) {
    for (const [id, at] of Object.entries(parseStops(text))) {
      if (now - at > STOP_REQUEST_MS || answeredStops.get(id) === at) continue
      answeredStops.set(id, at)
      const job = own.find(one => one.id === id)
      if (!job || !isLive(job.status)) continue
      const failed = await stopOwnJob($, id)
      if (failed) $.ui.log(`Arka plan işi durdurulamadı (${job.title}): ${failed}`)
      else void $.ui.toast(`Başka bir sohbetin panelinden durduruldu: ${job.title}`)
    }
  }
  const before = await read($, jobs)
  const kept = prunedJobs(before, now)
  if (kept.length !== before.length) await update($, jobs, () => kept)
}

// Every chat's jobs as the list shows them.
async function allJobs($: EngineInterface): Promise<SharedJob[]> {
  const held = await read($, live)
  const crew = await read($, workers)
  const info = await read($, board)
  const mine = (await read($, jobs)).map(
    (job): SharedJob => ({
      ...job,
      sessionId: link?.sessionId ?? 'bu-sohbet',
      label: held.slot === null ? '' : `#${held.slot + 1}`,
      chat: info.name || info.purpose || 'bu sohbet',
      isOwn: true,
      isChatIdle: !crew.some(worker => worker.status === 'working'),
    }),
  )
  const theirs = held.peers.flatMap(peer =>
    (peer.jobs ?? []).map(
      (job): SharedJob => ({
        ...job,
        sessionId: peer.sessionId,
        label: `#${peer.slot + 1}`,
        chat: titleOf(peer),
        isOwn: false,
        isChatIdle: !peer.workers.some(worker => worker.status === 'working'),
      }),
    ),
  )

  return sortedJobs([...mine, ...theirs])
}

async function viewingLiveJob($: EngineInterface): Promise<boolean> {
  const view = await read($, jobView)
  if (!view.key) return false
  const job = (await allJobs($)).find(one => jobKey(one) === view.key)

  return !!job && isLive(job.status)
}

// Stops a job: this chat's at once, another chat's by a request its own chat answers
// on its next tick (only a session can stop its own tasks).
async function stopJob($: EngineInterface, job: SharedJob): Promise<void> {
  await update($, jobView, view => ({ ...view, confirm: 0 as const }))
  if (job.isOwn) {
    const failed = await stopOwnJob($, job.id)
    void $.ui.toast(failed ? `Durdurulamadı: ${failed}` : `Durduruldu: ${job.title}`)

    return
  }
  if (!link) return
  const path = stopsPath(link.dir, job.sessionId)
  const before = await $.fs.read(path).catch(() => '')
  const asked = typeof before === 'string' ? parseStops(before) : {}
  const now = await $.clock.now()
  const kept = Object.fromEntries(Object.entries(asked).filter(([, at]) => now - at < STOP_REQUEST_MS))
  try {
    await $.fs.write(path, JSON.stringify({ ...kept, [job.id]: now }))
  } catch (error) {
    void $.ui.toast(`Durdurma isteği yazılamadı: ${errorText(error)}`)

    return
  }
  askedStops.set(jobKey(job), now)
  void $.ui.toast(`${job.label} sohbetine durdurma isteği gönderildi: ${job.title}`)
  $.ui.invalidate('ui.render')
}

type OutputShown = { text: string; page: number; pages: number; note: string; writtenAt: number | null }

// One page of a job's output, read from its file now: the owner's chat is not asked.
async function readOutput($: EngineInterface, job: Job, page: number): Promise<OutputShown> {
  const empty = (note: string): OutputShown => ({ text: '', page: 0, pages: 1, note, writtenAt: null })
  if (!job.output) return empty('Bu işin çıktı dosyası bilinmiyor.')
  const stat = await $.fs.stat(job.output).catch(() => null)
  if (!stat || stat.kind !== 'file') return empty(isLive(job.status) ? 'Henüz çıktı yok.' : 'Çıktı dosyası artık yok.')
  const range = pageRange(stat.size, page)
  const raw = range.end > range.start ? await $.fs.read(job.output, { offset: range.start, length: range.end - range.start }) : ''
  const text = pageText(raw, range.start > 0, job.kind === 'agent')
  const note = text ? '' : isLive(job.status) ? 'Henüz çıktı yok.' : 'İş çıktı yazmadı.'

  return { text, page: range.page, pages: range.pages, note, writtenAt: stat.mtimeMs }
}

const JOB_MARKS: Record<JobStatus, string> = { running: '▶', stopping: '■', completed: '✓', failed: '✗', killed: '■', ended: '✓' }

// The job's state as its row reads: a stop asked of another chat shows until it lands.
function jobState(job: SharedJob, now: number): string {
  const asked = askedStops.get(jobKey(job))
  if (isLive(job.status) && asked !== undefined && now - asked < ASKED_SHOWN_MS) return 'durdurma istendi'
  const span = (job.endedAt ?? now) - job.startedAt

  return `${jobStatusWord(job.status)} · ${durationText(span)}`
}

async function openJob($: EngineInterface, job: SharedJob): Promise<void> {
  await update($, jobView, () => ({ key: jobKey(job), page: 0, confirm: 0 as const }))
  await $.ui.scroll({ to: 'start', in: PANE }).catch(() => undefined)
}

async function backToOffice($: EngineInterface): Promise<void> {
  await update($, jobView, () => OFFICE_VIEW)
  await $.ui.scroll({ to: 'start', in: PANE }).catch(() => undefined)
}

// ---- The group chat: the subagents' transcripts read as messages ---------------------

// The members as the workers list had them: each subagent it shows is taken as it is now,
// the others keep what they last had. Nobody is dropped: the list forgets finished helpers.
function crewUpdated(remembered: ChatMember[], live: Worker[]): ChatMember[] {
  const members = new Map(remembered.map(member => [member.id, member]))
  for (const worker of live) {
    if (worker.id === 'main') continue
    members.set(worker.id, { id: worker.id, name: worker.name, role: worker.role, status: worker.status })
  }

  return [...members.values()]
}

// What the chat shows of each member now: a member the workers list still has takes its
// status from there; one still marked working that left the list has finished.
function chatMembersNow(remembered: ChatMember[], live: Worker[]): ChatMember[] {
  return remembered.map(member => {
    const present = live.find(worker => worker.id === member.id)
    if (present) return { ...member, status: present.status }

    return member.status === 'working' ? { ...member, status: 'done' } : member
  })
}

// Writes the workers list's subagents into the chat's members, before the list forgets any.
async function rememberCrew($: EngineInterface): Promise<void> {
  const before = await read($, chatCrew)
  const after = crewUpdated(before, await read($, workers))
  if (JSON.stringify(after) !== JSON.stringify(before)) await update($, chatCrew, () => after)
}

// Every subagent's transcript read from where the last read stopped, its new bytes only.
// A file that shrank was replaced, so it is read again from its start.
async function refreshChat($: EngineInterface): Promise<void> {
  await rememberCrew($)
  const transcript = await findTranscript($)
  if (!transcript) return
  const dir = `${transcript.replace(/\.jsonl$/, '')}/subagents`
  let changed = false
  for (const entry of await $.fs.list(dir).catch(() => [])) {
    const match = /^agent-(.+)\.jsonl$/.exec(entry.name)
    if (!match || entry.kind !== 'file') continue
    const agentId = match[1] ?? ''
    const path = `${dir}/${entry.name}`
    const stat = await $.fs.stat(path).catch(() => null)
    if (!stat) continue
    const before = chatFeeds.get(agentId)
    let feed = before ?? newFeed(agentId)
    if (stat.size < feed.offset) feed = newFeed(agentId)
    // A long gap is read from its tail only; the line it cuts is skipped by the parser.
    const start = Math.max(feed.offset, stat.size - CHAT_CATCH_UP_BYTES)
    const length = stat.size - start
    if (length > 0) {
      const text = await $.fs.read(path, { offset: start, length }).catch((error: unknown) => {
        $.ui.log(`Sohbet dosyası okunamadı: ${errorText(error)}`)

        return null
      })
      if (typeof text !== 'string') continue
      feed = feedChat(start > feed.offset ? { ...feed, offset: start, carry: '' } : feed, text, length)
    }
    if (feed !== before) {
      chatFeeds.set(agentId, feed)
      changed = true
    }
  }
  if (!changed) return
  if ((await read($, chatView)).tab === 'chat') {
    const total = timeline([...chatFeeds.values()]).length
    await update($, chatView, view => ({ ...view, seen: total }))
    await $.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  }
  $.ui.invalidate('ui.render')
}

// Shows the office or the group chat; the chat's messages count as seen once it is shown.
async function showTab($: EngineInterface, tab: ChatView['tab']): Promise<void> {
  // The chat shows the latest at once, before its messages count as seen.
  if (tab === 'chat') await refreshChat($).catch((error: unknown) => $.ui.log(`Ekip sohbeti okunamadı: ${errorText(error)}`))
  const total = timeline([...chatFeeds.values()]).length
  await update($, chatView, view => ({ ...view, tab, seen: tab === 'chat' ? total : view.seen }))
  await $.ui.scroll({ to: tab === 'chat' ? 'end' : 'start', in: PANE }).catch(() => undefined)
}

// Clips a message for its bubble; line breaks stay, since the bubble draws Markdown.
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// " · HH:MM" in local time; nothing for a message whose time is unknown.
const when = (at: number): string => {
  if (at === 0) return ''
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')

  return ` · ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// The group chat as a messenger draws it: the manager's tasks to the right, each agent's
// texts to the left, its final report marked, its tool runs as a line between.
function chatElements(
  table: ReturnType<EngineInterface['ui']['resolve']>,
  $: EngineInterface,
  members: ChatMember[],
  feeds: ChatFeed[],
  view: ChatView,
) {
  const { Box, Text, Button, Markdown } = table
  const all = timeline(feeds)
  const order: string[] = []
  for (const entry of all) if (!order.includes(entry.agentId)) order.push(entry.agentId)
  const named = (id: string): ChatMember | undefined => members.find(member => member.id === id)
  const nameOf = (id: string): string => named(id)?.name ?? 'Yardımcı'
  const colorOf = (id: string): string => CHAT_COLORS[order.indexOf(id) % CHAT_COLORS.length] ?? 'text'
  // Each agent's last text: its report, once its work is over.
  const lastText = new Map<string, number>()
  all.forEach((entry, index) => {
    if (entry.kind === 'text') lastText.set(entry.agentId, index)
  })
  const messages = all.filter(entry => entry.kind !== 'tools').length
  const first = Math.max(0, all.length - view.limit)
  const shown = all.slice(first)

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold wrap="wrap">
        Ekip sohbeti · {order.length} ajan · {messages} mesaj
      </Text>
      {all.length === 0 && (
        <Text dimColor wrap="wrap">
          Henüz alt ajan çalışmadı. Müdür bir işi dağıttığında konuşmalar burada akar.
        </Text>
      )}
      {first > 0 && (
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          <Button
            key="sohbet-eski"
            onPress={() => void update($, chatView, held => ({ ...held, limit: held.limit + CHAT_PAGE }))}
          >
            ↑ Daha eski mesajlar ({first})
          </Button>
        </Box>
      )}
      {shown.map((entry, offset) => {
        const index = first + offset
        const key = `${entry.agentId}-${index}`
        if (entry.kind === 'tools') {
          return (
            <Box key={key} alignSelf="center">
              <Text dimColor wrap="wrap">
                · {nameOf(entry.agentId)}: {toolsLine(entry.counts)} ·
              </Text>
            </Box>
          )
        }
        if (entry.kind === 'task') {
          return (
            <Box key={key} flexDirection="column" alignSelf="flex-end" borderStyle="round" borderColor="ide" paddingX={1}>
              <Text bold wrap="wrap">
                Müdür → {nameOf(entry.agentId)}
                <Text dimColor>{when(entry.at)}</Text>
              </Text>
              <Markdown text={cut(entry.text, CHAT_CLIP)} />
            </Box>
          )
        }
        const member = named(entry.agentId)
        const finished = member?.status === 'done' || member?.status === 'error'
        const report = finished && lastText.get(entry.agentId) === index
        const color = report ? (member?.status === 'error' ? 'error' : 'success') : colorOf(entry.agentId)
        return (
          <Box key={key} flexDirection="column" alignSelf="flex-start" borderStyle="round" borderColor={color} paddingX={1}>
            <Text bold color={color} wrap="wrap">
              {report ? (member?.status === 'error' ? `⚠ ${nameOf(entry.agentId)} · hata` : `📋 ${nameOf(entry.agentId)} · rapor`) : nameOf(entry.agentId)}
              {!report && member?.role && <Text dimColor> · {member.role}</Text>}
              <Text dimColor>{when(entry.at)}</Text>
            </Text>
            <Markdown text={cut(entry.text, report ? CHAT_REPORT_CLIP : CHAT_CLIP)} />
          </Box>
        )
      })}
      {all.length > 0 && (
        <Button key="sohbet-sona" dimColor onPress={() => void $.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)}>
          Sona git ↓
        </Button>
      )}
    </Box>
  )
}

// ---- A newer version on disk ---------------------------------------------------------

async function manifestVersion($: EngineInterface): Promise<string | null> {
  const text = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).catch(() => null)
  if (typeof text !== 'string') return null
  try {
    const version = (JSON.parse(text) as { version?: unknown }).version

    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

// A chat whose folder is not watched keeps the code it loaded: the pane says when the
// disk holds another version, and what takes it in.
async function checkVersion($: EngineInterface): Promise<void> {
  if (!loadedVersion) return
  const disk = await manifestVersion($)
  const next = disk && disk !== loadedVersion ? { loaded: loadedVersion, disk } : null
  if (JSON.stringify(next) !== JSON.stringify(await read($, newer))) await update($, newer, () => next)
}

// ---- The chat's title: the one Claude Code shows for the session --------------------

// Claude Code names a project's folder after its path, every other character a dash.
const projectFolder = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

async function findTranscript($: EngineInterface): Promise<string | null> {
  if (!link) return null
  if (link.transcript) return link.transcript
  const projects = `${link.configDir}/projects`
  const name = `${link.sessionId}.jsonl`
  const guess = `${projects}/${projectFolder(link.cwd)}/${name}`
  if (await $.fs.exists(guess).catch(() => false)) {
    link.transcript = guess

    return guess
  }
  // A folder named otherwise: looked for once per conversation.
  if (link.searched) return null
  link.searched = true
  for (const entry of await $.fs.list(projects).catch(() => [])) {
    if (entry.kind !== 'dir') continue
    const path = `${projects}/${entry.name}/${name}`
    if (await $.fs.exists(path).catch(() => false)) {
      link.transcript = path

      return path
    }
  }

  return null
}

// The board carries the session's title as the chat's name; a transcript too large to
// read keeps the title it had.
async function refreshTitle($: EngineInterface): Promise<void> {
  const path = await findTranscript($)
  if (!path) return
  const text = await $.fs.read(path).catch(() => null)
  if (typeof text !== 'string') return
  const title = clip(transcriptTitle(text), 80)
  if (title && title !== (await read($, board)).name) await changeBoard($, info => ({ ...info, name: title }))
}

// ---- The drawing ---------------------------------------------------------------------

// How long a chat with nobody at work has waited: null while anyone in it works,
// Infinity for a chat that never said when it was last active.
function waitedMs(crew: Worker[], since: number | undefined, now: number): number | null {
  if (crew.some(worker => worker.status === 'working')) return null
  const last = since ?? Math.max(0, ...crew.map(worker => worker.startedAt))

  return last > 0 ? Math.max(0, now - last) : Number.POSITIVE_INFINITY
}

// This chat and the others still in the office: a chat that waited past the limit
// has left, though its window may still be open. This chat never leaves its own pane.
function teamsOf(own: Worker[], info: BoardInfo, held: Live, since: number, now: number): Team[] {
  const self: Team = {
    label: held.slot === null ? '' : `#${held.slot + 1}`,
    color: SELF_COLOR,
    isSelf: true,
    title: info.name || info.purpose,
    task: own.find(worker => worker.id === 'main')?.task ?? '',
    files: info.files.length,
    workers: own,
    waitingMs: waitedMs(own, since || now, now),
  }
  const others: Team[] = []
  for (const peer of held.peers) {
    const waiting = waitedMs(peer.workers, peer.activeAt, now)
    if (waiting !== null && waiting >= LEAVE_AFTER_MS) continue
    others.push({
      label: `#${peer.slot + 1}`,
      color: TEAM_COLORS[others.length % TEAM_COLORS.length] ?? SELF_COLOR,
      isSelf: false,
      title: peer.name || peer.purpose,
      task: peer.task,
      files: peer.files.length,
      workers: peer.workers,
      waitingMs: waiting,
    })
  }

  return [self, ...others]
}

// What the model reads after it changes a file: the board, only when it changed since
// the model last read it. A turn that only reads or talks is told nothing.
async function freshNote($: EngineInterface): Promise<string | null> {
  const held = await read($, live)
  const label = held.slot === null ? '' : `#${held.slot + 1}`
  const now = await $.clock.now()
  const info = await read($, board)
  const past = await read($, history)
  // Compared by who is there and which files they changed, not by status, task or age,
  // and without the how-to line, which is said once.
  const bare = boardNote(label, info, held.peers, past, now, false)
  if (!bare) return null
  const signature = boardSignature(label, held.peers, past, now)
  if (signature === lastNote) return null
  lastNote = signature
  const note = howToSaid ? bare : boardNote(label, info, held.peers, past, now, true)
  howToSaid = true

  return note
}

// The conversation was summarized: what the model had read of the board is gone.
function forgetNotes(): void {
  lastNote = ''
  howToSaid = false
  notedAt.clear()
}

async function compactNow($: EngineInterface): Promise<void> {
  const instructions = compactInstructions(await read($, board), link?.project ?? '') ?? undefined
  try {
    const done = await $.session.compact(instructions ? { instructions } : {})
    if ('skip' in done && typeof done.skip === 'string') {
      void $.ui.toast(`Sıkıştırılmadı: ${done.skip}`)

      return
    }
    forgetNotes()
    compactHinted = false
    void $.ui.toast('Sohbet pano özetiyle sıkıştırıldı.')
  } catch (error) {
    const busy = (await read($, workers)).find(worker => worker.id === 'main')?.status === 'working'
    void $.ui.toast(busy ? 'Şef çalışırken sıkıştırılamaz; iş bitince yeniden dene.' : `Sıkıştırılamadı: ${errorText(error)}`)
  }
}

function cacheGauge(stats: { lastResponseAt: number | null; last: Parameters<typeof hitPercent>[0] }, ttl: number | null, now: number): CacheGauge {
  const heat = warmth(stats.lastResponseAt, ttl, now)

  return { state: heat.state, text: warmthText(heat), hit: hitPercent(stats.last) }
}

const editedPath = (input: unknown): string | null => {
  const fields = input as { file_path?: unknown; notebook_path?: unknown }
  const path = fields.file_path ?? fields.notebook_path

  return typeof path === 'string' && path ? path : null
}

type TurnUsageLike = Parameters<typeof fromUsage>[0]

// A main-loop turn's tokens: the cache's clock, and the lifetime a long pause reveals.
async function countTurn($: EngineInterface, agentId: string | undefined, used: TurnUsageLike | undefined): Promise<void> {
  if (agentId !== undefined || !used) return
  const turn = fromUsage(used)
  const now = await $.clock.now()
  const before = (await read($, tokens)).lastResponseAt
  if (before !== null && turnStartedAt > before) {
    const ttl = learnTtl(turnStartedAt - before, contextAtStart, turn)
    if (ttl !== null && ttl !== (await read($, cacheTtl))) {
      await update($, cacheTtl, () => ttl)
      await $.store.set(STORE_TTL, ttl)
    }
  }
  await update($, tokens, stats => withTurn(stats, turn, now))
  const percent = (await $.session.usage()).context.percent ?? 0
  if (percent >= COMPACT_HINT_PERCENT && !compactHinted) {
    compactHinted = true
    void $.ui.toast(`Bağlam %${percent}: Piksel Ofis panelinden pano özetiyle sıkıştırabilirsin.`)
  }
}

// The refusal for an Agent call another chat's recent report already answers, once
// per report and brief; null lets the subagent start.
async function agentHeld($: EngineInterface, input: unknown): Promise<string | null> {
  if (!link) return null
  const fields = input as { description?: unknown; prompt?: unknown; subagent_type?: unknown }
  if (fields.subagent_type === 'fork') return null
  const description = typeof fields.description === 'string' ? fields.description : ''
  const prompt = typeof fields.prompt === 'string' ? fields.prompt : ''
  const now = await $.clock.now()
  const found = matchingFinding(`${description} ${prompt}`, link.project, await readFindings($, now), now)
  if (!found) return null
  const key = `${found.id}|${description}`
  if (heldAgents.has(key)) return null
  heldAgents.add(key)

  return findingText(found, now)
}

async function sendToChat($: EngineInterface, to: string, text: string): Promise<string> {
  const held = await read($, live)
  const wanted = to.trim().toLowerCase().replace(/^#?/, '#')
  const byName = to.trim().toLowerCase()
  const peer = held.peers.find(one => `#${one.slot + 1}` === wanted || titleOf(one).toLowerCase() === byName)
  if (!peer) {
    const known = held.peers.map(one => `#${one.slot + 1} "${titleOf(one)}"`).join(', ')

    return `Böyle bir sohbet şu an çalışmıyor: ${to}. Çalışanlar: ${known || 'yok'}.`
  }
  const sent = await $.session.send({ to: { sessionId: peer.sessionId }, text })
  if (!sent.isDelivered) return `#${peer.slot + 1} sohbetine iletilemedi: ${sent.reason}`

  return `#${peer.slot + 1} "${titleOf(peer)}" sohbetine iletildi.`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    resetQueueState()
    await $.command.register({ name: 'ofis', description: 'Piksel Ofis panelini aç' })
    const now = await $.session.usage()
    // The start reading may come from an old response: its age is unknown.
    const started = toUsage(now.context, now.rateLimits, now.cost, 0)
    await update($, usage, () => started)
    // Shared with the other chats on the first tick, once the live folder is known.
    await update($, sharedLimits, known => mergeLimits(known, started.limits))
    loadedVersion = await manifestVersion($)
    await update($, newer, () => null)
    const storedTtl = await $.store.get(STORE_TTL).catch(() => undefined)
    if (typeof storedTtl === 'number') await update($, cacheTtl, () => storedTtl)
    void $.ui.open({ id: PANE, title: TITLE })
    await $.tool
      .register({
        name: 'ofis_mesaj',
        description:
          'Aynı makinede çalışan başka bir Claude sohbetine kısa mesaj gönderir. `to`: Piksel Ofis panosundaki sohbet numarası (#1, #2…) ya da adı.',
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: 'Sohbet numarası (#1) ya da panodaki adı' },
            text: { type: 'string', description: 'Mesaj; kısa ve kendi başına anlaşılır olsun' },
          },
          required: ['to', 'text'],
        },
        isDeferred: true,
      })
      .catch((error: unknown) => $.ui.log(`ofis_mesaj aracı kaydedilemedi: ${errorText(error)}`))
    try {
      const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
      if (home) {
        const cwd = await $.session.cwd()
        const sessionId = await $.session.id()
        const dir = `${home}/.claude/pixel-ofis-live`
        const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
        const at = await $.clock.now()
        // A reload keeps the time this chat was last active; a new chat starts waiting now.
        if ((await read($, activeAt)) === 0) await update($, activeAt, () => at)
        link = {
          dir,
          configDir,
          cwd,
          sessionId,
          project: baseName(cwd),
          startedAt: at,
          lastText: '',
          lastAt: 0,
          lastJournal: '',
          ticks: 0,
          failed: false,
          transcript: null,
          searched: false,
          tasksDir: null,
        }
        // A resumed chat finds its own entry again: its name and purpose stay.
        const before = await $.fs.read(journalPath(dir, sessionId)).catch(() => '')
        const past = typeof before === 'string' ? parseChronicle(before) : null
        if (past) {
          link.startedAt = past.startedAt
          const { name, purpose, tasks, files } = past
          await update($, board, info => (info.purpose ? info : { name, purpose, tasks, files }))
        }
        await loadConfig($).catch((error: unknown) => logOnce($, 'config', `Proje ayarı okunamadı: ${errorText(error)}`))
        startLive($)
        await refreshTitle($).catch((error: unknown) => $.ui.log(`Sohbet başlığı okunamadı: ${errorText(error)}`))
      }
    } catch (error) {
      $.ui.log(`Diğer sohbetler izlenemiyor: ${errorText(error)}`)
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    const { slot } = await read($, live)
    if (link && link.sessionId === e.sessionId) {
      await writeJournal($, true).catch(() => undefined)
      if (slot !== null) await writeSlot($, slot, await $.clock.now(), true).catch(() => undefined)
      await leaveQueue($, await $.clock.now()).catch(() => undefined)
      link.lastText = ''
      link.lastJournal = ''
    }
    if (e.reason === 'clear') {
      // The next conversation of this process is another chat: a board of its own.
      const at = await $.clock.now()
      await update($, board, () => EMPTY_BOARD)
      await update($, live, held => ({ ...held, slot: null }))
      await update($, tokens, () => EMPTY_TOKENS)
      await update($, activeAt, () => at)
      forgetNotes()
      heldWrites.clear()
      heldAgents.clear()
      briefs.clear()
      compactHinted = false
      if (link) link.startedAt = at
    } else {
      timer?.cancel()
      timer = null
    }

    return next(e)
  })

  on('command.run', { command: 'ofis' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE, focus: true })

    return { text: 'Piksel Ofis açıldı.' }
  })

  on('session.measure', async ($, e, next) => {
    const measured = toUsage(e.context, e.rateLimits, e.cost, await $.clock.now())
    await update($, usage, () => measured)
    await shareLimits($, measured.limits).catch((error: unknown) => $.ui.log(`Limitler paylaşılamadı: ${errorText(error)}`))

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    const at = await $.clock.now()
    if (e.agentId === undefined) {
      // A new request for the main session: the finished helpers go home. A turn a
      // background task's notification started keeps the task the chat was on.
      // The queue's and the merge news' messages are no task either.
      const isNotice = e.text.trimStart().startsWith('<task-notification>') || e.text.includes(QUEUE_MARK) || e.text.includes(NEWS_MARK)
      const current = (await read($, workers)).find(worker => worker.id === 'main')?.task ?? ''
      const task = isNotice ? current : clip(headline(e.text), 60)
      turnStartedAt = at
      contextAtStart = (await read($, usage))?.contextTokens ?? null
      await update($, activeAt, () => at)
      // The helpers about to be dropped keep their names and reports in the group chat.
      await rememberCrew($)
      await update($, workers, list =>
        list
          .filter(worker => worker.id === 'main' || worker.status === 'working')
          .map(
            (worker): Worker =>
              worker.id === 'main' ? { ...worker, status: 'working', station: 'board', tool: null, task, tools: 0, startedAt: at } : worker,
          ),
      )
      if (!isNotice) await changeBoard($, info => withTask(info, task))
    } else {
      const hire: Worker = { ...MAIN, id: e.agentId, name: 'Yardımcı', role: 'yardımcı', startedAt: at }
      await touch($, e.agentId, worker => ({ ...worker, status: 'working', station: 'board', tool: null }), hire)
    }

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    // A fork carries this chat's own context: its answer is no research for the others.
    if (started.agentId && !e.fork) briefs.set(started.agentId, { type: e.subagentType, description: e.description, prompt: e.prompt })
    if (started.agentId) {
      await hireHelper($, e.subagentType, e.description, started.agentId).catch((error: unknown) =>
        $.ui.log(`Ofis güncellenemedi: ${errorText(error)}`),
      )
    }
    const agentId = started.agentId
    if (agentId && e.background) {
      const job = async (): Promise<void> =>
        addJob($, {
          id: agentId,
          kind: 'agent',
          tool: 'Agent',
          title: clip(e.description || e.subagentType, 80),
          command: e.prompt.slice(0, 1000),
          output: await agentOutput($, agentId),
          by: await workerName($, e.parentAgentId),
        })
      await job().catch((error: unknown) => $.ui.log(`Arka plan işi kaydedilemedi: ${errorText(error)}`))
    }

    return started
  })

  // The pytest queue: a run waits for its turn, so only one pytest runs on the machine.
  // Registered before the bookkeeping hook below, so a refused run is no work of the chat's.
  // A guard that fails lets the run through: a broken queue must not stop the person's tests.
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    if (next.origin.plugin === $.plugin.name || !link) return next(e)
    const command = typeof (e as { command?: unknown }).command === 'string' ? (e as { command: string }).command : ''
    const call = config ? detectPytest(command) : null
    const turn = call ? await takeTurn($, e.agentId, call, command) : null
    if (turn && 'deny' in turn) return { deny: turn.deny }
    let ran: Awaited<ReturnType<typeof next>>
    try {
      ran = await next(e)
    } catch (error) {
      if (turn) await finishRun($, turn.id, null).catch(() => undefined)
      throw error
    }
    if (turn) {
      const jobId = ran.deny === undefined && !ran.isError ? backgroundIdOf(ran.result) : null
      await finishRun($, turn.id, jobId).catch((error: unknown) => $.ui.log(`Pytest bileti kapatılamadı: ${errorText(error)}`))
    }
    if (ran.deny === undefined && !ran.isError && isPrMerge(command)) {
      await nudgeMerges($).catch((error: unknown) => $.ui.log(`Merge yoklaması istenemedi: ${errorText(error)}`))
    }

    return ran
  }).catch(($, e, next) => {
    $.ui.log(`Pytest kuyruğu çalışmadı, komut kuyruksuz koşuyor: ${next.error.message ?? next.error.kind}`)

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    // The pane's own calls (a stop the person asked for) are no work of the chat's.
    if (next.origin.plugin === $.plugin.name) return next(e)
    const id = e.agentId ?? 'main'
    const tool = String(e.tool)
    const at = await $.clock.now()
    const hire: Worker = { ...MAIN, id, name: 'Yardımcı', role: 'yardımcı', startedAt: at }
    // The drawing's bookkeeping must never hold up the tool itself.
    await touch($, id, worker => ({ ...worker, status: 'working', station: stationOf(tool), tool, tools: worker.tools + 1 }), hire).catch(
      (error: unknown) => $.ui.log(`Ofis güncellenemedi: ${errorText(error)}`),
    )

    // Research another chat already had done: offered once before a subagent starts.
    if (tool === 'Agent') {
      const held = await agentHeld($, e).catch(() => null)
      if (held) return { deny: held }
    }

    // The board's guard: a file changed lately by another chat is not overwritten
    // blind, and every file this chat changes goes on its board entry.
    const path = EDIT_TOOLS.has(tool) ? editedPath(e) : null
    const now = at
    const held = path ? await read($, live) : null
    const conflicts = path && held ? conflictsFor(path, held.peers, await read($, history), now) : []
    const key = path ? pathKey(path) : ''
    // Held back once per file: the model is shown what changed and asked to Edit.
    if (path && tool === 'Write' && conflicts.length > 0 && !heldWrites.has(key)) {
      heldWrites.add(key)

      return { deny: heldWriteText(conflicts, await fileDiff($, path), now) }
    }
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError && (tool === 'Bash' || tool === 'PowerShell' || tool === 'Monitor')) {
      await noteBackground($, tool, e, ran.result, ran.text, e.agentId).catch((error: unknown) =>
        $.ui.log(`Arka plan işi kaydedilemedi: ${errorText(error)}`),
      )
    }
    if (ran.deny !== undefined || ran.isError || !path) return ran
    await changeBoard($, info => ({ ...info, files: withFile(info.files, { path, at: now, tool }) })).catch((error: unknown) =>
      $.ui.log(`Pano güncellenemedi: ${errorText(error)}`),
    )
    const extra: string[] = []
    // The board, when the model first changes a file after it changed: not with
    // every prompt, so a turn that only reads or talks is not charged for it.
    if (e.agentId === undefined) {
      const note = await freshNote($).catch(() => null)
      if (note) extra.push(note)
    }
    if (conflicts.length > 0 && now - (notedAt.get(key) ?? -Infinity) >= CONFLICT_NOTE_MS) {
      notedAt.set(key, now)
      extra.push(conflictText(conflicts, now))
    }

    return extra.length > 0 ? { ...ran, context: [...(ran.context ?? []), ...extra] } : ran
  })

  // Every compaction of the main conversation, the engine's own included, is told
  // what the board knows, so its summary keeps the chat's purpose and files.
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    // The pane's own compaction carries them already.
    const told = e.instructions?.includes(COMPACT_MARK) ? null : compactInstructions(await read($, board), link?.project ?? '')
    const done = await next(told ? { ...e, instructions: [e.instructions, told].filter(Boolean).join('\n\n') } : e)
    if (e.trigger !== 'precompute' && !('skip' in done && typeof done.skip === 'string')) {
      forgetNotes()
      compactHinted = false
    }

    return done
  })

  on('tool.call', { tool: MESSAGE_TOOL }, async ($, e) => {
    const input = e as unknown as { to?: unknown; text?: unknown }
    const to = typeof input.to === 'string' ? input.to : ''
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!to || !text) return { result: '`to` ve `text` gerekli.' }

    return { result: await sendToChat($, to, text) }
  })

  // A background task's notification says how it ended.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification' || e.text.includes('<task-notification>')) {
      for (const notice of parseNotices(e.text)) {
        await endJob($, notice.id, notice.status, notice.summary).catch((error: unknown) =>
          $.ui.log(`Arka plan işinin sonu kaydedilemedi: ${errorText(error)}`),
        )
      }
    }

    return next(e)
  })

  // As the main loop stops, the engine lists the work it still runs in the background.
  on('classic.Stop', async ($, e, next) => {
    const running = e.background_tasks
    if (Array.isArray(running)) {
      await reconcileJobs($, running).catch((error: unknown) => $.ui.log(`Arka plan işleri denetlenemedi: ${errorText(error)}`))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId ?? 'main'
    const failed = e.reason === 'error' || e.reason === 'refusal'
    await countTurn($, e.agentId, e.usage).catch((error: unknown) => $.ui.log(`Token sayacı güncellenemedi: ${errorText(error)}`))
    if (e.agentId !== undefined && !failed && !e.isAborted && e.answer.trim().length >= MIN_FINDING_CHARS) {
      await saveFinding($, e.agentId, e.answer).catch((error: unknown) => $.ui.log(`Keşif kaydedilemedi: ${errorText(error)}`))
    }
    await touch($, id, worker => ({ ...worker, status: failed ? 'error' : id === 'main' ? 'idle' : 'done', station: 'coffee', tool: null }))
    if (e.agentId === undefined) {
      // The chat starts waiting for its next task; by now the session has its title.
      const at = await $.clock.now()
      await update($, activeAt, () => at)
      await refreshTitle($).catch((error: unknown) => $.ui.log(`Sohbet başlığı okunamadı: ${errorText(error)}`))
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Code } = table
    const view = await read($, jobView)
    const shownChat = await read($, chatView)
    const shared = await allJobs($)

    if (view.key) {
      const now = await $.clock.now()
      const job = shared.find(one => jobKey(one) === view.key)
      if (!job) {
        return (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row">
              <Button key="ofise-don" onPress={() => void backToOffice($)}>
                ← Ofise dön
              </Button>
            </Box>
            <Text dimColor wrap="wrap">
              Bu iş artık listede yok: sohbeti kapanmış ya da bitişinin üstünden yarım saat geçmiş olabilir.
            </Text>
          </Box>
        )
      }
      const shown = await readOutput($, job, view.page)
      const live = isLive(job.status)
      const asked = askedStops.get(jobKey(job))
      const isAsked = live && asked !== undefined && now - asked < ASKED_SHOWN_MS
      const owner = `${job.label ? `${job.label} ` : ''}${job.chat}${job.isOwn ? ' (bu sohbet)' : ''}`
      const writtenAgo = shown.writtenAt === null ? '' : ` · son çıktı ${durationText(now - shown.writtenAt)} önce`
      const page = (to: number): void => void update($, jobView, held => ({ ...held, page: to }))
      const confirm = (step: 0 | 1 | 2): void => void update($, jobView, held => ({ ...held, confirm: step }))

      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="ofise-don" onPress={() => void backToOffice($)}>
              ← Ofise dön
            </Button>
            {live && view.confirm === 0 && !isAsked && (
              <Button key="is-durdur" onPress={() => confirm(1)}>
                İşi durdur…
              </Button>
            )}
            <Button key="sona-git" dimColor onPress={() => void $.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)}>
              Sona git ↓
            </Button>
          </Box>
          <Text bold wrap="wrap">
            {JOB_MARKS[job.status]} {job.title}
          </Text>
          <Text dimColor wrap="wrap">
            {owner} · {KIND_WORDS[job.kind]} ({job.tool}) · {job.by} · {jobState(job, now)}
            {live ? writtenAgo : ''}
          </Text>
          {job.summary && <Text wrap="wrap">{job.summary}</Text>}
          {live && job.isChatIdle && !job.isOwn && (
            <Text color="warning" wrap="wrap">
              Bu işin sohbetinde şu an kimse çalışmıyor: iş unutulmuş olabilir.
            </Text>
          )}
          {live && view.confirm === 1 && (
            <Box flexDirection="column" gap={1}>
              <Text color="warning" wrap="wrap">
                “{job.title}” işini durdurmak istediğine emin misin?
              </Text>
              <Box flexDirection="row" gap={1}>
                <Button key="durdur-onay-1" onPress={() => confirm(2)}>
                  Evet, devam
                </Button>
                <Button key="durdur-vazgec" onPress={() => confirm(0)}>
                  Vazgeç
                </Button>
              </Box>
            </Box>
          )}
          {live && view.confirm === 2 && (
            <Box flexDirection="column" gap={1}>
              <Text color="error" wrap="wrap">
                Son onay: {owner} sohbetinin bu işi şimdi durdurulacak. Geri alınamaz; o sohbetin modeline işin durdurulduğu bildirilir.
              </Text>
              <Box flexDirection="row" gap={1}>
                <Button key="durdur-onay-2" variant="primary" onPress={() => void stopJob($, job)}>
                  Evet, durdur
                </Button>
                <Button key="durdur-vazgec" onPress={() => confirm(0)}>
                  Vazgeç
                </Button>
              </Box>
            </Box>
          )}
          {job.command && job.command !== job.title && (
            <Text dimColor wrap="wrap">
              {job.kind === 'agent' ? 'Görev' : 'Komut'}: {clip(job.command, 400)}
            </Text>
          )}
          {shown.pages > 1 && (
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              {shown.page < shown.pages - 1 && (
                <Button key="daha-eski" onPress={() => page(shown.page + 1)}>
                  ◀ Daha eski
                </Button>
              )}
              <Text dimColor>
                Sayfa {shown.pages - shown.page}/{shown.pages}
              </Text>
              {shown.page > 0 && (
                <Button key="daha-yeni" onPress={() => page(shown.page - 1)}>
                  Daha yeni ▶
                </Button>
              )}
              {shown.page > 1 && (
                <Button key="en-yeni" onPress={() => page(0)}>
                  En yeni
                </Button>
              )}
            </Box>
          )}
          {shown.text ? <Code source={shown.text} wrap="wrap" /> : <Text dimColor>{shown.note}</Text>}
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="ofise-don-alt" onPress={() => void backToOffice($)}>
              ← Ofise dön
            </Button>
            <Button key="basa-don" dimColor onPress={() => void $.ui.scroll({ to: 'start', in: PANE }).catch(() => undefined)}>
              Başa dön ↑
            </Button>
          </Box>
        </Box>
      )
    }

    // The tab bar: the office or the group chat; the chat's unread count is shown on the office tab.
    const feeds = [...chatFeeds.values()]
    const unread = shownChat.tab === 'office' ? Math.max(0, timeline(feeds).length - shownChat.seen) : 0
    const tabs = (
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        <Button key="sekme-ofis" variant={shownChat.tab === 'office' ? 'primary' : 'secondary'} onPress={() => void showTab($, 'office')}>
          🏢 Ofis
        </Button>
        <Button key="sekme-sohbet" variant={shownChat.tab === 'chat' ? 'primary' : 'secondary'} onPress={() => void showTab($, 'chat')}>
          {unread > 0 ? `💬 Ekip sohbeti (${unread})` : '💬 Ekip sohbeti'}
        </Button>
      </Box>
    )
    if (shownChat.tab === 'chat') {
      return (
        <Box flexDirection="column" gap={1}>
          {tabs}
          {chatElements(table, $, chatMembersNow(await read($, chatCrew), await read($, workers)), feeds, shownChat)}
        </Box>
      )
    }

    // The terminal has no Svg: it gets the office as text.
    // The surface decides, not `in`: a table answers for names it lacks too.
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    const now = await $.clock.now()
    const own = await read($, usage)
    // The limits are the account's: the latest any chat read, not only this one.
    const limits = currentLimits(mergeLimits(own?.limits ?? [], await read($, sharedLimits)), now)
    const meters = own ? { ...own, limits } : null
    const teams = teamsOf(await read($, workers), await read($, board), await read($, live), await read($, activeAt), now)
    const gauge = cacheGauge(await read($, tokens), await read($, cacheTtl), now)
    const percent = meters?.contextPercent ?? 0
    const fresh = await read($, newer)
    const runningCount = shared.filter(job => isLive(job.status)).length
    const queued = await read($, queueBoard)
    const news = queued.news.filter(one => now - one.at < MERGE_SHOWN_MS)
    const queueRunning = queued.entries.filter(entry => entry.state !== 'waiting').length
    const selfId = link?.sessionId

    return (
      <Box flexDirection="column" gap={1}>
        {tabs}
        {Svg ? (
          <Svg source={officeSvg(teams, meters, now, gauge)} alt={officeAlt(teams, meters, gauge)} />
        ) : (
          <Text dimColor>{officeAlt(teams, meters, gauge)}</Text>
        )}
        {fresh && (
          <Text dimColor wrap="wrap">
            Piksel Ofis {fresh.disk} hazır, bu sohbet hâlâ {fresh.loaded} sürümünde. Almak için sohbet sekmesini kapatıp geçmişten
            yeniden aç: yeniden açmak kendi başına istek göndermez, sohbet kaldığı yerden sürer.
          </Text>
        )}
        {percent >= COMPACT_OFFER_PERCENT && (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="sikistir" onPress={() => void compactNow($)}>
              Pano özetiyle sıkıştır (bağlam %{percent})
            </Button>
          </Box>
        )}
        {(queued.entries.length > 0 || queued.outsiders.length > 0 || news.length > 0) && (
          <Box flexDirection="column">
            {(queued.entries.length > 0 || queued.outsiders.length > 0) && (
              <Text bold wrap="wrap">
                🧪 Pytest kuyruğu · {queueRunning > 0 ? `${queueRunning} çalışıyor` : 'çalışan yok'}, {queued.entries.length - queueRunning} sırada
              </Text>
            )}
            {queued.entries.map(entry => (
              <Text key={`kuyruk-${entry.sessionId}-${entry.id}`} dimColor={entry.state === 'waiting'} wrap="wrap">
                {entry.state === 'running' ? '▶' : entry.state === 'granted' ? '●' : '⏳'} {entryLine(entry, now)}
                {entry.sessionId === selfId ? ' · bu sohbet' : ''}
              </Text>
            ))}
            {queued.outsiders.length > 0 && (
              <Text color="warning" wrap="wrap">
                ⚠ {outsidersText(queued.outsiders)}
              </Text>
            )}
            {news.map(one => (
              <Text key={`haber-${one.sha}`} dimColor wrap="wrap">
                📣 main ilerledi: #{one.number} {clip(one.title, 60)} · {agoText(now - one.at)}
              </Text>
            ))}
          </Box>
        )}
        {shared.length > 0 && (
          <Box flexDirection="column">
            <Text bold>
              Arka plan işleri · {runningCount > 0 ? `${runningCount} çalışıyor` : 'çalışan yok'}
            </Text>
            {shared.map(job => (
              <Button
                key={`is-${jobKey(job)}`}
                label={`${JOB_MARKS[job.status]} ${job.label ? `${job.label} ` : ''}${clip(job.title, 48)} · ${jobState(job, now)}${
                  isLive(job.status) && job.isChatIdle && !job.isOwn ? ' · sohbeti boşta' : ''
                }`}
                dimColor={!isLive(job.status)}
                onPress={() => void openJob($, job)}
              >
                {JOB_MARKS[job.status]} {job.label ? `${job.label} ` : ''}
                {clip(job.title, 48)}
                <Text dimColor> · {jobState(job, now)}</Text>
                {isLive(job.status) && job.isChatIdle && !job.isOwn ? <Text color="warning"> · sohbeti boşta</Text> : ''}
              </Button>
            ))}
          </Box>
        )}
      </Box>
    )
  })
}
