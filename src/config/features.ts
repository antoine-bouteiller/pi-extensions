import { type ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { registerFeatures as registerWithCoordinator } from '#config/feature_coordinator'
import { type ProcessRuntime } from '#config/runtime'
import { feature as askUser } from '#features/ask_user/index'
import { feature as backgroundPoll } from '#features/background_poll/index'
import { feature as bashOutputCap } from '#features/bash_output_cap/index'
import { feature as claudeCode } from '#features/claude_code/index'
import { feature as copySoftWrap } from '#features/copy_soft_wrap/index'
import { feature as hashline } from '#features/hashline/index'
import { feature as meridianSessionAffinity } from '#features/meridian_session_affinity/index'
import { feature as peers } from '#features/peers/index'
import { feature as promptRewind } from '#features/prompt_rewind/index'
import { feature as providerRetry } from '#features/provider_retry/index'
import { feature as rules } from '#features/rules/index'
import { feature as statusPanel } from '#features/status_panel/index'
import { feature as subagents } from '#features/subagents/index'
import { feature as teleport } from '#features/teleport/index'
import { feature as webfetch } from '#features/webfetch/index'
import { type FeatureDescriptor } from '#shared/effect/feature'

/** @internal */
export const features = [
  askUser(),
  backgroundPoll(),
  bashOutputCap(),
  claudeCode(),
  copySoftWrap(),
  hashline(),
  meridianSessionAffinity(),
  peers(),
  promptRewind(),
  providerRetry(),
  rules(),
  statusPanel(),
  subagents(),
  teleport(),
  webfetch(),
] satisfies readonly FeatureDescriptor[]

export const registerFeatures = (pi: ExtensionAPI, runtime: ProcessRuntime): void => registerWithCoordinator(pi, runtime, features)
