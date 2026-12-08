import { type AssistantMessage } from '@earendil-works/pi-ai'
import { makeAbortController } from '@tests/utils/abort_controller.js'
import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { Effect, Fiber } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { TestClock } from 'effect/testing'

import { type OfflineWaitOptions, waitForUpstream } from '@/features/provider_retry/offline.js'
import { StatusBarLive } from '@/shared/effect/app_services.js'
import { Ui } from '@/shared/effect/pi_services.js'
import { statusBar } from '@/shared/state/status_bar.js'

const STALL = 'server error: {"type":"error","error":{"type":"upstream_timeout","message":"Upstream stalled: no data for 150607ms"}}'
const STALL_LIMIT =
  '400 {"type":"error","error":{"type":"invalid_request_error","message":"Upstream stalled with no data for 1003994ms — the 3rd consecutive stall on this session (limit 90000ms). The retry limit has been reached."}}'
const STATUS_KEY = 'retry:network'

const assistant = (errorMessage: string): AssistantMessage => ({
  api: 'anthropic-messages',
  content: [],
  errorMessage,
  model: 'test',
  provider: 'test',
  role: 'assistant',
  stopReason: 'error',
  timestamp: 0,
  usage: { cacheRead: 0, cacheWrite: 0, cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 }, input: 0, output: 0, totalTokens: 0 },
})

/** Answers each probe from `results`, repeating the last one once they run out. */
const probes = (results: readonly boolean[]) => {
  let calls = 0
  const isOnline = Effect.sync(() => results[Math.min(calls++, results.length - 1)] ?? false)
  return { calls: () => calls, options: { isOnline, pollInterval: '5 seconds', stallCooldown: '90 seconds' } satisfies OfflineWaitOptions }
}

const wait = (errorMessage: string, options: OfflineWaitOptions, signal?: AbortSignal) =>
  waitForUpstream(assistant(errorMessage), signal, options).pipe(
    Effect.provide([StatusBarLive, FetchHttpClient.layer]),
    Effect.provideService(Ui, {
      confirm: () => Effect.succeed(false),
      hasUI: Effect.succeed(false),
      notify: () => Effect.void,
      setStatus: () => Effect.void,
    })
  )

describe('offline wait', () => {
  it.effect('leaves unrelated errors and reachable upstreams to Pi', () =>
    Effect.gen(function* () {
      const unrelated = probes([false])
      expect(yield* wait('server error: Unexpected response', unrelated.options)).toBe(false)
      expect(unrelated.calls()).toBe(0)

      const online = probes([true])
      expect(yield* wait(STALL, online.options)).toBe(false)
      expect(online.calls()).toBe(1)
      expect(statusBar.has(STATUS_KEY)).toBe(false)
    })
  )

  it.effect('holds a stalled turn until the upstream answers again, showing a status meanwhile', () =>
    Effect.gen(function* () {
      const probe = probes([false, false, true])
      const fiber = yield* Effect.forkChild(wait(STALL, probe.options))
      yield* TestClock.adjust('5 seconds')
      expect(fiber.pollUnsafe()).toBeUndefined()
      expect(statusBar.has(STATUS_KEY)).toBe(true)

      yield* TestClock.adjust('5 seconds')
      expect(yield* Fiber.join(fiber)).toBe(true)
      expect(probe.calls()).toBe(3)
      expect(statusBar.has(STATUS_KEY)).toBe(false)
    })
  )

  it.effect("waits out Meridian's cooldown after its stall retry limit", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(wait(STALL_LIMIT, probes([false, true]).options))
      yield* TestClock.adjust('89 seconds')
      expect(fiber.pollUnsafe()).toBeUndefined()

      yield* TestClock.adjust('1 second')
      expect(yield* Fiber.join(fiber)).toBe(true)
    })
  )

  it.effect('stops waiting when the turn is cancelled', () =>
    Effect.gen(function* () {
      const controller = makeAbortController()
      const fiber = yield* Effect.forkChild(wait(STALL, probes([false]).options, controller.signal))
      yield* TestClock.adjust('5 seconds')
      controller.abort()
      expect(yield* Fiber.join(fiber)).toBe(false)
      expect(statusBar.has(STATUS_KEY)).toBe(false)
    })
  )
})
