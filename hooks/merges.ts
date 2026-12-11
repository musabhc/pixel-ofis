import type { MergeEvent } from '../types'

// The main branch's merges: one shared file says what was last seen on the remote and
// which merges moved it. Pure helpers; the hooks module polls and tells the other chats.

// The remote is asked at most this often, by one chat at a time.
export const MERGE_POLL_MS = 3 * 60 * 1000
export const MERGE_KEPT_MS = 24 * 60 * 60 * 1000
export const MERGES_KEPT = 20
// The pane lists a merge this long.
export const MERGE_SHOWN_MS = 2 * 60 * 60 * 1000

export type MergesFile = {
  // When a chat last polled (or claimed the right to), and which chat.
  checkedAt: number
  checkedBy: string
  mainSha: string
  events: MergeEvent[]
}

export const EMPTY_MERGES: MergesFile = { checkedAt: 0, checkedBy: '', mainSha: '', events: [] }

const isEvent = (value: unknown): value is MergeEvent => {
  if (!value || typeof value !== 'object') return false
  const one = value as Record<string, unknown>

  return (
    typeof one.sha === 'string' &&
    typeof one.number === 'number' &&
    typeof one.title === 'string' &&
    typeof one.head === 'string' &&
    typeof one.mergedAt === 'number' &&
    typeof one.at === 'number'
  )
}

// The shared file; an empty record when it is missing or written by something else.
export function parseMerges(text: string): MergesFile {
  try {
    const value = JSON.parse(text) as Partial<MergesFile> | null
    if (!value || typeof value !== 'object') return EMPTY_MERGES

    return {
      checkedAt: typeof value.checkedAt === 'number' ? value.checkedAt : 0,
      checkedBy: typeof value.checkedBy === 'string' ? value.checkedBy : '',
      mainSha: typeof value.mainSha === 'string' ? value.mainSha : '',
      events: Array.isArray(value.events) ? value.events.filter(isEvent) : [],
    }
  } catch {
    return EMPTY_MERGES
  }
}

export const mergesText = (file: MergesFile): string => JSON.stringify(file)

// The sha `git ls-remote origin refs/heads/<main branch>` prints; null when it printed none.
export function parseRemoteSha(stdout: string, mainBranch = 'main'): string | null {
  const name = mainBranch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

  return new RegExp(`^([0-9a-f]{7,64})\\s+refs/heads/${name}\\s*$`, 'm').exec(stdout)?.[1] ?? null
}

export type MergedPr = { number: number; title: string; head: string; mergedAt: number; sha: string }

// `gh pr list --json number,title,headRefName,mergedAt,mergeCommit`'s answer.
export function parsePrList(stdout: string): MergedPr[] {
  try {
    const list: unknown = JSON.parse(stdout)
    if (!Array.isArray(list)) return []
    const found: MergedPr[] = []
    for (const one of list as Record<string, unknown>[]) {
      if (!one || typeof one.number !== 'number') continue
      const merged = typeof one.mergedAt === 'string' ? Date.parse(one.mergedAt) : Number.NaN
      const commit = (one.mergeCommit as { oid?: unknown } | null | undefined)?.oid
      found.push({
        number: one.number,
        title: typeof one.title === 'string' ? one.title : '',
        head: typeof one.headRefName === 'string' ? one.headRefName : '',
        mergedAt: Number.isFinite(merged) ? merged : 0,
        sha: typeof commit === 'string' ? commit : '',
      })
    }

    return found
  } catch {
    return []
  }
}

// The pull request that made `sha` main's head; the latest merged one when none says so.
export function pickMerged(prs: readonly MergedPr[], sha: string): MergedPr | null {
  const exact = prs.find(pr => pr.sha !== '' && (pr.sha === sha || pr.sha.startsWith(sha) || sha.startsWith(pr.sha)))
  if (exact) return exact

  return [...prs].sort((a, b) => b.mergedAt - a.mergedAt)[0] ?? null
}

export const toEvent = (pr: MergedPr, sha: string, at: number): MergeEvent => ({
  sha,
  number: pr.number,
  title: pr.title.slice(0, 120),
  head: pr.head,
  mergedAt: pr.mergedAt,
  at,
})

// The file with `event` on it: the newest first, the old ones dropped.
export function withEvent(file: MergesFile, event: MergeEvent, now: number): MergesFile {
  const kept = file.events.filter(one => one.sha !== event.sha && now - one.at < MERGE_KEPT_MS)

  return { ...file, events: [event, ...kept].slice(0, MERGES_KEPT) }
}

export const recentEvents = (file: MergesFile, now: number): MergeEvent[] => file.events.filter(one => now - one.at < MERGE_SHOWN_MS)

// A chat on its own branch is behind a merge; one on the main branch, or on the merged
// branch itself, is not.
export const needsNews = (branch: string, merged: MergeEvent, mainBranch = 'main'): boolean =>
  branch !== '' && branch !== mainBranch && branch !== 'master' && branch !== merged.head

// A command that merges a pull request.
export const isPrMerge = (command: string): boolean => /(^|[\s;&|("'])gh\s+pr\s+merge(\s|$)/.test(command)

// `az önce`, `12 dk önce`, `2 sa 5 dk önce`.
export function agoText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60000)
  if (minutes < 1) return 'az önce'
  if (minutes < 60) return `${minutes} dk önce`

  return `${Math.floor(minutes / 60)} sa ${minutes % 60} dk önce`
}
