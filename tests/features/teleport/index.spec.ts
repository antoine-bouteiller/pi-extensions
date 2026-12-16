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
  /** Answers to Rex prompts, in order: an item id, `{ text }`, or `{ why }` for no answer. */
  readonly answers: readonly (string | { readonly text: string } | { readonly why: string })[]
  /** Overrides keyed by the git arguments joined with spaces. */
  readonly git?: Readonly<Record<string, Result>>
  /** Overrides keyed by the Rex command, such as `cp` or `kill`. */
  readonly rex?: Readonly<Record<string, Result>>
  readonly remoteUrl?: string
  readonly checkout?: { readonly code: number; readonly output: string }
  /** Whether Pi in the new pane reports its program status; otherwise it exits. */
  readonly piStarts?: boolean
}

const STAGING = '/tmp/pi-teleport.abc'
const missingAction = failed('Error: no action named "pi_prompt". Run "rex actions" to list them.')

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

/** The JSON passed with `--args`. */
const argsOf = (argv: readonly string[]) =>
  asResult<{ argv?: string[]; items?: unknown; value?: string }>(parseJsonText(argv[argv.indexOf('--args') + 1] ?? '{}'))

const harness = (scenario: Scenario) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'teleport-' })
    const sessionFile = `${directory}/2026_abc.jsonl`
    yield* fs.writeFileString(sessionFile, '{}\n')
    const rexCalls: string[][] = []
    const answers = [...scenario.answers]
    const prompt = () => {
      const next = answers.shift()
      if (next === undefined) {
        return json({ why: 'timeout' })
      }
      return json(typeof next === 'object' && 'why' in next ? next : { value: next })
    }
    /** `rex.exec.session` on the host, told apart by the shell script it runs. */
    const onHost = (argv: readonly string[]) => {
      const [program, , script = '', , requested = ''] = argv
      if (program === 'rm') {
        return json({ code: 0, output: '' })
      }
      if (script.startsWith('mktemp')) {
        return json({ code: 0, output: STAGING })
      }
      if (script.includes('rev-parse --show-toplevel')) {
        const resolved = requested.replace(/^~\/code/, '/srv')
        return json({ code: 0, output: `dir ${resolved}\ntop /srv/app\nremote origin ${scenario.remoteUrl ?? 'https://github.com/me/app'}` })
      }
      return json(scenario.checkout ?? { code: 0, output: '' })
    }
    const started = scenario.piStarts ?? true
    const created = json({ block_ids: ['block:pi'] })
    const replies = new Map<string, (argv: string[]) => Result>([
      ['block close', () => ok()],
      ['cp', () => ok()],
      ['do', (argv) => (argv[1] === 'pi_prompt' ? prompt() : onHost(argsOf(argv).argv ?? []))],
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
      ['kill', () => ok()],
      ['ls', () => json({ sessions: [{ label: 'work', session_id: SESSION }] })],
      ['new', () => json({ initial_windows: [{ block_ids: ['block:first'] }], session_id: 'session:created' })],
      ['program_status', () => json({ records: started ? [{ app: 'pi', effective_app: 'pi', state: 'idle' }] : [] })],
      [
        'process',
        (argv) => json(argv.includes('block:pi') ? { last_exit: { code: 1 } } : { foreground: { cwd: '/srv/app/backend' }, last_exit: null }),
      ],
      ['split', () => created],
      ['window ls', () => json({ windows: [{ focused_block_id: PANE, label: 'shell', window_id: WINDOW }] })],
      ['window new', () => created],
    ])
    const remote = (args: string[]): Result => {
      const argv = withoutGlobalOptions(args)
      const key = argv[0] === 'block' && argv[1] === 'call' ? (argv.at(-1) ?? '') : argv.slice(0, 2).join(' ')
      const override = scenario.rex?.[argv[0] ?? '']
      const reply = replies.get(key) ?? replies.get(argv[0] ?? '')
      if (override !== undefined) {
        return override
      }
      return reply === undefined ? failed(`unexpected rex ${argv.join(' ')}`) : reply(argv)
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
    const statuses: (string | undefined)[] = []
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
        setStatus: (_key: string, text: string | undefined) => statuses.push(text),
      },
    })
    const { handler } = asCommand<{ handler: (args: string, ctx: unknown) => Promise<void> }>(fixture.state.commands.get('teleport'))
    yield* Effect.promise(() => handler('', ctx))
    const calls = rexCalls.map(withoutGlobalOptions)
    return { calls, notifications, sessionFile, state, statuses }
  })

const find = (calls: string[][], ...prefix: string[]) => calls.find((args) => prefix.every((part, index) => args[index] === part))
const ranOnHost = (calls: string[][], program: string) => calls.some((args) => args[0] === 'do' && argsOf(args).argv?.[0] === program)
const forked = ['--interactive', '--json', '--', 'pi', '--fork', `${STAGING}/2026_abc.jsonl`]

describe('teleport', () => {
  it.scoped('starts Pi in a split of the chosen tab, in its pane directory, and exits once that Pi reports', () =>
    Effect.gen(function* () {
      const { calls, notifications, sessionFile, state, statuses } = yield* harness({ answers: [HOST, SESSION, WINDOW] })

      expect(find(calls, 'cp')).toEqual(['cp', '-s', SESSION, sessionFile, `:${STAGING}/2026_abc.jsonl`])
      expect(find(calls, 'split')).toEqual(['split', '-s', SESSION, '-b', PANE, '-c', '/srv/app/backend', ...forked])
      expect(state.shutdown).toBeTrue()
      expect(notifications).toEqual([{ level: 'info', message: 'Teleported to devbox. This Pi now exits.' }])
      expect(statuses.at(-1)).toBeUndefined()
    })
  )

  it.scoped('asks for the directory of a new tab, starting from the local path under ~', () =>
    Effect.gen(function* () {
      const { calls, state } = yield* harness({ answers: [HOST, SESSION, { text: 'review' }, '~/code/app/web'] })

      const prompts = calls.filter((args) => args[1] === 'pi_prompt').map(argsOf)
      expect(prompts.find((prompt) => prompt.items === undefined)?.value).toBe('~/code/app/web')
      expect(find(calls, 'window', 'new')).toEqual(['window', 'new', '-s', SESSION, 'review', '-c', '/srv/app/web', ...forked])
      expect(state.shutdown).toBeTrue()
    })
  )

  it.scoped('replaces the first pane of a new session with Pi once it reports', () =>
    Effect.gen(function* () {
      const { calls, state } = yield* harness({ answers: [HOST, 'new', '~/code/app/web'] })

      expect(find(calls, 'new')).toEqual(['new', 'app', '--window', 'feat/x', '--json'])
      expect(find(calls, 'split')).toEqual(['split', '-s', 'session:created', '-b', 'block:first', '-c', '/srv/app/web', ...forked])
      expect(find(calls, 'block', 'close')).toEqual(['block', 'close', '-s', 'session:created', 'block:first'])
      expect(state.shutdown).toBeTrue()
    })
  )

  it.scoped('keeps this Pi when the Pi on the host exits before reporting', () =>
    Effect.gen(function* () {
      const { calls, notifications, state, statuses } = yield* harness({ answers: [HOST, 'new', '~/code/app/web'], piStarts: false })

      expect(notifications).toEqual([{ level: 'error', message: 'Pi exited in pane block:pi on devbox. That pane shows why.' }])
      expect(find(calls, 'kill')).toBeUndefined()
      expect(state.shutdown).toBeFalse()
      expect(statuses.at(-1)).toBeUndefined()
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

      expect(find(calls, 'kill')).toEqual(['kill', 'session:created'])
      expect(find(calls, 'split')).toBeUndefined()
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

  it.scoped('removes the staged copy and the new session when the copy fails, and says when the session stays', () =>
    Effect.gen(function* () {
      const removed = yield* harness({ answers: [HOST, 'new', '~/code/app'], rex: { cp: failed('Error: no space left') } })
      const stuck = yield* harness({
        answers: [HOST, 'new', '~/code/app'],
        rex: { cp: failed('Error: no space left'), kill: failed('Error: refused') },
      })

      expect(ranOnHost(removed.calls, 'rm')).toBeTrue()
      expect(find(removed.calls, 'kill')).toEqual(['kill', 'session:created'])
      expect(removed.notifications).toEqual([{ level: 'error', message: 'A Rex command failed: Error: no space left' }])
      expect(stuck.notifications).toEqual([
        { level: 'error', message: 'A Rex command failed: Error: no space left. The new session session:created on devbox could not be removed.' },
      ])
      expect(removed.statuses.at(-1)).toBeUndefined()
    })
  )

  it.scoped('fails when Rex cannot prompt, and treats a dismissed prompt as a cancellation', () =>
    Effect.gen(function* () {
      const unsupported = yield* harness({ answers: [{ why: 'unsupported' }] })
      const unconfigured = yield* harness({ answers: [], rex: { do: missingAction } })
      const cancelled = yield* harness({ answers: [HOST, { why: 'cancelled' }] })

      expect(unsupported.notifications).toEqual([{ level: 'error', message: 'Rex could not ask: no connected Rex app can show prompts.' }])
      expect(unconfigured.notifications[0]?.message).toStartWith('Rex has no pi_prompt action.')
      expect(cancelled.notifications).toEqual([{ level: 'info', message: 'Teleport cancelled.' }])
      expect(unsupported.state.shutdown || unconfigured.state.shutdown || cancelled.state.shutdown).toBeFalse()
    })
  )
})
