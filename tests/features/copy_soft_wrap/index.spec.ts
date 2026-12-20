import { Editor, type EditorTheme, Markdown, type MarkdownTheme, stripTerminalSequences, type TUI, TuiAltScreen } from '@earendil-works/pi-tui'
import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { asExtensionApi, asExtensionContext, asNarrowed } from '@tests/utils/casts.js'
import { createFakePi } from '@tests/utils/fake_pi.js'
import { runtime } from '@tests/utils/runtime.js'
import { Effect, Exit, Scope } from 'effect'

import { makeFeatureCoordinator } from '@/config/feature_coordinator.js'
import { feature } from '@/features/copy_soft_wrap/index.js'
import { unwrapSelections } from '@/features/copy_soft_wrap/selection.js'
import { perInvocation } from '@/shared/effect/runtime.js'

const METHOD = 'getActiveSelectionText'
const later = () => 'later'
const read = () => 'a'
const plain = (text: string) => text
const theme: MarkdownTheme = {
  bold: plain,
  code: plain,
  codeBlock: plain,
  codeBlockBorder: plain,
  heading: plain,
  hr: plain,
  italic: plain,
  link: plain,
  linkUrl: plain,
  listBullet: plain,
  quote: plain,
  quoteBorder: plain,
  strikethrough: plain,
  underline: plain,
}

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
  const descriptor = feature()
  descriptor.implementation.register(asExtensionApi({ getSettings: () => ({}) }))
  const ctx = asExtensionContext({ mode })
  return Effect.promise(() =>
    runtime.runPromise(
      (descriptor.implementation.activate?.({ reason: 'startup', type: 'session_start' }, ctx) ?? Effect.void).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provide(perInvocation(ctx))
      )
    )
  )
}

/** Rows of Pi's editor showing `text`, framed like the status panel's editor at `width`. */
const framedEditor = (text: string, width: number): string[] => {
  const tui = asNarrowed<TUI, object>({ requestRender: () => undefined, terminal: { columns: width, rows: 200 } })
  const editor = new Editor(tui, asNarrowed<EditorTheme, object>({ borderColor: plain, selectList: {} }))
  editor.setText(text)
  const body = editor
    .render(width - 4)
    .slice(1, -1)
    .map(stripTerminalSequences)
  return [`╭${'─'.repeat(width - 2)}╮`, ...body.map((line) => `│ ${line} │`), `╰${'─'.repeat(width - 2)}╯`]
}

const prompt =
  'Investigate the “/mnt/media/library/movies/Rocky (1976) {tmdb-1366}” error\n\nand the https://example.com/a/very/long/path/that/does/not/fit/on/one/row one.'

const paragraph = 'A sentence that only wrapped because it reached the terminal edge.'
const frame = new Markdown(`${paragraph}\n\n- item`, 1, 0, theme).render(40)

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
      const screen = selectedScreen(frame, { col: 0, row: 0 }, { col: 39, row: frame.length - 1 })
      const raw = selectionText(screen)
      expect(raw).toBe(frame.map((row) => row.trimEnd()).join('\n'))

      const scope = yield* Scope.make()
      yield* activate('tui', scope)
      expect(selectionText(screen)).toBe(`${paragraph}\n\n- item`)
      expect(selectionText(selectedScreen(frame, { col: 3, row: 0 }, { col: 39, row: 1 }))).toBe(paragraph.slice(2))

      yield* Scope.close(scope, Exit.void)
      expect(Reflect.get(TuiAltScreen.prototype, METHOD)).toBe(original)
      expect(selectionText(screen)).toBe(raw)
    })
  )

  it.effect('copies editor rows without their frame and rejoins the rows the editor wrapped', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      yield* activate('tui', scope)
      for (const width of [24, 31, 40, 57]) {
        const rows = framedEditor(prompt, width)
        expect(
          rows.slice(1, -1).every((row) => row.startsWith('│ ') && row.endsWith(' │')),
          `width ${width}`
        ).toBe(true)
        expect(selectionText(selectedScreen(rows, { col: 0, row: 1 }, { col: width - 1, row: rows.length - 2 })), `width ${width}`).toBe(prompt)
      }
      const rows = framedEditor(prompt, 40)
      expect(selectionText(selectedScreen(rows, { col: 6, row: 1 }, { col: 8, row: 2 }))).toBe('stigate the “/mnt/m')
      yield* Scope.close(scope, Exit.void)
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

  it.scoped('fails activation when a private selection method is missing', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(unwrapSelections(asNarrowed<TuiAltScreen, object>({ [METHOD]: later }), () => 1))
      expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain('SelectionHookError')
    })
  )

  it.scoped('does not restore over a later patch', () =>
    Effect.gen(function* () {
      const prototype = { [METHOD]: read, getSelectionBounds: () => undefined, getSelectionSourceLine: () => '' }
      const scope = yield* Scope.make()
      yield* unwrapSelections(asNarrowed<TuiAltScreen, object>(prototype), () => 1).pipe(Effect.provideService(Scope.Scope, scope))
      expect(prototype[METHOD]).not.toBe(read)
      prototype[METHOD] = later
      yield* Scope.close(scope, Exit.void)
      expect(prototype[METHOD]).toBe(later)
    })
  )
})
