import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SEMVER_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHORT_HASH_LEN = 8

type SemverTuple = [number, number, number]

export function parseSemverTag(tag: string): SemverTuple | null {
  const match = SEMVER_TAG_RE.exec(tag.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareSemverDesc(a: string, b: string): number {
  const pa = parseSemverTag(a)
  const pb = parseSemverTag(b)
  if (!pa || !pb) return 0
  return pb[0] - pa[0] || pb[1] - pa[1] || pb[2] - pa[2]
}

function runGit(args: string[], cwd: string): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch {
    return null
  }
}

function readBuiltVersion(cwd: string): string | null {
  try {
    const version = readFileSync(join(cwd, 'dist', 'VERSION'), 'utf8').trim()
    return version || null
  } catch {
    return null
  }
}

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string }
    return pkg.version?.trim() || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function readHeadExactTags(cwd: string): string[] {
  const output = runGit(['tag', '--points-at', 'HEAD'], cwd)
  if (!output) return []
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((tag) => parseSemverTag(tag) !== null)
    .sort(compareSemverDesc)
}

function readMergedTagsByCommit(cwd: string): Map<string, string[]> | null {
  const output = runGit(
    [
      'for-each-ref',
      '--merged=HEAD',
      '--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end) %(refname:short)',
      'refs/tags',
    ],
    cwd,
  )
  if (output === null) return null

  const tagsByCommit = new Map<string, string[]>()
  if (!output) return tagsByCommit

  for (const line of output.split(/\r?\n/)) {
    const spaceIdx = line.indexOf(' ')
    if (spaceIdx <= 0) continue
    const commitHash = line.slice(0, spaceIdx).trim()
    const tagName = line.slice(spaceIdx + 1).trim()
    if (!commitHash || !parseSemverTag(tagName)) continue

    const list = tagsByCommit.get(commitHash)
    if (list) list.push(tagName)
    else tagsByCommit.set(commitHash, [tagName])
  }

  for (const list of tagsByCommit.values()) list.sort(compareSemverDesc)
  return tagsByCommit
}

function findNearestAncestorTags(
  cwd: string,
  headHash: string,
  tagsByCommit: Map<string, string[]>,
): string[] {
  const revList = runGit(['rev-list', '--parents', 'HEAD'], cwd)
  if (!revList) return []

  const parentsMap = new Map<string, string[]>()
  for (const line of revList.split(/\r?\n/)) {
    if (!line) continue
    const parts = line.split(' ')
    parentsMap.set(parts[0], parts.slice(1))
  }

  const visited = new Set<string>([headHash])
  let frontier: string[] = [headHash]

  while (frontier.length > 0) {
    const nextFrontier: string[] = []
    const matchedTags: string[] = []

    for (const commit of frontier) {
      const parents = parentsMap.get(commit) ?? []
      for (const parent of parents) {
        if (visited.has(parent)) continue
        visited.add(parent)
        nextFrontier.push(parent)
        const tags = tagsByCommit.get(parent)
        if (tags) matchedTags.push(...tags)
      }
    }

    if (matchedTags.length > 0) {
      matchedTags.sort(compareSemverDesc)
      return matchedTags
    }
    frontier = nextFrontier
  }

  return []
}

export interface ResolveAppVersionOptions {
  cwd?: string
  fallbackVersion?: string
}

/**
 * Resolve application version from Git tags and HEAD commit.
 * - Exact valid tag on HEAD (`vMAJOR.MINOR.PATCH`): returns the tag name.
 * - Valid ancestor tag exists: returns `<nearestTag>+g<8-char-sha>`.
 * - No valid ancestor tag: returns `0.0.0+g<8-char-sha>`.
 * - Not a git repo / no commits: falls back to `APP_VERSION` env or `package.json`.
 */
export function resolveAppVersion(options: ResolveAppVersionOptions = {}): string {
  const cwd = options.cwd ?? process.cwd()
  const headHash = runGit(['rev-parse', '--verify', 'HEAD'], cwd)

  if (!headHash) {
    const envVersion = process.env.APP_VERSION?.trim()
    if (envVersion) return envVersion
    const builtVersion = readBuiltVersion(cwd)
    if (builtVersion) return builtVersion
    return options.fallbackVersion ?? readPackageVersion()
  }

  const shortHash = headHash.slice(0, SHORT_HASH_LEN)
  const tagsByCommit = readMergedTagsByCommit(cwd)

  if (tagsByCommit === null) {
    // Fallback for restricted/partial shallow clones where --merged=HEAD fails
    const exactTags = readHeadExactTags(cwd)
    if (exactTags.length > 0) return exactTags[0]
    return `0.0.0+g${shortHash}`
  }

  const headTags = tagsByCommit.get(headHash)
  if (headTags && headTags.length > 0) return headTags[0]

  if (tagsByCommit.size === 0) return `0.0.0+g${shortHash}`

  if (tagsByCommit.size === 1) {
    const [onlyTags] = tagsByCommit.values()
    return `${onlyTags[0]}+g${shortHash}`
  }

  const nearestTags = findNearestAncestorTags(cwd, headHash, tagsByCommit)
  if (nearestTags.length > 0) return `${nearestTags[0]}+g${shortHash}`

  return `0.0.0+g${shortHash}`
}
