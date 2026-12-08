import { type AssistantMessage } from '@earendil-works/pi-ai'
import { Clock, Duration, Effect } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'

import { StatusBar } from '#shared/effect/app_services'
import { type Ui } from '#shared/effect/pi_services'

// Meridian's reports of its Anthropic upstream going silent, which is how a lost internet connection surfaces.
const STALL_ERROR = /Upstream stalled|upstream_timeout|maximum hold time/i
const STALL_LIMIT_ERROR = /retry limit has been reached/i
const PROBE_URL = 'https://api.anthropic.com'
const STATUS_KEY = 'retry:network'

export interface OfflineWaitOptions {
  readonly isOnline: Effect.Effect<boolean, never, HttpClient.HttpClient>
  readonly pollInterval: Duration.Input
  /** Meridian rejects a session's retries for this long after its third consecutive stall. */
  readonly stallCooldown: Duration.Input
}

/** Any HTTP response, whatever its status, proves the upstream is reachable. */
export const probeUpstream: Effect.Effect<boolean, never, HttpClient.HttpClient> = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient
  yield* Effect.scoped(HttpClient.withScope(client).execute(HttpClientRequest.head(PROBE_URL)))
  return true
}).pipe(
  Effect.timeout('5 seconds'),
  Effect.orElseSucceed(() => false)
)

const aborted = (signal: AbortSignal | undefined): Effect.Effect<void> =>
  signal === undefined
    ? Effect.never
    : Effect.callback<void>((resume) => {
        if (signal.aborted) {
          resume(Effect.void)
          return undefined
        }
        const onAbort = () => resume(Effect.void)
        signal.addEventListener('abort', onAbort, { once: true })
        return Effect.sync(() => signal.removeEventListener('abort', onAbort))
      })

/**
 * Holds a stalled turn until the upstream answers again, so Pi's retry does not spend its budget offline.
 * Resolves to whether it waited; false when the error is unrelated, the upstream is reachable, or the turn is cancelled.
 */
export const waitForUpstream = (
  message: AssistantMessage,
  signal: AbortSignal | undefined,
  options: OfflineWaitOptions
): Effect.Effect<boolean, never, HttpClient.HttpClient | StatusBar | Ui> =>
  Effect.gen(function* () {
    const errorMessage = message.errorMessage ?? ''
    if (!STALL_ERROR.test(errorMessage) || (yield* options.isOnline)) {
      return false
    }
    const failedAt = yield* Clock.currentTimeMillis
    const cooldown = Effect.gen(function* () {
      if (!STALL_LIMIT_ERROR.test(errorMessage)) {
        return
      }
      const elapsed = (yield* Clock.currentTimeMillis) - failedAt
      yield* Effect.sleep(Math.max(0, Duration.toMillis(options.stallCooldown) - elapsed))
    })
    const reconnected = Effect.sleep(options.pollInterval).pipe(
      Effect.andThen(options.isOnline),
      Effect.repeat({ until: (online) => online }),
      Effect.andThen(cooldown),
      Effect.as(true)
    )
    const channel = (yield* StatusBar).channel(STATUS_KEY, { tone: 'warning' })
    return yield* channel
      .set({ text: 'retry: waiting for network' })
      .pipe(Effect.andThen(Effect.raceFirst(reconnected, aborted(signal).pipe(Effect.as(false)))), Effect.ensuring(channel.clear))
  })
