import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent'
import { Clock, Context, Deferred, Effect, Exit, Fiber, HashMap, Option, Ref, Scope, Semaphore } from 'effect'
import { type Static, Type } from 'typebox'

import { ToolFailure } from '#shared/effect/errors'
import { type WorkingRecords } from '#shared/state/program_status'
import { createStatusChannel } from '#shared/state/status_bar'
import { isEmptyString, isTrue } from '#shared/utils/predicates'
import { truncateOutput, truncationNotice } from '#shared/utils/tool_output'

const status = createStatusChannel('background-poll', { priority: 20, tone: 'muted' })

const DEFAULT_INTERVAL_SECONDS = 10
const DEFAULT_TIMEOUT_SECONDS = 60 * 60
const POLL_COMMAND_TIMEOUT_MS = 30_000
/** Avoids codes that commonly mean "not ready yet", such as 3 from `systemctl is-active`. */
export const FAIL_FAST_EXIT_CODE = 99

export const BackgroundPollParams = Type.Object({
  command: Type.String({
    description: `Shell command to run repeatedly. Exit 0 when the awaited result is ready, exit ${FAIL_FAST_EXIT_CODE} when it has failed or can never become ready, and any other code while it is still pending. Print the observed state.`,
  }),
  interval_seconds: Type.Optional(
    Type.Number({
      description: `Seconds between attempts (default: ${DEFAULT_INTERVAL_SECONDS}).`,
      maximum: 3600,
      minimum: 1,
    })
  ),
  label: Type.Optional(Type.String({ description: 'Short description of the result being awaited.' })),
  timeout_seconds: Type.Optional(
    Type.Number({
      description: `Maximum total wait in seconds (default: ${DEFAULT_TIMEOUT_SECONDS}).`,
      maximum: 86_400,
      minimum: 1,
    })
  ),
})

type BackgroundPollInput = Static<typeof BackgroundPollParams>

export const BackgroundPollStopParams = Type.Object({
  task_id: Type.String({ description: 'Task id returned by background_poll, for example poll-<id>.' }),
})

type BackgroundPollStopInput = Static<typeof BackgroundPollStopParams>

interface PollResultDetails {
  taskId: string
  label: string
  command: string
  attempts: number
  elapsedMs: number
  outcome: 'completed' | 'failed' | 'timed-out' | 'error'
  exitCode?: number
}

interface PollCommandResult {
  readonly code: number
  readonly stderr: string
  readonly stdout: string
}

export type PollExec = (command: string, timeoutMs: number, cwd: string | undefined) => Effect.Effect<PollCommandResult, ToolFailure>

/** `sh` reports a killed-by-timeout command the way GNU `timeout` does, so the loop retries it. */
const TIMEOUT_EXIT_CODE = 124

interface PollExecOptions {
  cwd?: string
  signal: AbortSignal
  timeout: number
}

/**
 * Delegated to Pi instead of spawned here: `pi.exec` already owns the child's lifetime, timeout,
 * and teardown. A `killed` attempt is reported the way GNU `timeout` does, so a long attempt stays
 * a not-ready-yet signal and the loop retries it instead of failing the poll.
 */
const makePollExec =
  (pi: ExtensionAPI): PollExec =>
  (command, timeoutMs, cwd) =>
    Effect.tryPromise({
      catch: (cause) => ToolFailure.make({ cause, message: cause instanceof Error ? cause.message : String(cause) }),
      try: (signal) => {
        const options: PollExecOptions = { signal, timeout: timeoutMs }
        if (cwd !== undefined) {
          options.cwd = cwd
        }
        return pi.exec('sh', ['-lc', command], options)
      },
    }).pipe(
      Effect.map((result) =>
        isTrue(result.killed)
          ? { code: TIMEOUT_EXIT_CODE, stderr: `Poll command did not finish within ${timeoutMs}ms`, stdout: result.stdout }
          : result
      )
    )

/** @internal */
export interface PollLoopOptions {
  readonly command: string
  readonly cwd: string | undefined
  readonly exec: PollExec
  readonly intervalMs: number
  readonly label: string
  readonly taskId: string
  readonly timeoutMs: number
}

/** @internal */
export interface PollLoopResult {
  readonly details: PollResultDetails
  readonly output: string
}

/** @internal */
export const formatPollOutput = (stdout: string, stderr: string): string => {
  const output = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n')
  if (isEmptyString(output)) {
    return '(command produced no output)'
  }

  const truncated = truncateOutput(output, {
    from: 'tail',
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
  })
  return truncated.truncated ? truncated.content + truncationNotice(truncated, { from: 'tail' }) : truncated.content
}

/** @internal */
export const runPollLoop = (options: PollLoopOptions): Effect.Effect<PollLoopResult> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const deadline = startedAt + options.timeoutMs
    let attempts = 0
    let lastOutput = '(no poll attempt completed)'

    while (true) {
      const now = yield* Clock.currentTimeMillis
      if (now >= deadline) {
        return {
          details: {
            attempts,
            command: options.command,
            elapsedMs: now - startedAt,
            label: options.label,
            outcome: 'timed-out' as const,
            taskId: options.taskId,
          },
          output: lastOutput,
        }
      }

      attempts += 1
      const commandResult = yield* Effect.result(
        options.exec(options.command, Math.min(POLL_COMMAND_TIMEOUT_MS, Math.max(1, deadline - now)), options.cwd)
      )
      if (commandResult._tag === 'Failure') {
        const failedAt = yield* Clock.currentTimeMillis
        return {
          details: {
            attempts,
            command: options.command,
            elapsedMs: failedAt - startedAt,
            label: options.label,
            outcome: 'error' as const,
            taskId: options.taskId,
          },
          output: commandResult.failure.message,
        }
      }

      lastOutput = formatPollOutput(commandResult.success.stdout, commandResult.success.stderr)
      if (commandResult.success.code === 0 || commandResult.success.code === FAIL_FAST_EXIT_CODE) {
        const completedAt = yield* Clock.currentTimeMillis
        return {
          details: {
            attempts,
            command: options.command,
            elapsedMs: completedAt - startedAt,
            exitCode: commandResult.success.code,
            label: options.label,
            outcome: commandResult.success.code === 0 ? ('completed' as const) : ('failed' as const),
            taskId: options.taskId,
          },
          output: lastOutput,
        }
      }

      const afterAttempt = yield* Clock.currentTimeMillis
      const remaining = deadline - afterAttempt
      if (remaining > 0) {
        yield* Effect.sleep(Math.min(Math.max(1, options.intervalMs), remaining))
      }
    }
  })

interface PollTask {
  readonly fiber: Fiber.Fiber<void>
  readonly label: string
  readonly startedAt: number
}

interface PollStateFields {
  readonly mutex: Semaphore.Semaphore
  readonly programStatus: WorkingRecords
  readonly sessionScope: Ref.Ref<Option.Option<Scope.Closeable>>
  readonly shuttingDown: Ref.Ref<boolean>
  readonly tasks: Ref.Ref<HashMap.HashMap<string, PollTask>>
}

class PollState extends Context.Service<PollState, PollStateFields>()('pi-extensions/features/background_poll/poll/PollState') {}

/** @internal */
export const formatElapsed = (ms: number): string => {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
  }
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

const updateStatus = (state: PollStateFields, ctx: ExtensionContext): Effect.Effect<void> =>
  Effect.gen(function* () {
    const tasks = yield* Ref.get(state.tasks)
    const startTimes = [...HashMap.values(tasks)].map((task) => task.startedAt)
    const now = yield* Clock.currentTimeMillis
    yield* Effect.sync(() => {
      const count = startTimes.length
      if (count === 0) {
        status.clear(ctx)
      } else {
        status.set(ctx, { text: `${count} background poll${count === 1 ? '' : 's'} (${formatElapsed(now - Math.min(...startTimes))})` })
      }
    })
  })

const STATUS_TICK = '1 second'

const OUTCOME_HEADLINES = {
  completed: 'Background poll completed',
  error: 'Background poll failed',
  failed: 'Background poll reported a failure',
  'timed-out': 'Background poll timed out',
}

const wakeAgent = (
  pi: ExtensionAPI,
  state: PollStateFields,
  sessionScope: Scope.Closeable,
  result: PollLoopResult,
  ctx: ExtensionContext
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const current = yield* Ref.get(state.sessionScope)
    if (Option.isNone(current) || current.value !== sessionScope) {
      return
    }

    const { details, output } = result
    const headline = `${OUTCOME_HEADLINES[details.outcome]}: ${details.label}`
    yield* Effect.sync(() => {
      pi.sendMessage(
        {
          content: `${headline}\nTask: ${details.taskId}\nAttempts: ${details.attempts}\n\n${output}`,
          customType: 'background-poll-result',
          details,
          display: true,
        },
        { deliverAs: 'followUp', triggerTurn: true }
      )
      if (ctx.hasUI) {
        ctx.ui.notify(headline, details.outcome === 'completed' ? 'info' : 'warning')
      }
    })
  })

const startSession = Effect.gen(function* () {
  const state = yield* PollState
  yield* state.mutex.withPermits(1)(
    Effect.gen(function* () {
      const next = yield* Scope.make()
      yield* Ref.set(state.shuttingDown, false)
      const previous = yield* Ref.getAndSet(state.sessionScope, Option.some(next))
      if (Option.isSome(previous)) {
        yield* Scope.close(previous.value, Exit.void)
      }
    })
  )
})

const stopSession = (ctx: ExtensionContext): Effect.Effect<void, never, PollState> =>
  Effect.gen(function* () {
    const state = yield* PollState
    yield* state.mutex.withPermits(1)(
      Effect.gen(function* () {
        yield* Ref.set(state.shuttingDown, true)
        const current = yield* Ref.getAndSet(state.sessionScope, Option.none())
        if (Option.isSome(current)) {
          yield* Scope.close(current.value, Exit.void)
        }
        yield* Ref.set(state.tasks, HashMap.empty())
        yield* updateStatus(state, ctx)
        yield* Effect.sync(state.programStatus.clearAll)
      })
    )
  })

const registerPoll = (
  pi: ExtensionAPI,
  exec: PollExec,
  toolCallId: string,
  params: BackgroundPollInput,
  ctx: ExtensionContext
): Effect.Effect<void, ToolFailure, PollState> =>
  Effect.gen(function* () {
    const state = yield* PollState
    yield* state.mutex.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(state.sessionScope)
        if (Option.isNone(current)) {
          const message = (yield* Ref.get(state.shuttingDown))
            ? 'Cannot register a background poll during shutdown'
            : 'Cannot register a background poll without an active session'
          return yield* ToolFailure.make({ message })
        }

        const sessionScope = current.value
        const taskId = `poll-${toolCallId}`
        const label = params.label?.trim() || params.command
        const start = yield* Deferred.make<void>()
        const startedAt = yield* Clock.currentTimeMillis
        const record = yield* Effect.sync(() => state.programStatus.start(ctx.mode, label))
        const loop = Deferred.await(start).pipe(
          // Child ticker keeps the elapsed time live; it is interrupted when this task's fiber ends.
          Effect.andThen(Effect.forkChild(Effect.forever(Effect.sleep(STATUS_TICK).pipe(Effect.andThen(updateStatus(state, ctx)))))),
          Effect.andThen(
            runPollLoop({
              command: params.command,
              cwd: ctx.cwd,
              exec,
              intervalMs: (params.interval_seconds ?? DEFAULT_INTERVAL_SECONDS) * 1000,
              label,
              taskId,
              timeoutMs: (params.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
            })
          ),
          Effect.flatMap((result) => wakeAgent(pi, state, sessionScope, result, ctx)),
          Effect.ensuring(
            Effect.gen(function* () {
              yield* Ref.update(state.tasks, HashMap.remove(taskId))
              yield* updateStatus(state, ctx)
              yield* Effect.sync(() => state.programStatus.end(record))
            })
          )
        )
        const fiber = yield* Effect.forkIn(loop, sessionScope)
        yield* Ref.update(state.tasks, HashMap.set(taskId, { fiber, label, startedAt }))
        yield* updateStatus(state, ctx)
        yield* Deferred.succeed(start, undefined)
        return undefined
      })
    )
  })

const stopPoll = (taskId: string): Effect.Effect<PollStopResult, ToolFailure, PollState> =>
  Effect.gen(function* () {
    const state = yield* PollState
    return yield* state.mutex.withPermits(1)(
      Effect.gen(function* () {
        const tasks = yield* Ref.get(state.tasks)
        const task = HashMap.get(tasks, taskId)
        if (Option.isNone(task)) {
          const running = [...HashMap.keys(tasks)]
          const message = `No running background poll ${taskId}. ${running.length === 0 ? 'No polls are running.' : `Running: ${running.join(', ')}.`}`
          return yield* ToolFailure.make({ message })
        }
        yield* Fiber.interrupt(task.value.fiber)
        return {
          content: [{ text: `Stopped background poll ${taskId} (${task.value.label}). It will not wake the agent.`, type: 'text' as const }],
          details: { label: task.value.label, taskId },
        }
      })
    )
  })

export interface PollStopResult {
  readonly content: { type: 'text'; text: string }[]
  readonly details: { label: string; taskId: string }
}

export interface PollRegistration {
  readonly content: { type: 'text'; text: string }[]
  readonly details: {
    command: string
    intervalSeconds: number
    label: string
    taskId: string
    timeoutSeconds: number
  }
  readonly terminate: true
}

export interface PollHandlers {
  readonly registerTask: (
    toolCallId: string,
    params: BackgroundPollInput,
    signal: AbortSignal | undefined,
    ctx: ExtensionContext
  ) => Effect.Effect<PollRegistration, ToolFailure>
  readonly startSession: Effect.Effect<void>
  readonly stopSession: (ctx: ExtensionContext) => Effect.Effect<void>
  readonly stopTask: (params: BackgroundPollStopInput) => Effect.Effect<PollStopResult, ToolFailure>
}

export const makePollHandlers = (pi: ExtensionAPI, programStatus: WorkingRecords, exec: PollExec = makePollExec(pi)): PollHandlers => {
  const pollState: PollStateFields = {
    mutex: Semaphore.makeUnsafe(1),
    programStatus,
    sessionScope: Ref.makeUnsafe<Option.Option<Scope.Closeable>>(Option.none()),
    shuttingDown: Ref.makeUnsafe(false),
    tasks: Ref.makeUnsafe(HashMap.empty<string, PollTask>()),
  }

  return {
    registerTask: (toolCallId, params, signal, ctx) =>
      Effect.suspend(() =>
        isTrue(signal?.aborted)
          ? ToolFailure.make({ message: 'Background poll registration was cancelled' })
          : registerPoll(pi, exec, toolCallId, params, ctx)
      ).pipe(
        Effect.provideService(PollState, pollState),
        Effect.map(() => {
          const taskId = `poll-${toolCallId}`
          const label = params.label?.trim() || params.command
          return {
            content: [
              {
                text: `Registered background poll ${taskId} (${label}). Stop now; the agent will be woken automatically when it completes, times out, or fails. Do not poll it manually.`,
                type: 'text' as const,
              },
            ],
            details: {
              command: params.command,
              intervalSeconds: params.interval_seconds ?? DEFAULT_INTERVAL_SECONDS,
              label,
              taskId,
              timeoutSeconds: params.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS,
            },
            terminate: true as const,
          }
        })
      ),
    startSession: startSession.pipe(Effect.provideService(PollState, pollState)),
    stopSession: (ctx) => stopSession(ctx).pipe(Effect.provideService(PollState, pollState)),
    stopTask: (params) => stopPoll(params.task_id.trim()).pipe(Effect.provideService(PollState, pollState)),
  }
}
