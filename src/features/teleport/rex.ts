import { type ExecResult } from '@earendil-works/pi-coding-agent'
import { Effect, Option } from 'effect'
import { type Static, type TSchema, Type } from 'typebox'
import { Value } from 'typebox/value'

import { jsonText, parseJsonText } from '#shared/utils/json'

import { type Exec, failureDetail, teleportCancelled, type TeleportError, teleportError } from './exec.js'

const PROMPT_SECONDS = 300
const REMOTE_EXEC_SECONDS = 120
const REX_TIMEOUT = 40_000
const LAUNCH_POLL = '500 millis'
const LAUNCH_TIMEOUT = '30 seconds'

/** Rex prompts only from an action in init.lua; a `rex do` script always gets `unsupported`. */
const PROMPT_ACTION = 'pi_prompt'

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
  last_exit: Type.Optional(Type.Unknown()),
})
const ProgramStatusSchema = Type.Object({
  records: Type.Array(Type.Object({ effective_app: Type.Optional(Type.String()), id: Type.Optional(Type.String()) })),
})
const ExecResultSchema = Type.Object({ code: Type.Number(), output: Type.Optional(Type.String()) })
const CreatedBlocksSchema = Type.Object({ block_ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }) })
/** Only the ID is required, so that a session Rex created is never left behind over an unexpected pane list. */
const CreatedSessionSchema = Type.Object({
  initial_windows: Type.Optional(Type.Array(Type.Object({ block_ids: Type.Optional(Type.Array(Type.String())) }))),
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

const succeeded = (result: ExecResult): Effect.Effect<ExecResult, TeleportError> =>
  result.code === 0 && !result.killed
    ? Effect.succeed(result)
    : Effect.fail(teleportError(`A Rex command failed: ${failureDetail(result) || `exit ${result.code}`}`))

const parse = <Schema extends TSchema>(result: ExecResult, schema: Schema) =>
  succeeded(result).pipe(
    Effect.flatMap(({ stdout }) => {
      const value: unknown = parseOrUndefined(stdout)
      return Value.Check(schema, value) ? Effect.succeed<Static<Schema>>(value) : Effect.fail(teleportError('Rex returned an unexpected response.'))
    })
  )

export type Rex = ReturnType<typeof makeRex>

/** Prompts go to the Rex apps of this machine's server; every other call goes to `host`. */
export const makeRex = (exec: Exec, bin: string, cwd: string) => {
  const run = (args: readonly string[], timeout = REX_TIMEOUT) => exec(bin, args, { cwd, timeout }).pipe(Effect.flatMap(succeeded), Effect.asVoid)
  const request = <Schema extends TSchema>(args: readonly string[], schema: Schema, timeout = REX_TIMEOUT) =>
    exec(bin, args, { cwd, timeout }).pipe(Effect.flatMap((result) => parse(result, schema)))

  const ask = (args: UiRequest) =>
    exec(bin, ['--timeout', `${PROMPT_SECONDS + 30}s`, 'do', PROMPT_ACTION, '--args', jsonText({ ...args, timeout: PROMPT_SECONDS })], {
      cwd,
      timeout: (PROMPT_SECONDS + 40) * 1000,
    }).pipe(
      Effect.filterOrElse(
        (result) => !result.stderr.includes(`no action named "${PROMPT_ACTION}"`),
        () =>
          Effect.fail(teleportError(`Rex has no ${PROMPT_ACTION} action. Add it to init.lua as the README shows, then run \`rex config reload\`.`))
      ),
      Effect.flatMap((result) => parse(result, UiAnswerSchema)),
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

  /** Starts `command` in a new pane through the host's interactive shell, which sets up `PATH` and hooks such as direnv. */
  const launched = (args: readonly string[], command: readonly string[]) =>
    request([...args, '--interactive', '--json', '--', ...command], CreatedBlocksSchema).pipe(Effect.map((created) => created.block_ids[0] ?? ''))

  /** Succeeds once Pi reports its program status, which it does only after it has loaded the session. */
  const piStarted = (host: string, session: string, block: string) =>
    Effect.gen(function* () {
      const { records } = yield* request(on(host, 'block', 'call', '-s', session, '-b', block, 'program_status'), ProgramStatusSchema)
      if (records.some((record) => record.id === undefined && record.effective_app === 'pi')) {
        return true
      }
      const process = yield* request(on(host, 'block', 'call', '-s', session, '-b', block, 'process'), ProcessSchema)
      if (process.last_exit !== undefined && process.last_exit !== null) {
        return yield* teleportError(`Pi exited in pane ${block} on ${host}. That pane shows why.`)
      }
      yield* Effect.sleep(LAUNCH_POLL)
      return false
    }).pipe(
      Effect.repeat({ until: (started) => started }),
      Effect.timeoutOption(LAUNCH_TIMEOUT),
      Effect.flatMap((started) =>
        Option.isSome(started)
          ? Effect.void
          : Effect.fail(teleportError(`Pi did not start in pane ${block} on ${host} within 30 seconds. That pane shows why.`))
      )
    )

  return {
    closeBlock: (host: string, session: string, block: string) => run(on(host, 'block', 'close', '-s', session, block)),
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
    kill: (host: string, session: string) => run(on(host, 'kill', session)),
    newSession: (host: string, label: string, window: string) =>
      request(on(host, 'new', label, '--window', window, '--json'), CreatedSessionSchema).pipe(
        Effect.map((created) => ({ block: created.initial_windows?.[0]?.block_ids?.[0], session: created.session_id }))
      ),
    newWindow: (host: string, session: string, label: string, directory: string, command: readonly string[]) =>
      launched(on(host, 'window', 'new', '-s', session, label, '-c', directory), command),
    piStarted,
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
    sessions: (host: string) => request(on(host, 'ls', '--json'), SessionsSchema).pipe(Effect.map(({ sessions }) => sessions)),
    split: (host: string, session: string, block: string, directory: string, command: readonly string[]) =>
      launched(on(host, 'split', '-s', session, '-b', block, '-c', directory), command),
    windows: (host: string, session: string) =>
      request(on(host, 'window', 'ls', '-s', session, '--json'), WindowsSchema).pipe(Effect.map(({ windows }) => windows)),
  }
}
