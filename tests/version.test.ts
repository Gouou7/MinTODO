import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseSemverTag, resolveAppVersion } from '../server/version.ts'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-version-test-'))
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test User')
  git(dir, 'config', 'user.email', 'test@example.com')
  return dir
}

function commitFile(cwd: string, name: string, content: string): string {
  writeFileSync(join(cwd, name), content)
  git(cwd, 'add', name)
  git(cwd, 'commit', '-m', `add ${name}`)
  return git(cwd, 'rev-parse', 'HEAD')
}

test('parseSemverTag validates strict vMAJOR.MINOR.PATCH tags', () => {
  assert.deepEqual(parseSemverTag('v0.0.0'), [0, 0, 0])
  assert.deepEqual(parseSemverTag('v1.2.3'), [1, 2, 3])
  assert.deepEqual(parseSemverTag('v10.20.30'), [10, 20, 30])

  assert.equal(parseSemverTag('1.2.3'), null)
  assert.equal(parseSemverTag('v1.2'), null)
  assert.equal(parseSemverTag('v1.2.3.4'), null)
  assert.equal(parseSemverTag('v1.2.3-beta.1'), null)
  assert.equal(parseSemverTag('v1.2.3+build1'), null)
  assert.equal(parseSemverTag('v01.2.3'), null)
  assert.equal(parseSemverTag('latest'), null)
})

test('resolveAppVersion: no tags returns 0.0.0+g<8-char-sha>', () => {
  const dir = createTempRepo()
  try {
    const sha = commitFile(dir, 'a.txt', '1')
    assert.equal(resolveAppVersion({ cwd: dir }), `0.0.0+g${sha.slice(0, 8)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAppVersion: ignores invalid tags on HEAD and ancestors', () => {
  const dir = createTempRepo()
  try {
    commitFile(dir, 'a.txt', '1')
    git(dir, 'tag', 'release-1.0')
    git(dir, 'tag', 'v1.0.0-rc1')
    const sha = commitFile(dir, 'b.txt', '2')
    git(dir, 'tag', 'latest')
    git(dir, 'tag', 'v1.2')

    assert.equal(resolveAppVersion({ cwd: dir }), `0.0.0+g${sha.slice(0, 8)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAppVersion: exact valid tag on HEAD returns tag name (lightweight and annotated)', () => {
  const dir = createTempRepo()
  try {
    commitFile(dir, 'a.txt', '1')
    git(dir, 'tag', 'v1.2.3')
    assert.equal(resolveAppVersion({ cwd: dir }), 'v1.2.3')

    commitFile(dir, 'b.txt', '2')
    git(dir, 'tag', '-a', 'v1.2.4', '-m', 'release v1.2.4')
    assert.equal(resolveAppVersion({ cwd: dir }), 'v1.2.4')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAppVersion: dev commit after valid tag returns <tag>+g<8-char-sha>', () => {
  const dir = createTempRepo()
  try {
    commitFile(dir, 'a.txt', '1')
    git(dir, 'tag', 'v1.2.3')
    const sha = commitFile(dir, 'b.txt', '2')
    git(dir, 'tag', 'v1.2.4-dev') // invalid tag on HEAD should be ignored

    assert.equal(resolveAppVersion({ cwd: dir }), `v1.2.3+g${sha.slice(0, 8)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAppVersion: multiple valid tags on HEAD picks highest SemVer', () => {
  const dir = createTempRepo()
  try {
    commitFile(dir, 'a.txt', '1')
    git(dir, 'tag', 'v1.2.3')
    git(dir, 'tag', 'v1.2.10')
    git(dir, 'tag', 'v1.2.4')
    git(dir, 'tag', 'v99.0.0-alpha')

    assert.equal(resolveAppVersion({ cwd: dir }), 'v1.2.10')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAppVersion: picks nearest ancestor tag across branches and ignores unmerged branch tags', () => {
  const dir = createTempRepo()
  try {
    commitFile(dir, 'base.txt', '1')
    git(dir, 'tag', 'v1.0.0')

    // Unmerged side branch with a higher tag that must NOT be selected
    git(dir, 'checkout', '-b', 'other')
    commitFile(dir, 'other.txt', '1')
    git(dir, 'tag', 'v9.9.9')

    // Feature branch from main with a nearer valid tag
    git(dir, 'checkout', 'main')
    commitFile(dir, 'm1.txt', '1')
    commitFile(dir, 'm2.txt', '2')

    git(dir, 'checkout', '-b', 'feat', 'HEAD~1')
    commitFile(dir, 'f1.txt', '1')
    git(dir, 'tag', 'v1.1.0')

    git(dir, 'checkout', 'main')
    const mergeSha = git(
      dir,
      'merge',
      '--no-ff',
      'feat',
      '-m',
      'merge feat into main',
    ).trim()
    assert.ok(mergeSha)
    const headSha = git(dir, 'rev-parse', 'HEAD')

    // Distance from HEAD: v1.1.0 is 1 hop away (feat), v1.0.0 is 3 hops away
    assert.equal(
      resolveAppVersion({ cwd: dir }),
      `v1.1.0+g${headSha.slice(0, 8)}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveAppVersion: handles shallow clones on branch and on tag', () => {
  const upstream = createTempRepo()
  const shallowBranch = mkdtempSync(join(tmpdir(), 'mintodo-shallow-branch-'))
  const shallowTag = mkdtempSync(join(tmpdir(), 'mintodo-shallow-tag-'))
  try {
    commitFile(upstream, 'a.txt', '1')
    git(upstream, 'tag', 'v1.0.0')
    const headSha = commitFile(upstream, 'b.txt', '2')

    const repoUrl = pathToFileURL(upstream).href
    execFileSync('git', ['clone', '--depth', '1', repoUrl, shallowBranch], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    assert.equal(
      resolveAppVersion({ cwd: shallowBranch }),
      `0.0.0+g${headSha.slice(0, 8)}`,
    )

    execFileSync(
      'git',
      ['clone', '--depth', '1', '--branch', 'v1.0.0', repoUrl, shallowTag],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    assert.equal(resolveAppVersion({ cwd: shallowTag }), 'v1.0.0')
  } finally {
    rmSync(upstream, { recursive: true, force: true })
    rmSync(shallowBranch, { recursive: true, force: true })
    rmSync(shallowTag, { recursive: true, force: true })
  }
})

test('resolveAppVersion: falls back cleanly when directory is not a git repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mintodo-nongit-test-'))
  try {
    assert.equal(
      resolveAppVersion({ cwd: dir, fallbackVersion: '0.1.0' }),
      '0.1.0',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
