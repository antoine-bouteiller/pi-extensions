/** Copy_soft_wrap rejoins soft-wrapped rows in text copied from a fullscreen mouse selection. */
import { TuiAltScreen } from '@earendil-works/pi-tui'
import { Effect } from 'effect'

import { type FeaturePlugin } from '#shared/effect/feature'

import { unwrapSelections } from './selection.js'

export const feature = (() => {
  let gutter: (() => number) | undefined
  return {
    id: 'copy-soft-wrap',
    implementation: {
      activate: (_event, ctx) => (ctx.mode === 'tui' && gutter !== undefined ? unwrapSelections(TuiAltScreen.prototype, gutter) : Effect.void),
      register: (pi) => {
        gutter = () => (Reflect.get(pi.getSettings(), 'outputPad') === 0 ? 0 : 1)
      },
    },
    status: { name: 'copy-soft-wrap' },
  }
}) satisfies FeaturePlugin
