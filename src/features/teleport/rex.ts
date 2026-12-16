import { Effect } from 'effect'
import { type Static, type TSchema, Type } from 'typebox'
import { Value } from 'typebox/value'

import { jsonText, parseJsonText } from '#shared/utils/json'

import { type Exec, failureDetail, teleportCancelled, type TeleportError, teleportError } from './exec.js'

const PROMPT_SECONDS = 300
const REMOTE_EXEC_SECONDS = 120
const REX_TIMEOUT = 40_000

const UI_SCRIPT = `local value, why
if rex.args.items ~= nil then value, why = rex.ui.pick(rex.args) else value, why = rex.ui.input(rex.args) end
return { value = value, why = why }`

const EXEC_SCRIPT = `local result, err = rex.exec.session(rex.args.argv, { timeout = rex.args.timeout })
if result == nil then error(err, 0) end
return result`

const UiAnswerSchema = Type.Object({
  value: Type.Optional(Type.Union([Type.String(), Type.Object({ text: Type.String() })])),
  why: Type.Optional(Type.String()),
})
const HostsSchema = Type.Object({
  hosts: Type.Array(Type.Object({ endpoint: Type.Optional(Type.String()), label: Type.String({ minLength: 1 }), status: Type.String() })),
})
const SessionsSchema = Type.Object({
  sessions: Type.Array(Type.Object({ label: Type.Optional(Type.String()), session_id: Type.String({ minLength: 1 }) })),
})
const WindowsSchema = Type.Object({
  windows: Type.Array(
    Type.Object({ focused_block_id: Type.Optional(Type.String()), label: Type.Optional(Type.String()), window_id: Type.String({ minLength: 1 }) })
  ),
})
const ProcessSchema = Type.Object({
  child: Type.Optional(Type.Object({ cwd: Type.Optional(Type.String()) })),
  foreground: Type.Optional(Type.Object({ cwd: Type.Optional(Type.String()) })),
})
const ExecResultSchema = Type.Object({ code: Type.Number(), output: Type.Optional(Type.String()) })
const CreatedBlocksSchema = Type.Object({ block_ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }) })
const CreatedSessionSchema = Type.Object({
  initial_windows: Type.Array(Type.Object({ block_ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }) }), { minItems: 1 }),
  session_id: Type.String({ minLength: 1 }),
})

export interface PickItem {
  readonly icon?: string
  readonly id: string
  readonly subtitle?: string
  readonly title: string
}

/** An item id, or the text typed instead of choosing an item. */
export type PickAnswer = string | { readonly text: string }

/** Why `rex.ui` returned no answer, other than `cancelled`. */
const unanswered = (why: string | undefined): string => {
  switch (why) {
    case 'busy': {
      return 'every Rex app is showing another prompt'
    }
    case 'no_client': {
      return 'no Rex app is connected'
    }
    case 'timeout': {
      return `nobody answered within ${PROMPT_SECONDS / 60} minutes`
    }
    case 'unsupported': {
      return 'no connected Rex app can show prompts'
    }
    default: {
      return why ?? 'unknown reason'
    }
  }
}

interface UiRequest {
  readonly allow_other?: boolean
  readonly confirm?: string
  readonly items?: readonly PickItem[]
  readonly placeholder?: string
  readonly title: string
  readonly value?: string
}

const on = (host: string, ...args: string[]) => ['-S', host, ...args]

const parseOrUndefined = (text: string): unknown => {
  try {
    return parseJsonText(text)
  } catch {
    return undefined
  }
}

export type Rex = ReturnType<typeof makeRex>

/** Prompts go to the Rex apps of this machine's server; every other call goes to `host`. */
export const makeRex = (exec: Exec, bin: string, cwd: string) => {
  const run = (args: readonly string[], timeout = REX_TIMEOUT) =>
    exec(bin, args, { cwd, timeout }).pipe(
      Effect.filterOrElse(
        (result) => result.code === 0 && !result.killed,
        (result) => Effect.fail(teleportError(`A Rex command failed: ${failureDetail(result) || `exit ${result.code}`}`))
      )
    )
  const request = <Schema extends TSchema>(args: readonly string[], schema: Schema, timeout?: number) =>
    run(args, timeout).pipe(
      Effect.flatMap((result) => {
        const value: unknown = parseOrUndefined(result.stdout)
        return Value.Check(schema, value) ? Effect.succeed<Static<Schema>>(value) : Effect.fail(teleportError('Rex returned an unexpected response.'))
      })
    )

  const ask = (args: UiRequest) =>
    request(
      ['--timeout', `${PROMPT_SECONDS + 30}s`, 'do', '-e', UI_SCRIPT, '--args', jsonText({ ...args, timeout: PROMPT_SECONDS })],
      UiAnswerSchema,
      (PROMPT_SECONDS + 40) * 1000
    ).pipe(
      Effect.flatMap(({ value, why }) => {
        if (value !== undefined) {
          return Effect.succeed(value)
        }
        if (why === 'cancelled') {
          return Effect.fail(teleportCancelled())
        }
        return Effect.fail(teleportError(`Rex could not ask: ${unanswered(why)}.`))
      })
    )

  return {
    copy: (host: string, session: string, file: string, destination: string) => run(on(host, 'cp', '-s', session, file, `:${destination}`), 120_000),
    cwd: (host: string, session: string, block: string) =>
      request(on(host, 'block', 'call', '-s', session, '-b', block, 'process'), ProcessSchema).pipe(
        Effect.map((process) => process.foreground?.cwd ?? process.child?.cwd)
      ),
    /** Runs `argv` on the host in a hidden terminal of `session`. */
    execSession: (host: string, session: string, argv: readonly string[]) =>
      request(
        on(
          host,
          '--timeout',
          `${REMOTE_EXEC_SECONDS + 30}s`,
          'do',
          '-s',
          session,
          '-e',
          EXEC_SCRIPT,
          '--args',
          jsonText({ argv, timeout: REMOTE_EXEC_SECONDS })
        ),
        ExecResultSchema,
        (REMOTE_EXEC_SECONDS + 40) * 1000
      ).pipe(Effect.map((result) => ({ code: result.code, output: (result.output ?? '').trim() }))),
    hosts: () =>
      request(['hosts', 'check', '--json'], HostsSchema).pipe(Effect.map(({ hosts }) => hosts.filter((host) => host.status === 'reachable'))),
    input: (options: { readonly confirm?: string; readonly title: string; readonly value?: string }) =>
      ask(options).pipe(Effect.map((value) => (typeof value === 'string' ? value : value.text))),
    kill: (host: string, session: string) => run(on(host, 'kill', session)).pipe(Effect.ignore),
    newSession: (host: string, label: string, window: string) =>
      request(on(host, 'new', label, '--window', window, '--json'), CreatedSessionSchema).pipe(
        Effect.map((created) => ({ block: created.initial_windows[0]?.block_ids[0] ?? '', session: created.session_id }))
      ),
    newWindow: (host: string, session: string, label: string, directory: string) =>
      request(on(host, 'window', 'new', '-s', session, label, '-c', directory, '--json'), CreatedBlocksSchema).pipe(
        Effect.map((created) => created.block_ids[0] ?? '')
      ),
    pick: (options: {
      readonly confirm?: string
      readonly items: readonly PickItem[]
      readonly otherAllowed?: boolean
      readonly placeholder?: string
      readonly title: string
    }): Effect.Effect<PickAnswer, TeleportError> => {
      const { otherAllowed, ...rest } = options
      return ask({ ...rest, ...(otherAllowed === true && { allow_other: true }) })
    },
    send: (host: string, session: string, block: string, text: string) => run(on(host, 'send', '-s', session, '-b', block, '--submit', text)),
    sessions: (host: string) => request(on(host, 'ls', '--json'), SessionsSchema).pipe(Effect.map(({ sessions }) => sessions)),
    split: (host: string, session: string, block: string, directory: string) =>
      request(on(host, 'split', '-s', session, '-b', block, '-c', directory, '--json'), CreatedBlocksSchema).pipe(
        Effect.map((created) => created.block_ids[0] ?? '')
      ),
    windows: (host: string, session: string) =>
      request(on(host, 'window', 'ls', '-s', session, '--json'), WindowsSchema).pipe(Effect.map(({ windows }) => windows)),
  }
}
