import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { asCommand, asExtensionContext, asResult } from '@tests/utils/casts.js'
import { createFakePi } from '@tests/utils/fake_pi.js'
import { runtimeWithEnvironment } from '@tests/utils/runtime.js'
import { Effect } from 'effect'
import { FileSystem } from 'effect/FileSystem'

import { feature } from '@/features/teleport/index.js'
import { jsonText, parseJsonText } from '@/shared/utils/json.js'

const HEAD = 'a'.repeat(40)
const HOST = 'devbox'
const SESSION = 'session:remote'
const WINDOW = 'window:remote'
const PANE = 'block:remote'

interface Result {
  readonly code: number
  readonly stderr: string
  readonly stdout: string
}
const ok = (stdout = ''): Result => ({ code: 0, stderr: '', stdout })
const json = (value: Parameters<typeof jsonText>[0]) => ok(jsonText(value))
const failed = (stderr: string): Result => ({ code: 1, stderr, stdout: '' })

interface Scenario {
  /** Overrides keyed by the git arguments joined with spaces. */
  readonly git?: Readonly<Record<string, Result>>
  /** Answers to Rex prompts, in order: an item id, `{ text }`, or `{ why }` for no answer. */
  readonly answers: readonly (string | { readonly text: string } | { readonly why: string })[]
  readonly remoteUrl?: string
  readonly checkout?: { readonly code: number; readonly output: string }
}

const localGit = (args: string[]): Result => {
  switch (args.join(' ')) {
    case 'rev-parse --show-toplevel': {
      return ok('/home/me/code/app\n')
    }
    case 'rev-parse --show-prefix': {
      return ok('web/\n')
    }
    case 'symbolic-ref --quiet --short HEAD': {
      return ok('feat/x\n')
    }
    case 'status --porcelain': {
      return ok('')
    }
    case 'config branch.feat/x.remote': {
      return ok('origin\n')
    }
    case 'config branch.feat/x.merge': {
      return ok('refs/heads/feat/x\n')
    }
    case 'remote get-url origin': {
      return ok('git@github.com:me/app.git\n')
    }
    case 'rev-parse HEAD': {
      return ok(`${HEAD}\n`)
    }
    case 'ls-remote origin refs/heads/feat/x': {
      return ok(`${HEAD}\trefs/heads/feat/x\n`)
    }
    default: {
      return failed(`unexpected git ${args.join(' ')}`)
    }
  }
}

/** Rex arguments without the host and timeout options. */
const withoutGlobalOptions = (args: string[]) =>
  args.filter((arg, index) => arg !== '-S' && arg !== '--timeout' && args[index - 1] !== '-S' && args[index - 1] !== '--timeout')

const harness = (scenario: Scenario) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'teleport-' })
    const sessionFile = `${directory}/2026_abc.jsonl`
    yield* fs.writeFileString(sessionFile, '{}\n')
    const rexCalls: string[][] = []
    const answers = [...scenario.answers]
    const answer = () => {
      const next = answers.shift()
      if (next === undefined) {
        return json({ why: 'timeout' })
      }
      return json(typeof next === 'object' && 'why' in next ? next : { value: next })
    }
    const lua = (argv: string[]) => {
      const request = asResult<{ argv?: string[] }>(parseJsonText(argv[argv.indexOf('--args') + 1] ?? '{}'))
      if (request.argv === undefined) {
        return answer()
      }
      if (request.argv.length === 5) {
        return json({ code: 0, output: `top /srv/app\nremote origin ${scenario.remoteUrl ?? 'https://github.com/me/app'}` })
      }
      return json(scenario.checkout ?? { code: 0, output: '' })
    }
    const created = json({ block_ids: ['block:created'] })
    const replies = new Map<string, (argv: string[]) => Result>([
      ['block call', () => json({ foreground: { cwd: '/srv/app/web' } })],
      ['do', lua],
      [
        'hosts check',
        () =>
          json({
            hosts: [
              { endpoint: 'ssh://devbox', label: HOST, status: 'reachable' },
              { label: 'offline', status: 'unreachable' },
            ],
          }),
      ],
      ['ls', () => json({ sessions: [{ label: 'work', session_id: SESSION }] })],
      ['new', () => json({ initial_windows: [{ block_ids: ['block:created'] }], session_id: 'session:created' })],
      ['split', () => created],
      ['window ls', () => json({ windows: [{ focused_block_id: PANE, label: 'shell', window_id: WINDOW }] })],
      ['window new', () => created],
    ])
    const remote = (args: string[]): Result => {
      const argv = withoutGlobalOptions(args)
      const reply = replies.get(argv.slice(0, 2).join(' ')) ?? replies.get(argv[0] ?? '')
      return reply === undefined ? ok() : reply(argv)
    }
    const fixture = createFakePi({
      exec: (command, args) => {
        if (command === 'git') {
          return Promise.resolve(scenario.git?.[args.join(' ')] ?? localGit(args))
        }
        rexCalls.push(args)
        return Promise.resolve(remote(args))
      },
    })
    feature().implementation.register(fixture.pi, runtimeWithEnvironment({ HOME: '/home/me' }))
    const notifications: { level: string; message: string }[] = []
    const state = { shutdown: false }
    const ctx = asExtensionContext({
      cwd: '/home/me/code/app/web',
      hasUI: true,
      isIdle: () => true,
      sessionManager: { getSessionFile: () => sessionFile },
      shutdown: () => {
        state.shutdown = true
      },
      ui: {
        notify: (message: string, level: string) => notifications.push({ level, message }),
        setStatus: () => undefined,
      },
    })
    const { handler } = asCommand<{ handler: (args: string, ctx: unknown) => Promise<void> }>(fixture.state.commands.get('teleport'))
    yield* Effect.promise(() => handler('', ctx))
    const calls = rexCalls.map(withoutGlobalOptions)
    return { calls, notifications, sessionFile, state }
  })

const sent = (calls: string[][]) => calls.find((args) => args[0] === 'send')?.at(-1)

describe('teleport', () => {
  it.scoped('splits the chosen tab in its project directory and resumes the session there', () =>
    Effect.gen(function* () {
      const { calls, notifications, sessionFile, state } = yield* harness({ answers: [HOST, SESSION, WINDOW] })

      expect(calls.find((args) => args[0] === 'split')).toEqual(['split', '-s', SESSION, '-b', PANE, '-c', '/srv/app/web', '--json'])
      expect(calls.find((args) => args[0] === 'cp')).toEqual(['cp', '-s', SESSION, sessionFile, ':/tmp/pi-teleport-2026_abc.jsonl'])
      expect(sent(calls)).toBe("cd '/srv/app/web' && pi --fork '/tmp/pi-teleport-2026_abc.jsonl'")
      expect(state.shutdown).toBeTrue()
      expect(notifications).toEqual([{ level: 'info', message: 'Teleported to devbox. This Pi now exits.' }])
    })
  )

  it.scoped('asks for the directory of a new tab, starting from the local path under ~', () =>
    Effect.gen(function* () {
      const { calls, state } = yield* harness({ answers: [HOST, SESSION, { text: 'review' }, '~/code/app'] })

      const prompts = calls
        .filter((args) => args[0] === 'do')
        .map((args) => asResult<{ items?: unknown; value?: string }>(parseJsonText(args.at(-1) ?? '')))
      expect(prompts.find((prompt) => prompt.items === undefined)?.value).toBe('~/code/app/web')
      expect(calls.find((args) => args[0] === 'window' && args[1] === 'new')).toEqual([
        'window',
        'new',
        '-s',
        SESSION,
        'review',
        '-c',
        '/srv/app/web',
        '--json',
      ])
      expect(state.shutdown).toBeTrue()
    })
  )

  it.scoped('stops before contacting Rex while changes are uncommitted or unpushed', () =>
    Effect.gen(function* () {
      const dirty = yield* harness({ answers: [], git: { 'status --porcelain': ok(' M web/app.ts\n') } })
      const unpushed = yield* harness({ answers: [], git: { 'ls-remote origin refs/heads/feat/x': ok(`${'b'.repeat(40)}\trefs/heads/feat/x\n`) } })

      expect(dirty.calls).toEqual([])
      expect(dirty.notifications).toEqual([{ level: 'error', message: 'Commit or stash 1 uncommitted change before teleporting.' }])
      expect(unpushed.calls).toEqual([])
      expect(unpushed.notifications[0]?.message).toStartWith('Push feat/x to origin before teleporting')
      expect(dirty.state.shutdown || unpushed.state.shutdown).toBeFalse()
    })
  )

  it.scoped('fails and removes the new session when the host directory is another repository', () =>
    Effect.gen(function* () {
      const { calls, notifications, state } = yield* harness({ answers: [HOST, 'new', '~/code/app'], remoteUrl: 'git@github.com:me/other.git' })

      expect(calls.find((args) => args[0] === 'kill')).toEqual(['kill', 'session:created'])
      expect(sent(calls)).toBeUndefined()
      expect(notifications).toEqual([{ level: 'error', message: '/srv/app on devbox is not a checkout of git@github.com:me/app.git.' }])
      expect(state.shutdown).toBeFalse()
    })
  )

  it.scoped('reports a failed checkout on the host and keeps this Pi', () =>
    Effect.gen(function* () {
      const { calls, notifications, state } = yield* harness({
        answers: [HOST, SESSION, WINDOW],
        checkout: { code: 1, output: '/srv/app has uncommitted changes' },
      })

      expect(calls.some((args) => args[0] === 'cp' || args[0] === 'split')).toBeFalse()
      expect(notifications).toEqual([{ level: 'error', message: 'Checking out feat/x on devbox failed: /srv/app has uncommitted changes' }])
      expect(state.shutdown).toBeFalse()
    })
  )

  it.scoped('fails when Rex cannot show the prompt, and treats a dismissed prompt as a cancellation', () =>
    Effect.gen(function* () {
      const unsupported = yield* harness({ answers: [{ why: 'unsupported' }] })
      const cancelled = yield* harness({ answers: [HOST, { why: 'cancelled' }] })

      expect(unsupported.notifications).toEqual([{ level: 'error', message: 'Rex could not ask: no connected Rex app can show prompts.' }])
      expect(cancelled.notifications).toEqual([{ level: 'info', message: 'Teleport cancelled.' }])
      expect(unsupported.state.shutdown || cancelled.state.shutdown).toBeFalse()
    })
  )
})
