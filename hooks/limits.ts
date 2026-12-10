import type { LimitReading } from '../types'

// The rate-limit windows belong to the account, not to a chat: every chat spends them,
// but each hears of them only from its own responses. So a chat that sits idle keeps
// showing the figure of its last answer while the others spend on. The chats share
// their readings in one file of the live folder, and each shows the latest of them.

// Two readings of one kind whose resets lie this close describe one window: the reset
// a response reports may drift between responses.
const SAME_WINDOW_MS = 10 * 60 * 1000

const resetOf = (reading: LimitReading): number | null => {
  const at = reading.resetsAt ? Date.parse(reading.resetsAt) : Number.NaN

  return Number.isFinite(at) ? at : null
}

// The later of two readings of one kind, decided in this order:
// 1. Both timed and at different times: the fresher response is the truth, even when its
//    percent is lower, because a usage reset lowers the figure mid-window.
// 2. Otherwise, a window with a later reset is a newer window.
// 3. Otherwise (same window, at least one untimed): a timed reading beats an untimed one;
//    if neither is timed, the higher percent is the later one, since within one window
//    the use only grows until it resets.
function later(a: LimitReading, b: LimitReading): LimitReading {
  const atA = a.at ?? 0
  const atB = b.at ?? 0
  if (atA > 0 && atB > 0 && atA !== atB) return atA > atB ? a : b

  const resetA = resetOf(a)
  const resetB = resetOf(b)
  if (resetA !== null && resetB !== null && Math.abs(resetA - resetB) > SAME_WINDOW_MS) return resetA > resetB ? a : b

  if ((atA > 0) !== (atB > 0)) return atA > 0 ? a : b

  const higher = b.percentUsed > a.percentUsed ? b : a
  const resetsAt = resetA !== null && resetB !== null ? (resetA >= resetB ? a.resetsAt : b.resetsAt) : (a.resetsAt ?? b.resetsAt)
  const at = Math.max(atA, atB)

  return { kind: higher.kind, percentUsed: higher.percentUsed, resetsAt: resetsAt ?? null, ...(at > 0 ? { at } : {}) }
}

// Both lists' kinds, each at its latest reading, in the order they first appear.
export function mergeLimits(base: LimitReading[], more: LimitReading[]): LimitReading[] {
  const merged = new Map<string, LimitReading>()
  for (const reading of [...base, ...more]) {
    const held = merged.get(reading.kind)
    merged.set(reading.kind, held ? later(held, reading) : reading)
  }

  return [...merged.values()]
}

// The readings as they stand now: a window whose reset has passed starts over empty.
export function currentLimits(readings: LimitReading[], now: number): LimitReading[] {
  return readings.map(reading => {
    const reset = resetOf(reading)

    return reset !== null && reset <= now ? { ...reading, percentUsed: 0, resetsAt: null } : reading
  })
}

const isReading = (value: unknown): value is LimitReading => {
  if (!value || typeof value !== 'object') return false
  const one = value as Record<string, unknown>

  return (
    typeof one.kind === 'string' &&
    typeof one.percentUsed === 'number' &&
    Number.isFinite(one.percentUsed) &&
    (one.resetsAt === null || one.resetsAt === undefined || typeof one.resetsAt === 'string') &&
    (one.at === undefined || (typeof one.at === 'number' && Number.isFinite(one.at)))
  )
}

// The shared file's readings; none when it is missing or written by something else.
export function parseLimits(text: string): LimitReading[] {
  try {
    const body: unknown = JSON.parse(text)
    const list = body && typeof body === 'object' ? (body as { readings?: unknown }).readings : undefined
    if (!Array.isArray(list)) return []

    return list
      .filter(isReading)
      .map(one => ({
        kind: one.kind,
        percentUsed: one.percentUsed,
        resetsAt: one.resetsAt ?? null,
        ...(one.at !== undefined && one.at > 0 ? { at: one.at } : {}),
      }))
  } catch {
    return []
  }
}

export const limitsText = (readings: LimitReading[]): string => JSON.stringify({ readings })
