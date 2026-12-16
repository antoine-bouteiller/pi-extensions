/** Teleport moves this Pi session to a checkout of the same repository on a Rex host. */
import { type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Effect } from 'effect'

import { type AppRuntime } from '#shared/effect/app_services'
import { type FeatureOptions, type FeaturePlugin } from '#shared/effect/feature'
import { notifyUser } from '#shared/effect/pi_services'
import { makeCommandHandler } from '#shared/effect/runtime'

import { makeExec } from './exec.js'
import { teleport } from './teleport.js'

export const feature = ((_options: FeatureOptions<undefined> = {}) => ({
  id: 'teleport',
  implementation: {
    register: (pi: ExtensionAPI, runtime: AppRuntime): void => {
      const exec = makeExec(pi)
      pi.registerCommand('teleport', {
        description: 'Move this session to a Rex host: check out the pushed branch there, resume the session, and exit here',
        handler: makeCommandHandler(runtime)((_args, ctx) =>
          teleport(exec, ctx).pipe(Effect.catchTag('TeleportError', (error) => notifyUser(error.message, error.cancelled ? 'info' : 'error')))
        ),
      })
    },
  },
  status: { name: 'teleport' },
})) satisfies FeaturePlugin<undefined>
