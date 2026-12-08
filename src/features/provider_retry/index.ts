import { Effect } from 'effect'

import { type FeatureOptions, type FeaturePlugin } from '#shared/effect/feature'
import { makeEventHandler } from '#shared/effect/runtime'

import { type OfflineWaitOptions, probeUpstream, waitForUpstream } from './offline.js'
import { classifyProviderError, markRetryable } from './retry.js'

export type ProviderRetryDependencies = Partial<OfflineWaitOptions>

export const feature = ((options: FeatureOptions<ProviderRetryDependencies> = {}) => {
  const offline: OfflineWaitOptions = {
    isOnline: options.dependencies?.isOnline ?? probeUpstream,
    pollInterval: options.dependencies?.pollInterval ?? '5 seconds',
    stallCooldown: options.dependencies?.stallCooldown ?? '90 seconds',
  }
  return {
    id: 'provider-retry',
    implementation: {
      register: (pi, runtime) => {
        let responseStatus: number | undefined
        pi.on(
          'before_provider_request',
          makeEventHandler(runtime)(() =>
            Effect.sync(() => {
              responseStatus = undefined
            })
          )
        )
        pi.on(
          'after_provider_response',
          makeEventHandler(runtime)((event) =>
            Effect.sync(() => {
              responseStatus = event.status
            })
          )
        )
        pi.on(
          'message_end',
          makeEventHandler(runtime)((event, ctx) =>
            Effect.gen(function* () {
              const result = classifyProviderError(event, responseStatus)
              const { message } = event
              if (message.role !== 'assistant') {
                return result
              }
              responseStatus = undefined
              if (message.stopReason === 'error' && (yield* waitForUpstream(message, ctx.signal, offline))) {
                return { message: markRetryable(message) }
              }
              return result
            })
          )
        )
      },
    },
    status: { name: 'retry' },
  }
}) satisfies FeaturePlugin<ProviderRetryDependencies>
