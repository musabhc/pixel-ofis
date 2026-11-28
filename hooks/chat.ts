// Group chat: a subagent's transcript read as messages. Pure helpers; the pane reads
// the new bytes of each transcript and feeds them here, so a feed only grows.

export type ChatEntry =
  | { kind: 'task'; agentId: string; at: number; text: string }
  | { kind: 'text'; agentId: string; at: number; text: string }
  | { kind: 'tools'; agentId: string; at: number; counts: Record<string, number> }

export type ChatFeed = { agentId: string; offset: number; carry: string; entries: ChatEntry[] }

type Block = { type?: unknown; text?: unknown; name?: unknown }
type Row = { type?: unknown; timestamp?: unknown; message?: { content?: unknown } }

export function newFeed(agentId: string): ChatFeed {
  return { agentId, offset: 0, carry: '', entries: [] }
}

// A message the manager sent is a task, not a reply: system reminders are noise, and an
// interrupt notice says nothing to read.
export function stripReminders(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
}

const isInterrupt = (text: string): boolean => text.startsWith('[Request interrupted')

// Consecutive tool calls form one run; a text or a task ends it.
function addTool(entries: ChatEntry[], agentId: string, at: number, name: string): void {
  const last = entries[entries.length - 1]
  if (last?.kind === 'tools') {
    // Copy, so the input feed's entries are never mutated.
    entries[entries.length - 1] = { ...last, counts: { ...last.counts, [name]: (last.counts[name] ?? 0) + 1 } }
    return
  }
  entries.push({ kind: 'tools', agentId, at, counts: { [name]: 1 } })
}

export function feedChat(feed: ChatFeed, chunk: string, bytes: number): ChatFeed {
  const pieces = (feed.carry + chunk).split('\n')
  // The last piece has no newline yet: it is kept until the rest of the line arrives.
  const carry = pieces.pop() ?? ''
  const entries = feed.entries.slice()
  const agentId = feed.agentId
  let lastAt = entries[entries.length - 1]?.at ?? 0

  for (const line of pieces) {
    if (!line.trim()) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue // a cut line
    }
    if (typeof parsed !== 'object' || parsed === null) continue
    const row = parsed as Row
    if (row.type !== 'user' && row.type !== 'assistant') continue

    const stamp = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
    const at = Number.isNaN(stamp) ? lastAt : stamp
    lastAt = at

    const content = row.message?.content
    if (typeof content === 'string') {
      if (row.type === 'user') pushTask(entries, agentId, at, content)
      continue
    }
    if (!Array.isArray(content)) continue

    for (const block of content as Block[]) {
      if (row.type === 'user' && block.type === 'text' && typeof block.text === 'string') {
        pushTask(entries, agentId, at, block.text)
      } else if (row.type === 'assistant' && block.type === 'text' && typeof block.text === 'string') {
        const text = block.text.trim()
        if (text) {
          entries.push({ kind: 'text', agentId, at, text })
        }
      } else if (row.type === 'assistant' && block.type === 'tool_use') {
        addTool(entries, agentId, at, typeof block.name === 'string' ? block.name : 'unknown')
      }
      // tool_result blocks produce nothing and do not end a tool run.
    }
  }

  return { agentId, offset: feed.offset + bytes, carry, entries }
}

// Pushes a task, ending the tool run. Empty or interrupt-notice texts produce nothing.
function pushTask(entries: ChatEntry[], agentId: string, at: number, raw: string): void {
  const text = stripReminders(raw)
  if (!text || isInterrupt(text)) return
  entries.push({ kind: 'task', agentId, at, text })
}

// Every feed's entries on one timeline. The sort is stable: equal times keep feed order,
// then entry order.
export function timeline(feeds: readonly ChatFeed[]): ChatEntry[] {
  return feeds.flatMap(feed => feed.entries).sort((a, b) => a.at - b.at)
}

// "Read ×3, Edit" — names in first-seen order, ×N only when N > 1.
export function toolsLine(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(', ')
}
