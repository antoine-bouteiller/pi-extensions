import { describe, expect, it } from '@tests/utils/bun_effect.js'

import { unwrapVisualLines } from '@/features/copy_soft_wrap/unwrap.js'

const unwrap = (rows: readonly string[], firstRowHasGutter = false) => unwrapVisualLines(rows.join('\n'), firstRowHasGutter)

describe('unwrapVisualLines', () => {
  it('joins wrapped prose with a space and keeps paragraph breaks', () => {
    expect(
      unwrap(
        [
          ' The ownership point is the real dividing line. In a legal-research',
          ' system I built, a useful answer was not enough.',
          '',
          ' Next paragraph.',
        ],
        true
      )
    ).toBe('The ownership point is the real dividing line. In a legal-research system I built, a useful answer was not enough.\n\nNext paragraph.')
  })

  it('keeps the space after a sentence that ends at the wrap point', () => {
    expect(unwrap(['The first sentence ends here.', ' The second follows.'])).toBe('The first sentence ends here. The second follows.')
  })

  it('drops the gutter of the first row only when the selection starts at column 0', () => {
    expect(unwrap([' - first', ' - second'], true)).toBe('- first\n- second')
    expect(unwrap(['first', ' - second'])).toBe('first\n- second')
  })

  it('joins wrapped list items, including nested ones, without merging separate items', () => {
    expect(unwrap(['- a list item that', '   wraps once', ' - next item', '     - nested item that', '       wraps too'])).toBe(
      '- a list item that wraps once\n- next item\n    - nested item that wraps too'
    )
    expect(unwrap(['1. ordered item that', '    wraps', ' 2. second'])).toBe('1. ordered item that wraps\n2. second')
  })

  it('keeps rows of Pi block quotes, tables, rules, and headings', () => {
    expect(unwrap(['│ quoted text that', ' │ wraps'])).toBe('│ quoted text that\n│ wraps')
    expect(unwrap(['┌─────┬─────┐', ' │ a   │ b   │', ' ├─────┼─────┤', ' │ 1   │ 2   │', ' └─────┴─────┘'])).toBe(
      '┌─────┬─────┐\n│ a   │ b   │\n├─────┼─────┤\n│ 1   │ 2   │\n└─────┴─────┘'
    )
    expect(unwrap(['above', ' ──────────', ' below'])).toBe('above\n──────────\nbelow')
    expect(unwrap(['# Title', ' body'])).toBe('# Title\nbody')
  })

  it('keeps every row of a fenced code block, even when it reads like prose', () => {
    expect(unwrap(['```bash', '   bun install', '   bun run lint', ' ```', ' after the block', ' wraps'])).toBe(
      '```bash\n  bun install\n  bun run lint\n```\nafter the block wraps'
    )
  })

  it('keeps code-like rows and indentation changes outside fences', () => {
    expect(unwrap(['const first = 1;', ' const second = 2;'])).toBe('const first = 1;\nconst second = 2;')
    expect(unwrap(['Run this:', '     indented code'])).toBe('Run this:\n    indented code')
  })

  it('joins a URL or path broken mid-token without a space', () => {
    expect(unwrap(['https://example.com/very/long/', ' path?query=1'])).toBe('https://example.com/very/long/path?query=1')
    expect(unwrap(['- src/features/copy_soft_wrap/', '   unwrap.ts'])).toBe('- src/features/copy_soft_wrap/unwrap.ts')
  })

  it('keeps the space after a URL that wrapped at a word boundary', () => {
    expect(unwrap(['see https://example.com/docs', ' and more details'])).toBe('see https://example.com/docs and more details')
  })
})
