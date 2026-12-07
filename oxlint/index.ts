import { eslintCompatPlugin } from '@oxlint/plugins'

import { noEffectPiBoundaryRule } from './rules/no_effect_pi_boundary.ts'

const piExtensionsPlugin = eslintCompatPlugin({
  meta: { name: 'pi-extensions' },
  rules: {
    'no-effect-pi-boundary': noEffectPiBoundaryRule,
  },
})

/** @public Loaded by `jsPlugins` in oxlint.config.ts. */
export default piExtensionsPlugin
