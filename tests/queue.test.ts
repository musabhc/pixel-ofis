import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { needsNews, parseRemoteSha } from '../hooks/merges'
import { CONFIG_FILE, mergeNewsText, parseProjectConfig } from '../hooks/project'
import { detectPytest, resolveDir, turnText } from '../hooks/queue'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const MINUTE = 60 * 1000
const HOME = 'C:\\Users\\demo'
const LIVE = `${HOME}/.claude/pixel-ofis-live`
const TEMP_DIR = 'C:\\Users\\demo\\AppData\\Local\\Temp'
const TASKS = `${TEMP_DIR}\\claude\\h1\\me\\tasks`
const TOP = 'C:/work/demo-app'

const PANE = {
  plugin: 'pixel-ofis',
  component: 'Pane',
  requestId: 'pixel-ofis',
  props: { title: 'Piksel Ofis', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const USAGE = {
  startedAt: 0,
  context: { tokens: 62000, window: 200000, percent: 31 },
  rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt: '2026-12-11T14:00:00Z' }],
  cost: { usd: 1.25 },
}

const norm = (path: string): string => path.replace(/\//g, '\\')
const said = (result: { deny?: string; text?: string }): string => result.deny ?? String(result.text)
const bytes = new TextEncoder()

// ---- The command detector ------------------------------------------------------------

test('only a command that runs pytest is a queued run, whatever its kind', () => {
  const positive: [string, string][] = [
    ['python -m pytest tests/ -q --tb=short', 'full'],
    ['python -X utf8 -m pytest tests/ui/test_layout_overflow.py -q', 'layout'],
    ['cd /c/x/demo-app_ab && python -m pytest tests/core -q', 'other'],
    ['pytest -x tests/a.py', 'other'],
    ['python -m pytest tests/ -k login', 'other'],
    ['python -m pytest tests\\ -q 2>&1 | tail -5', 'full'],
    ['PYTHONUTF8=1 py -3 -m pytest tests/core', 'other'],
    ['& "C:\\Python\\python.exe" -m pytest tests/', 'full'],
    ['bash -c "cd /c/x && python -m pytest tests/geometry"', 'other'],
  ]
  for (const [command, kind] of positive) {
    expect(detectPytest(command)?.kind, command).toBe(kind)
  }
  const negative = [
    'python tools/run_checks.py',
    'pip install pytest',
    'python -m py_compile a.py',
    "Get-CimInstance Win32_Process | Where CommandLine -match 'pytest'",
    'grep -r pytest .',
    'echo pytest',
    'python -m pytest --collect-only -q',
    'python -m pytest --co tests/',
    'pytest --version',
    'git status',
    'python -c "import pytest"',
  ]
  for (const command of negative) {
    expect(detectPytest(command), command).toBeNull()
  }
})

test('the folder a command names is the one the run belongs to', () => {
  expect(detectPytest('cd /c/x/demo-app_ab && python -m pytest tests/core -q')?.dirHint).toBe('/c/x/demo-app_ab')
  expect(detectPytest('Set-Location C:\\w\\app; python -m pytest tests/')?.dirHint).toBe('C:\\w\\app')
  expect(detectPytest('git -C ../other status && python -m pytest tests/')?.dirHint).toBe('../other')
  expect(detectPytest('python -m pytest tests/')?.dirHint).toBeNull()
  expect(resolveDir('/c/x/demo-app_ab', 'C:\\work\\demo-app')).toBe('C:/x/demo-app_ab')
  expect(resolveDir('..\\other', 'C:\\work\\demo-app')).toBe('C:/work/other')
  expect(resolveDir('sub', 'C:\\work\\demo-app')).toBe('C:/work/demo-app/sub')
})

// ---- The engine beneath the plugin ---------------------------------------------------

type Run = { exitCode?: number; stdout?: string } | undefined

type State = {
  sha: string
  branch: string
  prs: string
  processes: string
  // The session's folder cannot be read: the queue's gate fails.
  cwdBroken: boolean
  // The queue files cannot be written: the gate fails after it made a ticket.
  writeBroken: boolean
}

const state = (): State => ({ sha: 'aaaaaaa1', branch: 'feat/me', prs: '[]', processes: '[]', cwdBroken: false, writeBroken: false })

// What git, gh and the process list answer for the project's checkout.
const answers = (s: State) => (argv: readonly string[]): Run => {
  if (argv[0] === 'powershell.exe') return { stdout: s.processes }
  if (argv[0] === 'gh') return { stdout: s.prs }
  if (argv[0] !== 'git') return undefined
  if (argv.includes('--show-toplevel')) return { stdout: `${TOP}\n` }
  if (argv.includes('--abbrev-ref')) return { stdout: `${s.branch}\n` }
  if (argv.includes('ls-remote')) return { stdout: `${s.sha}\trefs/heads/main\n` }

  return undefined
}

function world(on: On, files: Map<string, string>, s: State, tool?: (e: { tool: string } & Record<string, unknown>) => { result: unknown; text?: string } | undefined) {
  const submits: string[] = []
  const sendTo: { to: string; text: string }[] = []
  const statuses: (string | undefined)[] = []
  const logs: string[] = []
  // The commands that really ran: the ones the queue let through.
  const ran: string[] = []
  const toasts: string[] = []
  const run = answers(s)
  for (const [path, text] of [...files]) {
    files.delete(path)
    files.set(norm(path), text)
  }
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: HOME, TEMP: TEMP_DIR })
  mock.store(on)
  on('command.register', () => ({ value: { command: 'ofis' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(e.text)

    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    statuses.push(e.text)

    return { value: undefined }
  })
  on('session.usage', () => ({ value: USAGE as never }))
  on('session.id', () => ({ value: 'me' }))
  on('session.cwd', () => {
    if (s.cwdBroken) throw new Error('cwd gone')

    return { value: 'C:\\work\\demo-app' }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('process.run', (_, e) => {
    const out = run(e.argv)

    return { value: { exitCode: out?.exitCode ?? (out ? 0 : 128), stdout: out?.stdout ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', (_, e) => {
    const input = e as unknown as { tool: string } & Record<string, unknown>
    if (typeof input.command === 'string') ran.push(input.command)

    return tool?.(input) ?? { result: {} }
  })
  on('agent.list', () => ({ value: [] as never }))
  on('ui.scroll', () => ({}))
  on('classic.Stop', () => ({}))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => {
    submits.push(e.text)

    return { text: e.text }
  })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__pixel-ofis__${e.name}` } }))
  on('session.send', (_, e) => {
    sendTo.push({ to: String(e.to), text: e.text })

    return { isDelivered: true }
  })
  on('fs.list', (_, e) => {
    const dir = e.path.replace(/\\/g, '/')
    const entries = [...files.keys()]
      .filter(path => path.replace(/\\/g, '/').startsWith(`${dir}/`))
      .map(path => ({ name: path.replace(/\\/g, '/').slice(dir.length + 1), kind: 'file' as const, size: 1, mtimeMs: NOW, isLink: false }))
    if (entries.length === 0) throw new Error('ENOENT')

    return { value: entries }
  })
  on('fs.exists', (_, e) => ({ value: files.has(norm(e.path)) || [...files.keys()].some(path => path.startsWith(`${norm(e.path)}\\`)) }))
  on('fs.stat', (_, e) => {
    const text = files.get(norm(e.path))
    if (text === undefined) throw new Error('ENOENT')

    return { value: { kind: 'file' as const, size: bytes.encode(text).length, mtimeMs: NOW - 4000, isLink: false } }
  })
  on('fs.read', (_, e) => {
    const text = files.get(norm(e.path))
    if (text === undefined) throw new Error('ENOENT')

    return { value: text }
  })
  on('fs.write', (_, e) => {
    if (s.writeBroken && /[\\/]queue[\\/]/.test(e.path)) throw new Error('disk full')
    files.set(norm(e.path), e.text)

    return { value: undefined }
  })

  return { clock, files, submits, sendTo, statuses, logs, ran, toasts }
}

const MARKER = `${TOP}/pyproject.toml`
const CONFIG_PATH = `${HOME}/.claude/${CONFIG_FILE}`
const CONFIG = { marker: 'pyproject.toml', repo: 'demo/app' }
const QUEUE = (id: string): string => `${LIVE}/queue/${id}.json`
const MERGES = `${LIVE}/merges.json`
const FULL = 'cd C:/work/demo-app && python -m pytest tests/ -q --tb=short'

const ticket = (over: Record<string, unknown> = {}) => ({
  id: 'b1',
  kind: 'full',
  command: 'python -m pytest tests/ -q',
  worktree: TOP,
  requester: 'main',
  state: 'running',
  createdAt: NOW - MINUTE,
  startedAt: NOW - MINUTE,
  ...over,
})

// Another chat's queue file, as its own session writes it.
const theirs = (sessionId: string, updatedAt: number, tickets: unknown[]) =>
  JSON.stringify({ sessionId, label: sessionId === 'B' ? '#2' : '#3', chat: sessionId === 'B' ? 'Arama ekranı' : 'Giriş hatası', updatedAt, tickets })

const own = (files: Map<string, string>) => JSON.parse(files.get(norm(QUEUE('me'))) ?? '{"tickets":[]}') as { tickets: Record<string, unknown>[] }

// The checkout's files: the marker when it is the project's, and the person's project file
// (`config` false: none written, the features are off).
const start = (project = true, config: Record<string, unknown> | false = CONFIG) => {
  const files = new Map<string, string>()
  if (project) files.set(MARKER, '# project')
  if (config) files.set(CONFIG_PATH, JSON.stringify(config))

  return files
}

const SESSION = { cwd: '/', surface: 'vscode', isInteractive: true } as const

const bashInBackground = (id: string) => (e: { tool: string } & Record<string, unknown>) =>
  e.tool === 'Bash' && e.run_in_background
    ? {
        result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id },
        text: `Command running in background with ID: ${id}. Output is being written to: ${TASKS}\\${id}.output. You will be notified when it completes.`,
      }
    : undefined

// ---- Two chats, one pytest -----------------------------------------------------------

test('a second run waits behind another chat’s run, is woken when it ends and then runs', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  files.set(QUEUE('B'), theirs('B', NOW - 1000, [ticket()]))
  const { clock, submits, ran, statuses } = world(on, files, state())
  await $.session.start(SESSION)

  // Not its turn: the run is refused, with its place and who is ahead.
  const refused = await $.tool.call({ tool: 'Bash', command: FULL })
  const why = said(refused)
  expect(why).toContain('sırada: 2')
  expect(why).toContain('"Arama ekranı"')
  expect(why).toContain('tam test')
  expect(why).toContain('bekleme döngüsü kurma')
  expect(ran).toEqual([])
  expect(own(files).tickets.map(one => one.state)).toEqual(['waiting'])

  // The same command again, still not its turn: the same ticket, the same place.
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), [ticket()]))
  const again = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(said(again)).toContain('sırada: 2')
  expect(own(files).tickets).toHaveLength(1)

  // The pane lists both runs and the chat's place.
  await clock.advance(3000)
  expect(statuses.at(-1)).toBe('pytest sırada: 2.')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const lines = (await ui.find({ type: 'Text', text: /Pytest kuyruğu/ }))?.text ?? ''
  expect(lines).toContain('🧪 Pytest kuyruğu · 1 çalışıyor, 1 sırada')
  expect((await ui.find({ type: 'Text', text: /Arama ekranı/ }))?.text ?? '').toContain('▶')
  expect((await ui.find({ type: 'Text', text: /bu sohbet/ }))?.text ?? '').toContain('⏳')
  await ui.unmount()

  // The other chat's run ends: this chat's turn comes on the next tick, and it is told.
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), []))
  await clock.advance(3000)
  expect(own(files).tickets.map(one => one.state)).toEqual(['granted'])
  expect(submits).toHaveLength(1)
  expect(submits[0]).toContain('[pytest kuyruğu]')
  expect(submits[0]).toContain('Pytest sırası sende')
  expect(submits[0]).toContain('python -m pytest tests/')
  expect(statuses.at(-1)).toBeUndefined()

  // The same command now runs, and its ticket is gone once it ends.
  const go = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(go.isError).toBeUndefined()
  expect(ran).toEqual([FULL])
  expect(own(files).tickets).toEqual([])
})

test('a chat that asks while another waits longer goes behind it; one that is running holds the turn', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  const { clock, submits, ran } = world(on, files, state(), bashInBackground('b1'))
  await $.session.start(SESSION)
  await $.turn.start({ text: 'testleri koş', turnId: 't1' })

  // This chat runs first, in the background: its ticket stays, with the task's id.
  const first = await $.tool.call({ tool: 'Bash', command: FULL, run_in_background: true })
  expect(first.isError).toBeUndefined()
  expect(ran).toEqual([FULL])
  expect(own(files).tickets.map(one => [one.state, one.jobId])).toEqual([['running', 'b1']])
  await clock.advance(3000)
  expect(own(files).tickets).toHaveLength(1)

  // The other chat arrives and waits; so does this chat's next run, behind both.
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), [ticket({ id: 'b2', state: 'waiting', createdAt: clock.now() - 500, startedAt: undefined })]))
  const second = await $.tool.call({ tool: 'Bash', command: 'cd C:/work/demo-app && python -m pytest tests/core -q' })
  expect(said(second)).toContain('sırada: 3')
  expect(ran).toHaveLength(1)

  // The background run ends by its notification: its ticket goes, but the other chat,
  // waiting longer, is first. This chat is not woken.
  const notice =
    '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>'
  await $.prompt.submit({ text: notice, wait: false, origin: { kind: 'task-notification' } as never })
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), [ticket({ id: 'b2', state: 'waiting', createdAt: NOW + 2500, startedAt: undefined })]))
  await clock.advance(3000)
  expect(own(files).tickets.map(one => one.state)).toEqual(['waiting'])
  expect(own(files).tickets.map(one => one.kind)).toEqual(['other'])
  expect(submits.filter(text => text.includes('[pytest kuyruğu]'))).toEqual([])

  // The other chat has had its run: now this chat's turn.
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), []))
  await clock.advance(3000)
  expect(own(files).tickets.map(one => one.state)).toEqual(['granted'])
  expect(submits.filter(text => text.includes('[pytest kuyruğu]'))).toHaveLength(1)
})

test('a run that goes on in the background keeps its ticket until its notification, then frees the turn', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  const { clock } = world(on, files, state(), bashInBackground('b1'))
  await $.session.start(SESSION)
  await $.turn.start({ text: 'testleri koş', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: FULL, run_in_background: true })
  expect(own(files).tickets.map(one => [one.state, one.jobId])).toEqual([['running', 'b1']])

  // Long after it began, while the job still runs, the ticket stands.
  await clock.advance(MINUTE)
  expect(own(files).tickets).toHaveLength(1)

  const notice =
    '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>'
  await $.prompt.submit({ text: notice, wait: false, origin: { kind: 'task-notification' } as never })
  await clock.advance(3000)
  expect(own(files).tickets).toEqual([])
})

test('a run that is no pytest, or in another project, is never queued', async ($, on) => {
  const files = start(false)
  files.set(QUEUE('B'), theirs('B', NOW - 1000, [ticket()]))
  const { ran } = world(on, files, state())
  await $.session.start(SESSION)

  // Not the watched project (no marker): the other chat's run is no concern of it.
  const other = await $.tool.call({ tool: 'Bash', command: 'python -m pytest tests/ -q' })
  expect(other.isError).toBeUndefined()
  expect(ran).toHaveLength(1)
  expect(own(files).tickets).toEqual([])
})

test('without a project file the queue and the merge news stay off', { timeoutMs: 15000 }, async ($, on) => {
  const files = start(true, false)
  files.set(QUEUE('B'), theirs('B', NOW - 1000, [ticket()]))
  const s = state()
  const { clock, ran, logs, statuses } = world(on, files, s)
  await $.session.start(SESSION)

  // Another chat's pytest stands, yet this run is not queued: nothing is written, nothing waits.
  const through = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(through.isError).toBeUndefined()
  expect(ran).toEqual([FULL])
  expect(files.has(norm(QUEUE('me')))).toBe(false)
  await clock.advance(9000)
  expect(files.has(norm(MERGES))).toBe(false)
  expect(statuses.filter(text => text !== undefined)).toEqual([])
  expect(logs.some(text => text.includes('kapalı') && text.includes(CONFIG_FILE))).toBe(true)
})

test('a broken project file keeps both off and is told once; a project file without a repo keeps the queue only', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  files.set(norm(CONFIG_PATH), '{ not json')
  const { clock, ran, logs } = world(on, files, state())
  await $.session.start(SESSION)
  await $.tool.call({ tool: 'Bash', command: FULL })
  expect(ran).toEqual([FULL])
  expect(files.has(norm(QUEUE('me')))).toBe(false)
  await clock.advance(70000)
  expect(logs.filter(text => text.includes('okunamadı'))).toHaveLength(1)

  // The file is fixed, with no repo: it is read again, the queue works and main is not polled.
  files.set(norm(CONFIG_PATH), JSON.stringify({ marker: 'pyproject.toml' }))
  await clock.advance(70000)
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), [ticket()]))
  const refused = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(said(refused)).toContain('sırada: 2')
  expect(files.has(norm(MERGES))).toBe(false)
})

test('a pytest outside the queue holds the turn until it is gone', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  const s = state()
  s.processes = JSON.stringify([{ ProcessId: 4242, Name: 'python.exe', CommandLine: 'python -m pytest tests/ui' }])
  const { clock, submits, ran } = world(on, files, s)
  await $.session.start(SESSION)

  const refused = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(said(refused)).toContain('sırada: 1')
  expect(said(refused)).toContain('kuyruk dışı pytest çalışıyor (PID 4242)')
  expect(ran).toEqual([])
  await clock.advance(3000)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /kuyruk dışı/ }))?.text ?? '').toContain('PID 4242')
  await ui.unmount()
  expect(submits).toEqual([])

  // The process ends; the check is repeated every few seconds, and the turn comes.
  s.processes = '[]'
  await clock.advance(9000)
  expect(own(files).tickets.map(one => one.state)).toEqual(['granted'])
  expect(submits).toHaveLength(1)
})

test('a subagent that waits is woken through the session, not the prompt', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  files.set(QUEUE('B'), theirs('B', NOW - 1000, [ticket()]))
  const { clock, submits, sendTo } = world(on, files, state())
  await $.session.start(SESSION)
  await $.tool.call({ tool: 'Bash', command: FULL, agentId: 'a1' })
  expect(own(files).tickets.map(one => one.requester)).toEqual(['a1'])

  files.set(norm(QUEUE('B')), theirs('B', clock.now(), []))
  await clock.advance(3000)
  expect(submits).toEqual([])
  expect(sendTo).toHaveLength(1)
  expect(sendTo[0]?.text).toContain('Pytest sırası sende')
})

test('a grant nobody takes up lapses; a queue that fails lets the run through', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  files.set(QUEUE('B'), theirs('B', NOW - 1000, [ticket()]))
  const s = state()
  const { clock, toasts, logs, ran } = world(on, files, s)
  await $.session.start(SESSION)
  await $.tool.call({ tool: 'Bash', command: FULL })
  files.set(norm(QUEUE('B')), theirs('B', clock.now(), []))
  await clock.advance(3000)
  expect(own(files).tickets.map(one => one.state)).toEqual(['granted'])
  await clock.advance(11 * MINUTE)
  expect(own(files).tickets).toEqual([])
  expect(toasts.some(text => text.includes('Pytest sırası alınmadığı için geçti'))).toBe(true)

  // The gate cannot read the session's folder: the run goes through, and says why.
  s.cwdBroken = true
  const through = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(through.isError).toBeUndefined()
  expect(ran).toEqual([FULL])
  expect(logs.some(text => text.includes('Pytest kuyruğu çalışmadı'))).toBe(true)
})

test('a gate that fails after it made a ticket leaves no ticket behind to hold the queue or wake the model', { timeoutMs: 15000 }, async ($, on) => {
  const files = start()
  const s = state()
  const { clock, submits, ran } = world(on, files, s)
  await $.session.start(SESSION)

  s.writeBroken = true
  const through = await $.tool.call({ tool: 'Bash', command: FULL })
  expect(through.isError).toBeUndefined()
  expect(ran).toEqual([FULL])

  s.writeBroken = false
  await clock.advance(30000)
  expect(own(files).tickets).toEqual([])
  expect(submits).toEqual([])
})

// ---- News of a merge -------------------------------------------------------------------

const chief = (task: string) => ({ id: 'main', name: 'Şef', role: 'ana oturum', status: 'working', station: 'desk', tool: 'Edit', task, tools: 1, startedAt: 0 })

const peerSlot = (sessionId: string, updatedAt: number, repo?: { top: string; branch: string }) =>
  JSON.stringify({
    sessionId,
    project: 'demo-app',
    task: sessionId,
    name: sessionId,
    purpose: sessionId,
    tasks: [sessionId],
    files: [],
    workers: [chief(sessionId)],
    activeAt: updatedAt,
    updatedAt,
    ...(repo ? { repo } : {}),
  })

test('main moving tells the chats on other branches once, never the ones on main or on the merged branch', { timeoutMs: 20000 }, async ($, on) => {
  const files = start()
  const s = state()
  const { clock, sendTo, submits } = world(on, files, s)
  const peers = () => {
    const at = clock.now()
    files.set(norm(`${LIVE}/slot-0.json`), peerSlot('p-feat', at, { top: TOP, branch: 'feat/x' }))
    files.set(norm(`${LIVE}/slot-2.json`), peerSlot('p-main', at, { top: TOP, branch: 'main' }))
    files.set(norm(`${LIVE}/slot-3.json`), peerSlot('p-owner', at, { top: TOP, branch: 'feat/merged' }))
    files.set(norm(`${LIVE}/slot-4.json`), peerSlot('p-foreign', at))
  }
  peers()
  await $.session.start(SESSION)

  // The first look only records where main stands: no news.
  await clock.advance(9000)
  expect(JSON.parse(files.get(norm(MERGES)) ?? '{}').mainSha).toBe('aaaaaaa1')
  expect(sendTo).toEqual([])
  expect(submits).toEqual([])

  // A pull request is merged: main has a new head, and gh names the pull request.
  s.sha = 'bbbbbbb2'
  s.prs = JSON.stringify([
    { number: 378, title: 'fix(recipe): older', headRefName: 'fix/older', mergedAt: '2026-12-10T09:00:00Z', mergeCommit: { oid: 'ccccccc3' } },
    { number: 379, title: 'feat(x): new thing', headRefName: 'feat/merged', mergedAt: '2026-12-11T12:03:00Z', mergeCommit: { oid: 'bbbbbbb2cafe' } },
  ])
  for (let step = 0; step < 8; step += 1) {
    peers()
    await clock.advance(30000)
  }

  // Only the chat on a feature branch is told, with what to do about it.
  expect(sendTo).toHaveLength(1)
  expect(sendTo[0]?.to).toContain('p-feat')
  const news = sendTo[0]?.text ?? ''
  expect(news).toContain('main ilerledi: PR #379')
  expect(news).toContain('feat/merged')
  expect(news).toContain('origin/main')
  expect(news).toContain('git fetch')
  expect(news).toContain('sürüm dosyası')
  expect(news).toContain('kuyrukta 0 koşu')
  // The chat that polled is on a feature branch too: it is told as a prompt.
  expect(submits).toHaveLength(1)
  expect(submits[0]).toContain('main ilerledi: PR #379')
  const merges = JSON.parse(files.get(norm(MERGES)) ?? '{}')
  expect(merges.mainSha).toBe('bbbbbbb2')
  expect(merges.events.map((one: { number: number }) => one.number)).toEqual([379])

  // The pane keeps the merge for a while.
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /main ilerledi/ }))?.text ?? '').toContain('#379 feat(x): new thing')
  await ui.unmount()

  // Polled again with main unmoved: nobody is told twice.
  for (let step = 0; step < 8; step += 1) {
    peers()
    await clock.advance(30000)
  }
  expect(sendTo).toHaveLength(1)
  expect(submits).toHaveLength(1)
})

test('the wake-up carries the ticket’s command whole, and says when it was cut', () => {
  const base = { id: 'x', kind: 'full' as const, worktree: TOP, requester: 'main', state: 'granted' as const, createdAt: NOW }
  const long = `python -m pytest tests/ ${'a'.repeat(250)}`
  const whole = turnText({ ...base, command: long })
  expect(whole).toContain(long)
  expect(whole).not.toContain('kısaltıldı')
  const cut = turnText({ ...base, command: `${long.slice(0, 299)}…` })
  expect(cut).toContain(long.slice(0, 299))
  expect(cut).toContain('Komut kısaltıldı; kendi özgün komutunu kullan.')
})

// ---- The person's project file ---------------------------------------------------------

test('the project file is read strictly: a marker inside the checkout, a repo as owner/name, a branch name, short steps', () => {
  expect(parseProjectConfig('{"marker":"pyproject.toml"}')).toEqual({ config: { marker: 'pyproject.toml', repo: '', mainBranch: 'main', newsSteps: [] } })
  expect(parseProjectConfig(JSON.stringify({ marker: 'tools/gate.py', repo: 'demo/app', mainBranch: 'trunk', newsSteps: [' bir ', 'iki'] }))).toEqual({
    config: { marker: 'tools/gate.py', repo: 'demo/app', mainBranch: 'trunk', newsSteps: ['bir', 'iki'] },
  })
  const bad = [
    'not json',
    '[]',
    '{}',
    '{"marker":""}',
    '{"marker":"../x"}',
    '{"marker":"C:/x"}',
    '{"marker":"/etc/x"}',
    '{"marker":"a","repo":"noslash"}',
    '{"marker":"a","repo":7}',
    '{"marker":"a","mainBranch":"--upload-pack=x"}',
    '{"marker":"a","mainBranch":3}',
    '{"marker":"a","newsSteps":"one"}',
    '{"marker":"a","newsSteps":[1]}',
    '{"marker":"a","newsSteps":["' + 'x'.repeat(301) + '"]}',
    '{"marker":"a","newsSteps":["1","2","3","4","5","6","7","8","9"]}',
  ]
  for (const text of bad) expect('error' in parseProjectConfig(text), text).toBe(true)
})

test('the news names the main branch, uses the person’s steps when there are any and the general ones when not', () => {
  const event = { sha: 'bbbbbbb2cafe', number: 7, title: 'feat: x', head: 'feat/x', mergedAt: 1, at: 2 }
  const general = mergeNewsText(event, 3, { mainBranch: 'trunk', newsSteps: [] })
  expect(general).toContain('PR #7 "feat: x" (dal: feat/x, bbbbbbb)')
  expect(general).toContain('origin/trunk')
  expect(general).toContain('sürüm dosyası')
  expect(general).toContain('kuyrukta 3 koşu')
  const own = mergeNewsText(event, 3, { mainBranch: 'main', newsSteps: ['Önce sürümü yükselt.', 'Sonra lint koş.'] })
  expect(own).toContain('1) `git fetch`')
  expect(own).toContain('2) Önce sürümü yükselt.')
  expect(own).toContain('3) Sonra lint koş.')
  expect(own).not.toContain('sürüm dosyası')
})

test('the remote’s main head is read for the branch the person named, and only that one', () => {
  expect(parseRemoteSha('aaaaaaa1\trefs/heads/main\n')).toBe('aaaaaaa1')
  expect(parseRemoteSha('aaaaaaa1\trefs/heads/main2\n')).toBeNull()
  expect(parseRemoteSha('aaaaaaa1\trefs/heads/trunk\n', 'trunk')).toBe('aaaaaaa1')
  expect(parseRemoteSha('aaaaaaa1\trefs/heads/main\n', 'trunk')).toBeNull()
  const merged = { sha: 's', number: 1, title: '', head: 'feat/m', mergedAt: 0, at: 0 }
  expect(needsNews('feat/x', merged, 'trunk')).toBe(true)
  expect(needsNews('trunk', merged, 'trunk')).toBe(false)
  expect(needsNews('master', merged, 'trunk')).toBe(false)
  expect(needsNews('feat/m', merged, 'trunk')).toBe(false)
  expect(needsNews('', merged, 'trunk')).toBe(false)
})
