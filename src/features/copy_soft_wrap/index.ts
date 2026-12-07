/** Copy_soft_wrap rejoins soft-wrapped rows in text copied from a fullscreen mouse selection. */
import { TuiAltScreen } from '@earendil-works/pi-tui'
import { Effect } from 'effect'

import { type FeaturePlugin } from '#shared/effect/feature'

import { unwrapSelections } from './selection.js'

export const feature = (() => ({
  id: 'copy-soft-wrap',
  implementation: {
    activate: (_event, ctx) => (ctx.mode === 'tui' ? unwrapSelections(TuiAltScreen.prototype) : Effect.void),
    register: () => undefined,
  },
  status: { name: 'copy-soft-wrap' },
})) satisfies FeaturePlugin
