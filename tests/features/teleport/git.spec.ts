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

/** An origin with `main` and `feat/x`, and a host clone of it. */
const repositories = Effect.gen(function* () {
  const fs = yield* FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'teleport-git-' })
  const origin = `${root}/origin`
  const host = `${root}/host`
  yield* fs.makeDirectory(origin)
  git(origin, 'init', '--quiet')
  git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  git(root, 'clone', '--quiet', origin, host)
  git(origin, 'switch', '--quiet', '-c', 'feat/x')
  git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'feature')
  const head = git(origin, 'rev-parse', 'HEAD')
  const checkout = () => run(host, 'sh', '-c', REMOTE_CHECKOUT_SCRIPT, 'sh', host, 'origin', 'refs/heads/feat/x', 'feat/x', 'feat/x', head)
  return { checkout, head, host, root }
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

  it.scoped('reports the checkout root and remotes of a directory under ~', () =>
    Effect.gen(function* () {
      const { host, root } = yield* repositories
      git(host, 'remote', 'add', 'fork', 'git@github.com:me/app.git')
      const inspect = (directory: string) => run(root, 'env', `HOME=${root}`, 'sh', '-c', REMOTE_INSPECT_SCRIPT, 'sh', directory)

      expect(inspect('~/host')).toEqual({
        code: 0,
        output: `top ${git(host, 'rev-parse', '--show-toplevel')}\nremote origin ${root}/origin\nremote fork git@github.com:me/app.git`,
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
