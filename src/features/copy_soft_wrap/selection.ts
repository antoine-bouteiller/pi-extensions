/*
 * Adapted from pi-copy-soft-wrap by Hasan Burak Taşyürek (MIT), see THIRD_PARTY_NOTICES.md.
 * https://github.com/hburaktasyurek/pi-copy-soft-wrap
 */
import { stripTerminalSequences, type TuiAltScreen } from '@earendil-works/pi-tui'
import { Effect, Schema, type Scope } from 'effect'

import { unwrapFramedSelection, unwrapSelection } from './unwrap.js'

// Private TuiAltScreen methods. Both clipboard copy paths and hasActiveSelection() read the selection text.
const SELECTION_TEXT = 'getActiveSelectionText'
const SELECTION_BOUNDS = 'getSelectionBounds'
const SELECTION_SOURCE_LINE = 'getSelectionSourceLine'

export class SelectionHookError extends Schema.TaggedError<SelectionHookError, { readonly brand: unique symbol }>()('SelectionHookError', {
  reason: Schema.String,
}) {}

interface SelectionStart {
  readonly row: number
  readonly col: number
  readonly scrollView: unknown
}

const selectionStart = (bounds: unknown): SelectionStart | undefined => {
  const start: unknown = typeof bounds === 'object' && bounds !== null ? Reflect.get(bounds, 'start') : undefined
  if (typeof start !== 'object' || start === null) {
    return undefined
  }
  const row: unknown = Reflect.get(start, 'row')
  const col: unknown = Reflect.get(start, 'col')
  return typeof row === 'number' && typeof col === 'number' ? { col, row, scrollView: Reflect.get(start, 'scrollView') } : undefined
}

/** Patch the fullscreen selection reader on `prototype` for the enclosing scope. `gutter` reads Pi's current `outputPad`. */
export const unwrapSelections = (prototype: TuiAltScreen, gutter: () => number): Effect.Effect<void, SelectionHookError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      const original: unknown = Reflect.get(prototype, SELECTION_TEXT)
      const bounds: unknown = Reflect.get(prototype, SELECTION_BOUNDS)
      const sourceLine: unknown = Reflect.get(prototype, SELECTION_SOURCE_LINE)
      if (typeof original !== 'function' || typeof bounds !== 'function' || typeof sourceLine !== 'function') {
        return Effect.fail(SelectionHookError.make({ reason: 'unsupported Pi version' }))
      }
      const patched = function patched(this: TuiAltScreen): string | undefined {
        const text: unknown = Reflect.apply(original, this, [])
        if (typeof text !== 'string') {
          return undefined
        }
        const start = selectionStart(Reflect.apply(bounds, this, []))
        if (start === undefined) {
          return text
        }
        const slices = text.split('\n')
        const lines = slices.map((_slice, index) => {
          const line: unknown = Reflect.apply(sourceLine, this, [{ ...start, row: start.row + index }])
          return typeof line === 'string' ? stripTerminalSequences(line) : ''
        })
        // Transcript table rows also sit between "│", so only rows outside the transcript are unframed.
        const framed = start.scrollView === undefined ? unwrapFramedSelection({ lines, slices, startColumn: start.col }) : undefined
        return framed ?? unwrapSelection({ gutter: gutter(), lines, slices, startColumn: start.col })
      }
      Reflect.set(prototype, SELECTION_TEXT, patched)
      return Effect.succeed({ original, patched })
    }),
    ({ original, patched }) =>
      Effect.sync(() => {
        if (Reflect.get(prototype, SELECTION_TEXT) === patched) {
          Reflect.set(prototype, SELECTION_TEXT, original)
        }
      })
  ).pipe(Effect.asVoid)
