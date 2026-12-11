import type { MergeEvent } from '../types'

// What the person says of the one project the pytest queue and the merge news serve: both
// are off until a project file exists. Pure helpers; the hooks module reads the file.
//
// ~/.claude/pixel-ofis-project.json, for example:
// { "marker": "pyproject.toml", "repo": "owner/name", "mainBranch": "main", "newsSteps": ["…"] }

export const CONFIG_FILE = 'pixel-ofis-project.json'

export type ProjectConfig = {
  // A file in the git top folder that only this project's checkouts carry.
  marker: string
  // The GitHub repository whose merged pull requests are listed; empty: no merge news.
  repo: string
  mainBranch: string
  // What a chat on another branch is told to do once main moved; empty: the general steps.
  newsSteps: string[]
}

export type ProjectParse = { config: ProjectConfig } | { error: string }

const MAX_STEPS = 8
const MAX_STEP_LENGTH = 300

// A path inside the checkout: no drive, no leading slash, no way out of the folder.
const isInside = (path: string): boolean => path !== '' && !/^([A-Za-z]:|[\\/])/.test(path) && !path.split(/[\\/]/).includes('..')

export function parseProjectConfig(text: string): ProjectParse {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { error: 'geçerli JSON değil' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'bir nesne olmalı' }
  const one = value as Record<string, unknown>
  const marker = typeof one.marker === 'string' ? one.marker.trim() : ''
  if (!isInside(marker)) return { error: 'marker proje içinde bir dosya yolu olmalı' }
  const repo = one.repo === undefined ? '' : typeof one.repo === 'string' ? one.repo.trim() : null
  if (repo === null || (repo !== '' && !/^[\w.-]+\/[\w.-]+$/.test(repo))) return { error: 'repo "sahip/ad" biçiminde olmalı' }
  const mainBranch = one.mainBranch === undefined ? 'main' : typeof one.mainBranch === 'string' ? one.mainBranch.trim() : ''
  if (!/^[\w][\w./-]*$/.test(mainBranch)) return { error: 'mainBranch geçerli bir dal adı olmalı' }
  const steps = one.newsSteps === undefined ? [] : one.newsSteps
  if (!Array.isArray(steps) || steps.length > MAX_STEPS || steps.some(step => typeof step !== 'string' || step.trim() === '' || step.length > MAX_STEP_LENGTH)) {
    return { error: `newsSteps en çok ${MAX_STEPS} kısa metin olmalı` }
  }

  return { config: { marker, repo, mainBranch, newsSteps: (steps as string[]).map(step => step.trim()) } }
}

// The words a news message opens with, so the board does not take it for a task.
export const NEWS_MARK = '📣 main ilerledi'

// `gh pr list`: the latest merged pull requests, with the commit each made.
export const mergeListArgv = (repo: string): string[] => [
  'gh',
  'pr',
  'list',
  '--repo',
  repo,
  '--state',
  'merged',
  '--limit',
  '5',
  '--json',
  'number,title,headRefName,mergedAt,mergeCommit',
]

// What a chat on its own branch is told when main moved. `queued`: the runs the pytest
// queue holds now. The first step is always the branch; the rest are the person's own
// steps, or the general ones.
export function mergeNewsText(event: MergeEvent, queued: number, config: Pick<ProjectConfig, 'mainBranch' | 'newsSteps'>): string {
  const main = config.mainBranch
  const steps =
    config.newsSteps.length > 0
      ? config.newsSteps
      : [
          `Projenin bir sürüm dosyası varsa onu origin/${main}'e göre yeniden gözden geçir; çakışma çıkarsa bu hesapla çöz.`,
          `Rebase testlerin sonucunu eskitmiş olabilir: PR'dan önce testleri yeniden koş. Piksel Ofis pytest koşusunu kuyruğa kendisi sokar (şu an kuyrukta ${queued} koşu).`,
        ]
  const lines = [
    `${NEWS_MARK}: PR #${event.number} "${event.title}" (dal: ${event.head || '?'}, ${event.sha.slice(0, 7)}) birleşti.`,
    `Senin dalın origin/${main}'in gerisinde kalmış olabilir. Sırayla:`,
    `1) \`git fetch\` yap ve dalını origin/${main} üzerine al.`,
    ...steps.map((step, at) => `${at + 2}) ${step}`),
    'PR zaten merge edildiyse ya da bu iş bittiyse bu haberi yok say.',
  ]

  return lines.join('\n')
}
