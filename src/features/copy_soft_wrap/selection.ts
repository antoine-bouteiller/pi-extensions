/*
 * Adapted from pi-copy-soft-wrap by Hasan Burak Taşyürek (MIT), see THIRD_PARTY_NOTICES.md.
 * https://github.com/hburaktasyurek/pi-copy-soft-wrap
 */
import { type TuiAltScreen } from '@earendil-works/pi-tui'
import { Effect, Schema, type Scope } from 'effect'

import { unwrapVisualLines } from './unwrap.js'

// Private in pi-tui's TuiAltScreen; both clipboard copy paths and hasActiveSelection() read it.
const SELECTION_TEXT_METHOD = 'getActiveSelectionText'

export class SelectionHookError extends Schema.TaggedError<SelectionHookError, { readonly brand: unique symbol }>()('SelectionHookError', {
  reason: Schema.String,
}) {}

interface SelectionPoint {
  readonly row: number
  readonly col: number
}

const selectionPoint = (value: unknown): SelectionPoint | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const row: unknown = Reflect.get(value, 'row')
  const col: unknown = Reflect.get(value, 'col')
  return typeof row === 'number' && typeof col === 'number' ? { col, row } : undefined
}

const selectionStartsAtColumnZero = (screen: TuiAltScreen): boolean => {
  const anchor = selectionPoint(Reflect.get(screen, 'selectionAnchor'))
  const focus = selectionPoint(Reflect.get(screen, 'selectionFocus'))
  if (anchor === undefined || focus === undefined) {
    return false
  }
  const start = anchor.row < focus.row || (anchor.row === focus.row && anchor.col < focus.col) ? anchor : focus
  return start.col === 0
}

/** Patch the fullscreen selection reader on `prototype` for the enclosing scope. */
export const unwrapSelections = (prototype: TuiAltScreen): Effect.Effect<void, SelectionHookError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      const original: unknown = Reflect.get(prototype, SELECTION_TEXT_METHOD)
      if (typeof original !== 'function') {
        return Effect.fail(SelectionHookError.make({ reason: 'unsupported Pi version' }))
      }
      const patched = function patched(this: TuiAltScreen): string | undefined {
        const text: unknown = Reflect.apply(original, this, [])
        if (typeof text !== 'string') {
          return undefined
        }
        const unwrapped = unwrapVisualLines(text, selectionStartsAtColumnZero(this))
        return unwrapped === '' ? undefined : unwrapped
      }
      Reflect.set(prototype, SELECTION_TEXT_METHOD, patched)
      return Effect.succeed({ original, patched })
    }),
    ({ original, patched }) =>
      Effect.sync(() => {
        if (Reflect.get(prototype, SELECTION_TEXT_METHOD) === patched) {
          Reflect.set(prototype, SELECTION_TEXT_METHOD, original)
        }
      })
  ).pipe(Effect.asVoid)
