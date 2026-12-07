import { Markdown, type MarkdownTheme, stripTerminalSequences } from '@earendil-works/pi-tui'
import { describe, expect, it } from '@tests/utils/bun_effect.js'

import { unwrapSelection } from '@/features/copy_soft_wrap/unwrap.js'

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

const render = (markdown: string, width: number, gutter: number) => new Markdown(markdown, gutter, 0, theme).render(width).map(stripTerminalSequences)

/** Select every row of `markdown` rendered by Pi at `width`, and copy it. */
const copy = (markdown: string, width: number, gutter = 1) => {
  const lines = render(markdown, width, gutter)
  return unwrapSelection({ gutter, lines, slices: lines.map((line) => line.trimEnd()), startColumn: 0 })
}

const rows = (markdown: string, width: number) =>
  render(markdown, width, 1)
    .map((line) => line.slice(1).trimEnd())
    .join('\n')

const prose = 'If the build fails for any reason, return to the previous step and type the command again; then case closed while you wait.'

describe('unwrapSelection', () => {
  it('rejoins prose at any width, whatever word starts a row', () => {
    for (const width of [20, 27, 34, 41, 60]) {
      expect(copy(prose, width), `width ${width}`).toBe(prose)
    }
    expect(copy(prose, 25, 0)).toBe(prose)
  })

  it('keeps a line break the next word would have fitted after', () => {
    expect(copy('Short line.\nNext line.', 30)).toBe('Short line.\nNext line.')
    expect(copy('First paragraph wraps over rows here.\n\nSecond.', 20)).toBe('First paragraph wraps over rows here.\n\nSecond.')
  })

  it('rejoins wrapped list items, including nested ones, without merging separate items', () => {
    expect(copy('- a list item that wraps over several rows at this width\n- next item\n  - nested item that wraps over rows too', 30)).toBe(
      '- a list item that wraps over several rows at this width\n- next item\n    - nested item that wraps over rows too'
    )
  })

  it('rejoins a URL broken mid-token without a space', () => {
    const url = 'https://example.com/some/very/long/path/that/does/not/fit/in/a/row'
    expect(copy(`see ${url} for details`, 30)).toBe(`see ${url} for details`)
  })

  it('keeps the rows of tables and block quotes', () => {
    const table = '| a | b |\n|---|---|\n| one two three four five | six |'
    expect(copy(table, 30)).toBe(rows(table, 30))
    const quote = '> quoted text that wraps over several rows'
    expect(copy(quote, 30)).toBe(rows(quote, 30))
  })

  it('keeps every row of a fenced code block, even one that reaches the edge', () => {
    expect(copy('```\nabcdefgh ijklmno\npqr stu\n```', 20)).toBe('```\n  abcdefgh ijklmno\n  pqr stu\n```')
  })
})
