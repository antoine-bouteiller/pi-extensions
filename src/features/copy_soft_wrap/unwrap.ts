/*
 * Adapted from pi-copy-soft-wrap by Hasan Burak Taşyürek (MIT), see THIRD_PARTY_NOTICES.md.
 * https://github.com/hburaktasyurek/pi-copy-soft-wrap
 */
import { sliceByColumn, visibleWidth } from '@earendil-works/pi-tui'

const FENCE = /^\s*(?:```|~~~)/
// Pi renders block quotes and table rows behind "│", table edges with box corners, and rules as "─".
const STRUCTURAL_LINE = /^\s*(?:#{1,6}\s|>\s|```|~~~|\||[│┌├└]|─{3,})/
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s(?:\[[ xX]\]\s)?/
const FIRST_WORD = /^\s*(?<word>\S*)/
// The status panel draws the editor between "│ " and " │".
const FRAMED_ROW = /^(?<left> *│ )(?<body>.*) │ *$/u

export interface RenderedSelection {
  /** Each selected row as Pi copies it. */
  readonly slices: readonly string[]
  /** Each selected row in full, without terminal sequences. */
  readonly lines: readonly string[]
  /** Column of the first selected cell; later rows are selected from column 0. */
  readonly startColumn: number
  /** Pi's `outputPad`: the blank columns on each side of a message row. */
  readonly gutter: number
}

const indentWidth = (row: string): number => row.length - row.trimStart().length

/** Pi indents a wrapped list item's continuation rows past the marker. */
const continuationIndent = (row: string): number => LIST_MARKER.exec(row)?.[0].length ?? indentWidth(row)

const contentEnd = (row: string): number => visibleWidth(row.trimEnd())

// Pi moves a word to the next row only when it does not fit after the previous one.
const nextWordFits = (left: string, right: string, edge: number): boolean =>
  contentEnd(left) + 1 + visibleWidth(FIRST_WORD.exec(right)?.groups?.word ?? '') <= edge

const isHardBreak = (left: string, right: string, edge: number): boolean =>
  left.trim() === '' ||
  right.trim() === '' ||
  STRUCTURAL_LINE.test(left) ||
  STRUCTURAL_LINE.test(right) ||
  LIST_MARKER.test(right) ||
  indentWidth(right) !== continuationIndent(left) ||
  nextWordFits(left, right, edge)

// Pi breaks a token mid-word only when it is wider than the row, so such a row holds that one token up to the edge.
const joiner = (left: string, edge: number): string => (/\s/.test(left.replace(LIST_MARKER, '').trim()) || contentEnd(left) < edge ? ' ' : '')

const dropGutter = (slice: string, columns: number): string => slice.slice(Math.min(columns, slice.length - slice.trimStart().length))

/**
 * Join selected rows that Pi wrapped at the right edge of a message, and keep every other break:
 * blank lines, Markdown structure, fenced code, indentation changes, and rows the next word would
 * have fitted on. The leading gutter is dropped from every row.
 */
export const unwrapSelection = ({ gutter, lines, slices, startColumn }: RenderedSelection): string => {
  // Pi pads message rows with spaces to the full width, so the widest selected row gives it.
  const edge = Math.max(...lines.map((line) => visibleWidth(line))) - gutter
  let result = dropGutter(slices[0] ?? '', Math.max(0, gutter - startColumn))
  let inFence = FENCE.test(lines[0] ?? '')
  for (let index = 1; index < slices.length; index += 1) {
    const left = lines[index - 1] ?? ''
    const right = lines[index] ?? ''
    const slice = dropGutter(slices[index] ?? '', gutter)
    result += inFence || isHardBreak(left, right, edge) ? `\n${slice}` : `${joiner(left, edge)}${slice.trimStart()}`
    if (FENCE.test(right)) {
      inFence = !inFence
    }
  }
  return result
}

interface FramedRow {
  /** Column of the first cell inside the frame. */
  readonly start: number
  /** Every cell inside the frame, padding included. */
  readonly body: string
}

const framedRow = (line: string): FramedRow | undefined => {
  const groups = FRAMED_ROW.exec(line)?.groups
  return groups?.left === undefined || groups.body === undefined ? undefined : { body: groups.body, start: visibleWidth(groups.left) }
}

// Pi's editor wraps one column before the inner edge, keeping that column for the cursor.
const editorEdge = (row: FramedRow): number => visibleWidth(row.body) - 1

// The editor also moves a word down when the space after it does not fit.
const isFramedHardBreak = (left: FramedRow, right: FramedRow): boolean =>
  left.body.trim() === '' || right.body.trim() === '' || nextWordFits(left.body, right.body, editorEdge(left) - 1)

/**
 * Copy the selected rows without the "│ … │" frame drawn around them, and join consecutive framed
 * rows that the editor wrapped. Returns undefined when no selected row is framed.
 */
export const unwrapFramedSelection = ({ lines, slices, startColumn }: Omit<RenderedSelection, 'gutter'>): string | undefined => {
  const rows = lines.map(framedRow)
  if (rows.every((row) => row === undefined)) {
    return undefined
  }
  let result = ''
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index] ?? ''
    const row = rows[index]
    const previous = rows[index - 1]
    const from = index === 0 ? startColumn : 0
    const text =
      row === undefined
        ? slice
        : sliceByColumn(slice, Math.max(0, row.start - from), row.start + visibleWidth(row.body) - Math.max(from, row.start)).trimEnd()
    if (index === 0) {
      result = text
    } else if (row === undefined || previous === undefined || isFramedHardBreak(previous, row)) {
      result += `\n${text}`
    } else {
      result += `${joiner(previous.body, editorEdge(previous))}${text.trimStart()}`
    }
  }
  return result
}
