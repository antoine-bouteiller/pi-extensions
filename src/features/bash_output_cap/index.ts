import { type ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { type AppRuntime } from '#shared/effect/app_services'
import { type FeaturePlugin } from '#shared/effect/feature'
import { makeEventHandler } from '#shared/effect/runtime'

import { capBashOutput } from './cap.js'

export const feature = (() => ({
  id: 'bash-output-cap',
  implementation: {
    register: (pi: ExtensionAPI, runtime: AppRuntime): void => {
      pi.on('tool_result', makeEventHandler(runtime)(capBashOutput))
    },
  },
  status: { name: 'bash-output-cap' },
})) satisfies FeaturePlugin
