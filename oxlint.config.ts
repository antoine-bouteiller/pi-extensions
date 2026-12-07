import { base, effect, options } from '@antoine-bouteiller/devkit'
import { recommended } from '@effect/tsgo/oxlint-presets'
import { defineConfig } from 'oxlint'

export default defineConfig({
  extends: [recommended, base, effect],
  jsPlugins: [{ name: 'pi-extensions', specifier: './oxlint/index.ts' }],
  options,
  overrides: [
    {
      files: ['src/**'],
      rules: {
        // Pi aliases only these typebox entry points into extensions; other subpaths fail to resolve at load.
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['typebox/*', '!typebox/compile', '!typebox/value'],
                message: 'Pi only supplies typebox, typebox/compile, and typebox/value to extensions.',
              },
            ],
          },
        ],
        'pi-extensions/no-effect-pi-boundary': 'error',
      },
    },
    {
      /*
       * Each feature's `index.ts` owns that feature's Pi registration: it registers tools, commands,
       * and hooks and bridges them onto Effect. Pi awaits those callbacks, so this rule is relaxed
       * for the registration files only.
       */
      files: ['src/features/*/index.ts'],
      rules: {
        'effecttsgo/async-function': 'off',
      },
    },
    {
      // This module is the one sanctioned ambient read; everything else goes through the Env service.
      files: ['src/shared/effect/env.ts'],
      rules: {
        'effecttsgo/process-env': 'off',
      },
    },
    {
      /*
       * The single audited location for test-double casts: it narrows hand-built fakes onto the real
       * extension interfaces they stand in for, and its type parameters are explicit-only because
       * the caller names the target shape and there is nothing to infer.
       */
      files: ['tests/utils/casts.ts'],
      rules: {
        'typescript/no-unnecessary-type-parameters': 'off',
        'typescript/no-unsafe-type-assertion': 'off',
      },
    },
    {
      files: ['tests/**'],
      rules: {
        // Specs drive features that read the environment; `withProcessEnv` restores it afterwards.
        'effecttsgo/process-env': 'off',
        // Tests are application entry points: each spec provides its own layer, so scope lifetimes don't apply.
        'effecttsgo/strict-effect-provide': 'off',
        // Assertions read `expect(yield* effect)`.
        'effecttsgo/yield-in-call-argument': 'off',
        // Specs must write `null` literals to exercise the nullish predicates and the Pi payloads that use them.
        'unicorn/no-null': 'off',
      },
    },
  ],
  plugins: ['typescript', 'unicorn', 'import', 'node', 'effecttsgo'],
  rules: {
    'filename-case': ['error', { cases: { snakeCase: true } }],
    'no-array-method-this-argument': 'off',
    'sort-keys': ['error', 'asc', { allowLineSeparatedGroups: true, natural: true }],
  },
})
