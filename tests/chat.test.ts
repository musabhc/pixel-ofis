import { expect, test } from 'claude-code/testing'
import { feedChat, newFeed, stripReminders, timeline, toolsLine } from '../hooks/chat'
import type { ChatFeed } from '../hooks/chat'

const T1 = '2026-11-03T12:00:00Z'
const T2 = '2026-11-03T12:01:00Z'
const T3 = '2026-11-03T12:02:00Z'
const ms = (iso: string) => Date.parse(iso)

// One JSONL line per row; the byte count is the UTF-8 length of the chunk.
const line = (row: unknown) => `${JSON.stringify(row)}\n`
const bytesOf = (text: string) => new TextEncoder().encode(text).length

function feedAll(agentId: string, text: string): ChatFeed {
  return feedChat(newFeed(agentId), text, bytesOf(text))
}

test('task, text and tools merge; tool results between tool calls do not split the run', () => {
  const text = [
    line({ type: 'user', timestamp: T1, message: { content: 'Arama ekranını incele' } }),
    line({
      type: 'assistant',
      timestamp: T2,
      message: { content: [{ type: 'text', text: '  Önce kodu buluyorum.  ' }, { type: 'tool_use', name: 'Grep', input: {} }] },
    }),
    line({ type: 'user', timestamp: T2, message: { content: [{ type: 'tool_result', content: 'src/a.tsx' }] } }),
    line({ type: 'assistant', timestamp: T2, message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
    line({ type: 'user', timestamp: T2, message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
    line({ type: 'assistant', timestamp: T3, message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
    line({ type: 'assistant', timestamp: T3, message: { content: [{ type: 'text', text: 'Bitti.' }] } }),
  ].join('')
  const feed = feedAll('a1', text)

  expect(feed.entries).toEqual([
    { kind: 'task', agentId: 'a1', at: ms(T1), text: 'Arama ekranını incele' },
    { kind: 'text', agentId: 'a1', at: ms(T2), text: 'Önce kodu buluyorum.' },
    { kind: 'tools', agentId: 'a1', at: ms(T2), counts: { Grep: 1, Read: 2 } },
    { kind: 'text', agentId: 'a1', at: ms(T3), text: 'Bitti.' },
  ])
  expect(feed.offset).toBe(bytesOf(text))
  expect(feed.carry).toBe('')
})

test('a user text block is a task, a tool_result block is not', () => {
  const text = line({
    type: 'user',
    timestamp: T1,
    message: { content: [{ type: 'text', text: 'Şimdi testi koş' }, { type: 'tool_result', content: 'x' }] },
  })
  expect(feedAll('a1', text).entries).toEqual([{ kind: 'task', agentId: 'a1', at: ms(T1), text: 'Şimdi testi koş' }])
})

test('a line cut in the middle waits in carry and joins the next chunk', () => {
  const full = line({ type: 'assistant', timestamp: T1, message: { content: [{ type: 'text', text: 'merhaba dünya' }] } })
  const cut = Math.floor(full.length / 2)
  const first = full.slice(0, cut)
  const second = full.slice(cut)

  const half = feedChat(newFeed('a1'), first, bytesOf(first))
  expect(half.entries).toEqual([])
  expect(half.carry).toBe(first)
  expect(half.offset).toBe(bytesOf(first))

  const whole = feedChat(half, second, bytesOf(second))
  expect(whole.carry).toBe('')
  expect(whole.entries).toEqual([{ kind: 'text', agentId: 'a1', at: ms(T1), text: 'merhaba dünya' }])
  expect(whole.offset).toBe(bytesOf(full))
})

test('a run of tools continues across a chunk boundary in the feed entries', () => {
  const first = line({ type: 'assistant', timestamp: T1, message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } })
  const second = line({ type: 'assistant', timestamp: T2, message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } })
  const before = feedChat(newFeed('a1'), first, bytesOf(first))
  const after = feedChat(before, second, bytesOf(second))

  expect(after.entries).toEqual([{ kind: 'tools', agentId: 'a1', at: ms(T1), counts: { Bash: 2 } }])
  // The input feed is not mutated.
  expect(before.entries).toEqual([{ kind: 'tools', agentId: 'a1', at: ms(T1), counts: { Bash: 1 } }])
})

test('invalid JSON and empty lines are skipped without losing the rows around them', () => {
  const text = `${line({ type: 'user', timestamp: T1, message: { content: 'ilk' } })}{"type":"assi\n\n   \n${line({ type: 'user', timestamp: T2, message: { content: 'son' } })}`
  const feed = feedAll('a1', text)

  expect(feed.entries.map(entry => (entry.kind === 'task' ? entry.text : ''))).toEqual(['ilk', 'son'])
})

test('a row without a valid timestamp takes the previous entry time; the first one takes 0', () => {
  const text = [
    line({ type: 'user', message: { content: 'ilk' } }),
    line({ type: 'assistant', timestamp: T2, message: { content: [{ type: 'text', text: 'iki' }] } }),
    line({ type: 'assistant', timestamp: 'bozuk', message: { content: [{ type: 'text', text: 'üç' }] } }),
  ].join('')
  const feed = feedAll('a1', text)

  expect(feed.entries.map(entry => entry.at)).toEqual([0, ms(T2), ms(T2)])
})

test('system reminders are removed from task texts; a reminder-only task produces nothing', () => {
  const text = [
    line({
      type: 'user',
      timestamp: T1,
      message: { content: '<system-reminder>\nKurallar\nburada\n</system-reminder>\nAsıl görev\n<system-reminder>x</system-reminder>' },
    }),
    line({ type: 'user', timestamp: T2, message: { content: '<system-reminder>yalnız</system-reminder>' } }),
    line({ type: 'user', timestamp: T2, message: { content: '[Request interrupted by user]' } }),
  ].join('')
  const feed = feedAll('a1', text)

  expect(feed.entries).toEqual([{ kind: 'task', agentId: 'a1', at: ms(T1), text: 'Asıl görev' }])
  expect(stripReminders('  <system-reminder>\na\n</system-reminder>  b  ')).toBe('b')
})

test('a task ends a tool run, so tools after it start a new entry', () => {
  const text = [
    line({ type: 'assistant', timestamp: T1, message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
    line({ type: 'user', timestamp: T2, message: { content: 'devam et' } }),
    line({ type: 'assistant', timestamp: T3, message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
  ].join('')
  const feed = feedAll('a1', text)

  expect(feed.entries.map(entry => entry.kind)).toEqual(['tools', 'task', 'tools'])
})

test('timeline merges feeds by time; equal times keep feed order, then entry order', () => {
  const a = feedAll('a', [
    line({ type: 'assistant', timestamp: T1, message: { content: [{ type: 'text', text: 'a1' }, { type: 'text', text: 'a2' }] } }),
    line({ type: 'assistant', timestamp: T3, message: { content: [{ type: 'text', text: 'a3' }] } }),
  ].join(''))
  const b = feedAll('b', [
    line({ type: 'assistant', timestamp: T2, message: { content: [{ type: 'text', text: 'b1' }] } }),
    line({ type: 'assistant', timestamp: T1, message: { content: [{ type: 'text', text: 'b2' }] } }),
  ].join(''))

  expect(timeline([a, b]).map(entry => (entry.kind === 'text' ? entry.text : ''))).toEqual(['a1', 'a2', 'b2', 'b1', 'a3'])
  expect(timeline([])).toEqual([])
})

test('toolsLine lists names in first-seen order and shows ×N only above one', () => {
  expect(toolsLine({ Read: 3, Edit: 1 })).toBe('Read ×3, Edit')
  expect(toolsLine({ Grep: 1 })).toBe('Grep')
  expect(toolsLine({})).toBe('')
})
