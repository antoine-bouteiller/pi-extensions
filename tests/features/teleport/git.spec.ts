import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { Effect } from 'effect'
import { FileSystem } from 'effect/FileSystem'

import { REMOTE_CHECKOUT_SCRIPT, REMOTE_INSPECT_SCRIPT, repositoryPath } from '@/features/teleport/git.js'

const run = (cwd: string, ...argv: string[]) => {
  const result = Bun.spawnSync(argv, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
  return { code: result.exitCode, output: `${result.stdout.toString()}${result.stderr.toString()}`.trim() }
}
const git = (cwd: string, ...args: string[]) => {
  const result = run(cwd, 'git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args)
  if (result.code !== 0) {
    throw new Error(result.output)
  }
  return result.output
}

/** An origin whose `main` ignores `.env` and whose `feat/x` tracks it, and a host clone of `main`. */
const repositories = Effect.gen(function* () {
  const fs = yield* FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'teleport-git-' })
  const origin = `${root}/origin`
  const host = `${root}/host`
  yield* fs.makeDirectory(origin)
  git(origin, 'init', '--quiet')
  yield* fs.writeFileString(`${origin}/.gitignore`, '.env\n')
  git(origin, 'add', '.gitignore')
  git(origin, 'commit', '--quiet', '-m', 'base')
  git(root, 'clone', '--quiet', origin, host)
  git(origin, 'switch', '--quiet', '-c', 'feat/x')
  yield* fs.writeFileString(`${origin}/.env`, 'from the branch\n')
  git(origin, 'add', '--force', '.env')
  git(origin, 'commit', '--quiet', '-m', 'feature')
  const head = git(origin, 'rev-parse', 'HEAD')
  const checkout = () => run(host, 'sh', '-c', REMOTE_CHECKOUT_SCRIPT, 'sh', host, 'origin', 'refs/heads/feat/x', 'feat/x', 'feat/x', head)
  return { checkout, head, host, origin, root }
})

describe('host checkout', () => {
  it.scoped('creates the tracking branch at the pushed commit', () =>
    Effect.gen(function* () {
      const { checkout, head, host } = yield* repositories

      expect(checkout().code).toBe(0)
      expect(git(host, 'rev-parse', '--abbrev-ref', 'HEAD', '@{u}')).toBe('feat/x\norigin/feat/x')
      expect(git(host, 'rev-parse', 'HEAD')).toBe(head)
    })
  )

  it.scoped('fast-forwards a branch the host already has', () =>
    Effect.gen(function* () {
      const { checkout, head, host } = yield* repositories
      git(host, 'switch', '--quiet', '-c', 'feat/x')

      expect(checkout().code).toBe(0)
      expect(git(host, 'rev-parse', 'HEAD')).toBe(head)
    })
  )

  it.scoped('refuses tracked changes and commits that only the host has', () =>
    Effect.gen(function* () {
      const dirty = yield* repositories
      yield* (yield* FileSystem).writeFileString(`${dirty.host}/tracked`, 'x')
      git(dirty.host, 'add', 'tracked')
      const ahead = yield* repositories
      ahead.checkout()
      git(ahead.host, 'commit', '--quiet', '--allow-empty', '-m', 'host only')

      expect(dirty.checkout()).toEqual({ code: 1, output: `${dirty.host} has uncommitted changes` })
      expect(ahead.checkout()).toEqual({ code: 1, output: `feat/x in ${ahead.host} has commits that are not on origin` })
    })
  )

  it.scoped('keeps an ignored host file that the branch tracks', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem
      const { checkout, host } = yield* repositories
      yield* fs.writeFileString(`${host}/.env`, 'host secret\n')

      expect(checkout().code).toBe(1)
      expect(yield* fs.readFileString(`${host}/.env`)).toBe('host secret\n')
      expect(git(host, 'branch', '--show-current')).toBe('main')
    })
  )

  it.scoped('leaves the checkout alone when the remote branch moved since the local check', () =>
    Effect.gen(function* () {
      const { checkout, host, origin } = yield* repositories
      git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'pushed later')

      expect(checkout()).toEqual({ code: 1, output: 'origin moved feat/x since the local check. Teleport again.' })
      expect(git(host, 'branch', '--list', 'feat/x')).toBe('')
    })
  )

  it.scoped('reports the directory, checkout root, and fetch URLs of a directory under ~', () =>
    Effect.gen(function* () {
      const { host, root } = yield* repositories
      yield* (yield* FileSystem).makeDirectory(`${host}/web`)
      git(host, 'config', 'url.git@github.com:.insteadOf', 'gh:')
      git(host, 'remote', 'add', 'fork', 'gh:me/app.git')
      git(host, 'remote', 'set-url', '--add', 'fork', 'git@github.com:me/other.git')
      const inspect = (directory: string) => run(root, 'env', `HOME=${root}`, 'sh', '-c', REMOTE_INSPECT_SCRIPT, 'sh', directory)
      const top = git(host, 'rev-parse', '--show-toplevel')

      expect(inspect('~/host/web')).toEqual({
        code: 0,
        output: `dir ${top}/web\ntop ${top}\nremote fork git@github.com:me/app.git\nremote origin ${root}/origin`,
      })
      expect(inspect('~/missing')).toEqual({ code: 1, output: `${root}/missing does not exist` })
      expect(inspect(root)).toEqual({ code: 1, output: `${root} is not a git repository` })
    })
  )
})

describe('repositoryPath', () => {
  it.effect('matches the same repository across transports and spellings', () =>
    Effect.sync(() => {
      const paths = ['git@github.com:Me/App.git', 'ssh://git@github.com:22/me/app', 'https://github.com/me/app.git/', 'github-work:me/app'].map(
        repositoryPath
      )

      expect(new Set(paths)).toEqual(new Set(['me/app']))
      expect(repositoryPath('git@github.com:me/app-fork.git')).not.toBe('me/app')
    })
  )
})
