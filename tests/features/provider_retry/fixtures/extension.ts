import { type ExtensionAPI } from '@earendil-works/pi-coding-agent'

import { getOrCreateProcessRuntime } from '../../../../src/config/runtime.js'
import { feature, type ProviderRetryDependencies } from '../../../../src/features/provider_retry/index.js'

export const providerRetryExtension =
  (dependencies?: ProviderRetryDependencies) =>
  (pi: ExtensionAPI): void => {
    feature({ dependencies }).implementation.register(pi, getOrCreateProcessRuntime())
  }

export default providerRetryExtension()
