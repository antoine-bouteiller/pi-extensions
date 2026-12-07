/*
 * Adapted from pi-copy-soft-wrap by Hasan Burak Taşyürek (MIT), see THIRD_PARTY_NOTICES.md.
 * https://github.com/hburaktasyurek/pi-copy-soft-wrap
 */

const FENCE = /^\s*(?:```|~~~)/
// Pi renders block quotes and table rows behind "│", table edges with box corners, and rules as "─".
const STRUCTURAL_LINE = /^\s*(?:#{1,6}\s|>\s|```|~~~|\||[│┌├└]|─{3,})/
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s(?:\[[ xX]\]\s)?/
const CODE_LINE = /^\s*(?:import|export|const|let|var|function|class|interface|type|if|else|for|while|switch|case|return|throw|try|catch)\b|[{};]\s*$/
const URL_OR_PATH = /\/|^www\./

const indentWidth = (row: string): number => row.length - row.trimStart().length

/** Pi indents a wrapped list item's continuation rows past the marker. */
const continuationIndent = (row: string): number => LIST_MARKER.exec(row)?.[0].length ?? indentWidth(row)

const isHardBreak = (left: string, right: string): boolean =>
  left.trim() === '' ||
  right.trim() === '' ||
  STRUCTURAL_LINE.test(left) ||
  STRUCTURAL_LINE.test(right) ||
  LIST_MARKER.test(right) ||
  CODE_LINE.test(left) ||
  CODE_LINE.test(right) ||
  indentWidth(right) !== continuationIndent(left)

// Pi breaks a token mid-word only when it is wider than the row, so such a row holds that one token alone.
const joiner = (left: string): string => {
  const content = left.replace(LIST_MARKER, '').trim()
  return /\s/.test(content) || !URL_OR_PATH.test(content) ? ' ' : ''
}

/**
 * Join selected rows that look like soft wraps and keep breaks around blank lines, Markdown
 * structure, fenced or code-like lines, and indentation changes. Every row after the first starts
 * at column 0, so one leading gutter space is dropped from it; the first row only when the
 * selection starts at column 0.
 */
export const unwrapVisualLines = (text: string, firstRowHasGutter: boolean): string => {
  const rows = text.split('\n').map((row, index) => (index > 0 || firstRowHasGutter ? row.replace(/^ /, '') : row))
  let result = ''
  let inFence = false
  let left: string | undefined
  for (const right of rows) {
    if (left === undefined) {
      result = right
    } else if (inFence || isHardBreak(left, right)) {
      result += `\n${right}`
    } else {
      result += `${joiner(left)}${right.trimStart()}`
    }
    if (FENCE.test(right)) {
      inFence = !inFence
    }
    left = right
  }
  return result
}
