import { TuiAltScreen } from '@earendil-works/pi-tui'
import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { asExtensionContext, asNarrowed } from '@tests/utils/casts.js'
import { createFakePi } from '@tests/utils/fake_pi.js'
import { runtime } from '@tests/utils/runtime.js'
import { Effect, Exit, Scope } from 'effect'

import { makeFeatureCoordinator } from '@/config/feature_coordinator.js'
import { feature } from '@/features/copy_soft_wrap/index.js'
import { unwrapSelections } from '@/features/copy_soft_wrap/selection.js'
import { perInvocation } from '@/shared/effect/runtime.js'

const METHOD = 'getActiveSelectionText'
const later = () => 'later'

/** A fullscreen TUI whose last frame shows `rows`, with a selection from `start` to `end` (inclusive). */
const selectedScreen = (rows: readonly string[], start: { row: number; col: number }, end: { row: number; col: number }): TuiAltScreen => {
  const screen: TuiAltScreen = Object.create(TuiAltScreen.prototype)
  Reflect.set(screen, 'previousScreen', rows)
  Reflect.set(screen, 'selectionAnchor', start)
  Reflect.set(screen, 'selectionFocus', end)
  return screen
}

const selectionText = (screen: TuiAltScreen): unknown => Reflect.apply(Reflect.get(TuiAltScreen.prototype, METHOD), screen, [])

const activate = (mode: string, scope: Scope.Closeable) => {
  const ctx = asExtensionContext({ mode })
  return Effect.promise(() =>
    runtime.runPromise(
      (feature().implementation.activate?.({ reason: 'startup', type: 'session_start' }, ctx) ?? Effect.void).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provide(perInvocation(ctx))
      )
    )
  )
}

const wrappedFrame = [' A sentence that only wrapped because it reached the', ' terminal edge.', '', ' - item']
const wholeFrame = { end: { col: 6, row: 3 }, start: { col: 0, row: 0 } }

describe('copy soft wrap', () => {
  it('registers nothing beyond the coordinator lifecycle', () => {
    const fixture = createFakePi()
    makeFeatureCoordinator({ features: [feature()], pi: fixture.pi, runtime }).install()
    expect([...fixture.state.handlers.keys()]).toEqual(['session_start', 'session_shutdown'])
    expect(fixture.state.tools.size).toBe(0)
    expect(fixture.state.commands.size).toBe(0)
  })

  it.effect('unwraps the pinned pi-tui fullscreen selection for the session and restores it on close', () =>
    Effect.gen(function* () {
      const original: unknown = Reflect.get(TuiAltScreen.prototype, METHOD)
      const screen = selectedScreen(wrappedFrame, wholeFrame.start, wholeFrame.end)
      const raw = selectionText(screen)
      expect(raw).toBe(wrappedFrame.join('\n'))

      const scope = yield* Scope.make()
      yield* activate('tui', scope)
      expect(selectionText(screen)).toBe('A sentence that only wrapped because it reached the terminal edge.\n\n- item')
      expect(selectionText(selectedScreen(wrappedFrame, { col: 3, row: 0 }, { col: 14, row: 1 }))).toBe(
        'sentence that only wrapped because it reached the terminal edge.'
      )
      expect(selectionText(selectedScreen(wrappedFrame, { col: 1, row: 2 }, { col: 1, row: 2 }))).toBeUndefined()

      yield* Scope.close(scope, Exit.void)
      expect(Reflect.get(TuiAltScreen.prototype, METHOD)).toBe(original)
      expect(selectionText(screen)).toBe(raw)
    })
  )

  it.effect('leaves selections untouched outside the TUI', () =>
    Effect.gen(function* () {
      const original: unknown = Reflect.get(TuiAltScreen.prototype, METHOD)
      const scope = yield* Scope.make()
      yield* activate('rpc', scope)
      expect(Reflect.get(TuiAltScreen.prototype, METHOD)).toBe(original)
      yield* Scope.close(scope, Exit.void)
    })
  )

  it.scoped('fails activation when the selection reader is missing', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(unwrapSelections(asNarrowed<TuiAltScreen, object>({})))
      expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain('SelectionHookError')
    })
  )

  it.scoped('does not restore over a later patch', () =>
    Effect.gen(function* () {
      const prototype = { [METHOD]: () => 'a\nb' }
      const scope = yield* Scope.make()
      yield* unwrapSelections(asNarrowed<TuiAltScreen, object>(prototype)).pipe(Effect.provideService(Scope.Scope, scope))
      expect(prototype[METHOD]()).toBe('a b')
      prototype[METHOD] = later
      yield* Scope.close(scope, Exit.void)
      expect(prototype[METHOD]).toBe(later)
    })
  )
})
