import { defineKnipConfig } from '@antoine-bouteiller/devkit'

export default defineKnipConfig({
  entry: ['src/index.ts!', 'tests/**/*.spec.ts', 'tests/**/fixtures/**/*.{ts,js}', 'oxlint/index.ts'],
  // The devkit package pins oxlint; the local rule test imports its RuleTester.
  ignoreDependencies: ['oxlint'],
  project: ['src/**/*.ts!', 'tests/**/*.ts', 'oxlint/**/*.ts'],
})
