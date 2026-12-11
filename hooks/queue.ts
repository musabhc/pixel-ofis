import type { ProcessHit, QueueEntry, Ticket, TicketKind, TicketState } from '../types'
import { durationText } from './jobs'

// The pytest queue: one pytest at a time on the machine. Pure helpers; the hooks module
// keeps each chat's tickets, writes them to the shared folder and gates the tool calls.

// A chat's queue file older than this is no chat's any more.
export const QUEUE_STALE_MS = 45 * 1000
// A grant nobody took up in this time is void: the chat may be gone or have moved on.
export const GRANT_MS = 10 * 60 * 1000
// A run that long has been forgotten by whatever started it.
export const RUN_LIMIT_MS = 4 * 60 * 60 * 1000
// The process list is asked at most this often.
export const PROCESS_CHECK_MS = 6 * 1000
// The marker a woken chat's prompt carries, so the board does not take it for a task.
export const QUEUE_MARK = '[pytest kuyruğu]'

export const KIND_LABELS: Record<TicketKind, string> = {
  full: 'tam test',
  layout: 'taşma testi',
  other: 'pytest',
}

// ---- Telling a pytest run from a command that only mentions it ----------------------

export type PytestCall = { kind: TicketKind; dirHint: string | null }

// Splits a command line at `;`, `&&`, `||`, `|`, `&` and line breaks that stand outside
// quotes, into each part's words with the quotes taken off.
export function splitCommand(command: string): string[][] {
  const parts: string[][] = []
  let words: string[] = []
  let word = ''
  let isWord = false
  let quote: string | null = null
  const endWord = (): void => {
    if (isWord) words.push(word)
    word = ''
    isWord = false
  }
  const endPart = (): void => {
    endWord()
    if (words.length > 0) parts.push(words)
    words = []
  }
  for (let at = 0; at < command.length; at += 1) {
    const ch = command[at] ?? ''
    if (quote) {
      if (ch === quote) quote = null
      else word += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      isWord = true
    } else if (ch === ' ' || ch === '\t' || ch === '\r') endWord()
    else if (ch === '\n' || ch === ';') endPart()
    else if (ch === '&' || ch === '|') {
      if (command[at + 1] === ch) at += 1
      endPart()
    } else {
      word += ch
      isWord = true
    }
  }
  endPart()

  return parts
}

const baseName = (path: string): string => (path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path).toLowerCase()

const PYTEST_EXE = /^(pytest|py\.test)(\.exe)?$/
const PYTHON_EXE = /^(pythonw?\d*(\.\d+)*|py)(\.exe)?$/
const SHELL_EXE = /^(bash|sh|zsh|powershell|pwsh|cmd)(\.exe)?$/
const SHELL_FLAGS = new Set(['-c', '-command', '/c', '/k', '-lc'])
const WRAPPERS = new Set(['time', 'exec', 'nohup', 'command', 'call', 'sudo'])
// Runs that only print: a listing, an explanation, a help text.
const HARMLESS = new Set(['--list', '--why', '--help', '-h', '--collect-only', '--co', '--version', '--markers', '--fixtures'])
// The options that take their value as the next word.
const VALUED = new Set([
  '-k', '-m', '-p', '-o', '-c', '-n', '-W', '--tb', '--maxfail', '--durations', '--deselect', '--ignore', '--ignore-glob',
  '--junitxml', '--rootdir', '--basetemp', '--timeout', '--color', '--capture', '--import-mode', '--confcutdir', '--log-level',
])
const NARROWING = new Set(['-k', '-m', '--lf', '--last-failed', '--sw', '--stepwise', '--deselect'])

const isRedirect = (word: string): boolean => /^\d*>/.test(word) || /^\d*<$/.test(word)

// The words of a pytest run that are test paths: options, their values and redirections out.
function positionals(args: readonly string[]): string[] {
  const found: string[] = []
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at] ?? ''
    if (isRedirect(word)) {
      if (/^\d*>>?$/.test(word)) at += 1
      continue
    }
    if (word === '--') continue
    if (VALUED.has(word)) {
      at += 1
      continue
    }
    if (!word.startsWith('-')) found.push(word)
  }

  return found
}

const normTestPath = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')

function pytestKind(args: readonly string[]): TicketKind {
  const paths = positionals(args).map(normTestPath)
  if (paths.some(path => path.includes('test_layout_overflow'))) return 'layout'
  const narrowed = args.some(word => NARROWING.has(word))
  if (!narrowed && paths.length === 1 && paths[0] === 'tests') return 'full'

  return 'other'
}

function analyze(words: readonly string[]): { kind: TicketKind } | null {
  let at = 0
  while (at < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at] ?? '')) at += 1
  while (at < words.length && WRAPPERS.has((words[at] ?? '').toLowerCase())) at += 1
  const head = (words[at] ?? '').replace(/^[({]+/, '')
  if (!head) return null
  const exe = baseName(head)
  const rest = words.slice(at + 1)
  if (PYTEST_EXE.test(exe)) return rest.some(word => HARMLESS.has(word)) ? null : { kind: pytestKind(rest) }
  if (!PYTHON_EXE.test(exe)) return null
  for (let next = 0; next < rest.length; next += 1) {
    const word = rest[next] ?? ''
    if (word === '-m') {
      if (rest[next + 1] !== 'pytest') return null
      const args = rest.slice(next + 2)

      return args.some(one => HARMLESS.has(one)) ? null : { kind: pytestKind(args) }
    }
    if (word === '-c') return null
    if (word === '-X' || word === '-W') {
      next += 1
      continue
    }
    if (word.startsWith('-')) continue
    // The first plain word is a script, which is no pytest run of ours.
    return null
  }

  return null
}

// The folder a `cd`, `Set-Location` or `git -C` part moves to; null for any other part.
function moveOf(words: readonly string[]): string | null {
  const head = baseName(words[0] ?? '')
  if (['cd', 'chdir', 'pushd', 'set-location', 'sl'].includes(head)) {
    const target = words.slice(1).find(word => !/^(\/d|-path|-literalpath|-passthru)$/i.test(word))

    return target && target !== '-' ? target : null
  }
  if (head === 'git' || head === 'git.exe') {
    const at = words.indexOf('-C')

    return at > 0 && words[at + 1] ? (words[at + 1] ?? null) : null
  }

  return null
}

// The pytest run a Bash or PowerShell command makes, if it makes one: its kind and the
// folder it was pointed at by an earlier `cd` of the same command (null: the session's).
export function detectPytest(command: string, depth = 0): PytestCall | null {
  let dirHint: string | null = null
  for (const words of splitCommand(command)) {
    const moved = moveOf(words)
    if (moved) {
      dirHint = moved
      continue
    }
    const head = baseName((words[0] ?? '').replace(/^[({]+/, ''))
    if (depth < 2 && SHELL_EXE.test(head)) {
      const flag = words.findIndex((word, at) => at > 0 && SHELL_FLAGS.has(word.toLowerCase()))
      const inner = flag > 0 ? detectPytest(words.slice(flag + 1).join(' '), depth + 1) : null
      if (inner) return { kind: inner.kind, dirHint: inner.dirHint ?? dirHint }
      continue
    }
    const found = analyze(words)
    if (found) return { kind: found.kind, dirHint }
  }

  return null
}

// A folder a command named, as a path the machine reads: Git Bash's `/c/x` as `C:/x`,
// a relative one under the session's own folder.
export function resolveDir(hint: string, cwd: string): string {
  const drive = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(hint)
  const path = drive ? `${(drive[1] ?? '').toUpperCase()}:/${drive[2] ?? ''}` : hint
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\\\')) return path.replace(/\\/g, '/')
  const parts = `${cwd}/${path}`.replace(/\\/g, '/').split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '..') {
      if (out.length > 1) out.pop()
    } else if (part !== '.' && part !== '') out.push(part)
  }
  const lead = /^[A-Za-z]:/.test(parts[0] ?? '') ? '' : '/'

  return lead + out.join('/')
}

// ---- The queue files -----------------------------------------------------------------

export type QueueFile = { sessionId: string; label: string; chat: string; updatedAt: number; tickets: Ticket[]; ended?: true }

const KINDS = new Set<string>(['full', 'layout', 'other'])
const STATES = new Set<string>(['waiting', 'granted', 'running'])

function isTicket(value: unknown): value is Ticket {
  if (!value || typeof value !== 'object') return false
  const one = value as Record<string, unknown>

  return (
    typeof one.id === 'string' &&
    typeof one.kind === 'string' &&
    KINDS.has(one.kind) &&
    typeof one.command === 'string' &&
    typeof one.worktree === 'string' &&
    typeof one.requester === 'string' &&
    typeof one.state === 'string' &&
    STATES.has(one.state) &&
    typeof one.createdAt === 'number'
  )
}

// A chat's queue file; null when it is missing or written by something else.
export function parseQueueFile(text: string): QueueFile | null {
  try {
    const value = JSON.parse(text) as Partial<QueueFile>
    if (typeof value.sessionId !== 'string' || typeof value.updatedAt !== 'number' || !Array.isArray(value.tickets)) return null

    return {
      sessionId: value.sessionId,
      label: typeof value.label === 'string' ? value.label : '',
      chat: typeof value.chat === 'string' ? value.chat : '',
      updatedAt: value.updatedAt,
      tickets: value.tickets.filter(isTicket),
      ...(value.ended ? { ended: true as const } : {}),
    }
  } catch {
    return null
  }
}

export const queueFileText = (file: QueueFile): string => JSON.stringify(file)

// Every ticket of the chats still writing, in the order they are served: by when they
// were asked for, then by chat, then by id.
export function orderedEntries(files: readonly QueueFile[], now: number): QueueEntry[] {
  const entries = files
    .filter(file => !file.ended && now - file.updatedAt < QUEUE_STALE_MS)
    .flatMap(file => file.tickets.map((ticket): QueueEntry => ({ ...ticket, sessionId: file.sessionId, label: file.label, chat: file.chat })))

  return entries.sort((a, b) => a.createdAt - b.createdAt || a.sessionId.localeCompare(b.sessionId) || a.id.localeCompare(b.id))
}

export type Verdict = {
  // 1 is the run that goes now; the number of tickets before it, plus one.
  position: number
  ahead: QueueEntry[]
  // Nothing runs, no grant stands, and the ticket is the first of those waiting.
  canGrant: boolean
}

export function judge(entries: readonly QueueEntry[], mine: { sessionId: string; id: string }, now: number): Verdict {
  const isMine = (entry: QueueEntry): boolean => entry.sessionId === mine.sessionId && entry.id === mine.id
  const at = entries.findIndex(isMine)
  const ahead = at < 0 ? [...entries] : entries.slice(0, at)
  const busy = entries.some(
    entry =>
      !isMine(entry) &&
      (entry.state === 'running' || (entry.state === 'granted' && now - (entry.grantedAt ?? entry.createdAt) < GRANT_MS)),
  )
  const head = entries.find(entry => entry.state === 'waiting')

  return { position: ahead.length + 1, ahead, canGrant: !busy && !!head && isMine(head) }
}

// ---- This chat's tickets -------------------------------------------------------------

export const newTicketId = (at: number, seq: number): string => `${at.toString(36)}-${seq}`

export const withoutTicket = (list: readonly Ticket[], id: string): Ticket[] => list.filter(ticket => ticket.id !== id)

export const changeTicket = (list: readonly Ticket[], id: string, change: (ticket: Ticket) => Ticket): Ticket[] =>
  list.map(ticket => (ticket.id === id ? change(ticket) : ticket))

export const setState = (ticket: Ticket, state: TicketState, at: number): Ticket =>
  state === 'granted' ? { ...ticket, state, grantedAt: at } : state === 'running' ? { ...ticket, state, startedAt: at } : { ...ticket, state }

// The id a result names when the run went on in the background.
export function backgroundIdOf(result: unknown): string | null {
  const id = (result as { backgroundTaskId?: unknown } | null | undefined)?.backgroundTaskId

  return typeof id === 'string' && id ? id : null
}

// ---- Processes outside the queue -----------------------------------------------------

// Python or pytest processes whose command line names pytest.
export const PROCESS_CHECK_ARGV: readonly string[] = [
  'powershell.exe',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  "$r = @(Get-CimInstance Win32_Process | Where-Object { ($_.Name -like 'python*' -or $_.Name -like 'pytest*') -and $_.CommandLine -match 'pytest' } | Select-Object ProcessId, Name, CommandLine); ConvertTo-Json -InputObject $r -Compress",
]

export function parseProcessHits(text: string): ProcessHit[] | null {
  try {
    const body: unknown = JSON.parse(text.trim() || '[]')
    const list = Array.isArray(body) ? body : [body]
    const hits: ProcessHit[] = []
    for (const one of list as Record<string, unknown>[]) {
      if (!one || typeof one !== 'object' || typeof one.ProcessId !== 'number') continue
      hits.push({
        pid: one.ProcessId,
        name: typeof one.Name === 'string' ? one.Name : '',
        command: typeof one.CommandLine === 'string' ? one.CommandLine.slice(0, 200) : '',
      })
    }

    return hits
  } catch {
    return null
  }
}

// ---- What is said ---------------------------------------------------------------------

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const STATE_WORDS: Record<TicketState, string> = { waiting: 'sırada', granted: 'sırası geldi', running: 'çalışıyor' }

// One ticket as a line: `#2 "Arama ekranı" · tam test · çalışıyor · 4 dk 12 sn`.
export function entryLine(entry: QueueEntry, now: number): string {
  const since = entry.state === 'running' ? (entry.startedAt ?? entry.createdAt) : entry.state === 'granted' ? (entry.grantedAt ?? entry.createdAt) : entry.createdAt

  return [
    `${entry.label ? `${entry.label} ` : ''}${entry.chat ? `"${clip(entry.chat, 40)}"` : ''}`.trim() || 'bir sohbet',
    KIND_LABELS[entry.kind],
    STATE_WORDS[entry.state],
    durationText(now - since),
  ].join(' · ')
}

export const outsidersText = (hits: readonly ProcessHit[]): string => `kuyruk dışı pytest çalışıyor (PID ${hits.map(hit => hit.pid).join(', ')})`

// The refusal a run gets when it is not its turn.
export function denyText(verdict: Verdict, now: number, outsiders: readonly ProcessHit[] = []): string {
  const lines = [`Pytest kuyruğunda sırada: ${verdict.position}. Aynı anda tek pytest koşar; bu komut henüz çalıştırılmadı.`]
  for (const entry of verdict.ahead.slice(0, 5)) lines.push(`Önünde: ${entryLine(entry, now)}`)
  if (outsiders.length > 0) lines.push(`Ayrıca ${outsidersText(outsiders)}; o bitmeden sıra verilmez.`)
  lines.push(
    'Tekrar deneme ve bekleme döngüsü kurma. Sıran gelince Piksel Ofis haber verecek; o zaman aynı komutu yeniden çalıştır. Bu arada pytest dışı işe devam et ya da turunu bitir.',
  )

  return lines.join('\n')
}

// What wakes the chat whose turn has come: the command as the ticket kept it (at most 300
// characters), with a note when the ticket had to cut it.
export const turnText = (ticket: Ticket): string =>
  `${QUEUE_MARK} Pytest sırası sende. Aynı komutu şimdi yeniden çalıştır: ${ticket.command}\n` +
  `${ticket.command.endsWith('…') ? 'Komut kısaltıldı; kendi özgün komutunu kullan.\n' : ''}` +
  `Sıra ${Math.round(GRANT_MS / 60000)} dakika içinde alınmazsa geçer.`

export const statusText = (position: number): string => `pytest sırada: ${position}.`
