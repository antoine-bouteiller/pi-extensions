import { visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { Effect } from 'effect'

import { renderFooterLine, type StatusTheme } from '@/features/status_panel/footer.js'
import { emptyModelInfoState, type ModelInfoState } from '@/features/status_panel/state.js'

const plain: StatusTheme = {
  bold: (text) => text,
  fg: (_color, text) => text,
}
const tagged: StatusTheme = { ...plain, fg: (color, text) => `<${color}>${text}` }

const model: ModelInfoState = {
  ...emptyModelInfoState(),
  cacheHitPercent: 87.4,
  contextPercent: 12.5,
  contextTokens: 34_000,
  contextWindow: 272_000,
  modelId: 'claude-opus-5',
  provider: 'anthropic',
  thinking: 'medium',
  tokensPerSecond: 42.4,
}

describe('renderFooterLine', () => {
  it.effect('puts context on the left and cache hit, throughput, model and thinking on the right', () =>
    Effect.sync(() => {
      const line = renderFooterLine(model, [], plain, 100)
      expect(line).toBe(`ctx ■········· 12.5% · 34k / 272k${' '.repeat(12)}cache 87% · 42 tok/s · anthropic/claude-opus-5 ∴ medium`)
      expect(visibleWidth(line)).toBe(100)
      expect(renderFooterLine({ ...model, provider: undefined }, [], plain, 100)).toEndWith('42 tok/s · claude-opus-5 ∴ medium')
    })
  )

  it.effect('omits missing metrics and marks unknown context usage', () =>
    Effect.sync(() => {
      expect(renderFooterLine({ ...model, cacheHitPercent: undefined, tokensPerSecond: undefined }, [], plain, 80)).toBe(
        `ctx ■········· 12.5% · 34k / 272k${' '.repeat(15)}anthropic/claude-opus-5 ∴ medium`
      )
      expect(renderFooterLine({ ...model, cacheHitPercent: undefined }, [], plain, 80)).toEndWith('42 tok/s · anthropic/claude-opus-5 ∴ medium')
      expect(renderFooterLine(emptyModelInfoState(), [], plain, 40)).toBe(`ctx ·········· — / —${' '.repeat(6)}no-model ∴ off`)
    })
  )

  it.effect('escalates the context colour as the window fills', () =>
    Effect.sync(() => {
      expect(renderFooterLine({ ...model, contextPercent: 69 }, [], tagged, 80)).toStartWith('<muted>ctx')
      expect(renderFooterLine({ ...model, contextPercent: 70 }, [], tagged, 80)).toStartWith('<warning>ctx')
      expect(renderFooterLine({ ...model, contextPercent: 90 }, [], tagged, 80)).toStartWith('<error>ctx')
    })
  )

  it.effect('lists shared status entries in tone color before the metrics and model', () =>
    Effect.sync(() => {
      const statuses = [
        { key: 'feature:x', priority: 10, text: 'x failed', tone: 'error' as const },
        { key: 'subagents', priority: 30, text: '2 sub-agents', tone: 'muted' as const },
        { key: 'untoned', text: 'plain' },
        { key: 'info', text: 'note', tone: 'info' as const },
      ]
      expect(renderFooterLine(model, statuses.slice(0, 2), tagged, 200)).toEndWith(
        '<error>x failed · <muted>2 sub-agents · <muted>cache 87% · 42 tok/s · <muted>anthropic/claude-opus-5 <dim>∴ <muted>medium'
      )
      expect(renderFooterLine({ ...model, cacheHitPercent: undefined, tokensPerSecond: undefined }, statuses.slice(2), tagged, 200)).toEndWith(
        '<muted>plain · <accent>note · <muted>anthropic/claude-opus-5 <dim>∴ <muted>medium'
      )
    })
  )

  it.effect('stays within narrow widths', () =>
    Effect.sync(() => {
      expect(visibleWidth(renderFooterLine(model, [], plain, 24))).toBeLessThanOrEqual(24)
    })
  )
})
