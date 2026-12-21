import { type ThemeColor } from '@earendil-works/pi-coding-agent'

import { type StatusEntry } from '#shared/state/status_bar'

import { columns, formatTokens } from './render.js'
import { type ModelInfoState, type ThinkingLevel } from './state.js'

export interface StatusTheme {
  fg: (color: ThemeColor, text: string) => string
  bold: (text: string) => string
}

const CONTEXT_BAR_WIDTH = 10

const TONE_COLORS = {
  error: 'error',
  info: 'accent',
  muted: 'muted',
  success: 'success',
  warning: 'warning',
} satisfies Record<NonNullable<StatusEntry['tone']>, ThemeColor>

const THINKING_LABELS = {
  high: ['thinkingHigh', 'High'],
  low: ['thinkingLow', 'Low'],
  max: ['thinkingMax', 'Max'],
  medium: ['thinkingMedium', 'Medium'],
  minimal: ['thinkingMinimal', 'Minimal'],
  off: ['thinkingOff', 'Off'],
  xhigh: ['thinkingXhigh', 'XHigh'],
} satisfies Record<ThinkingLevel, [ThemeColor, string]>

const contextColor = (percent: number): ThemeColor => {
  if (percent >= 90) {
    return 'error'
  }
  if (percent >= 70) {
    return 'warning'
  }
  return 'muted'
}

/** Context usage on the left; shared status entries, last-turn cache hit and throughput, then model and thinking level, on the right. */
export const renderFooterLine = (model: ModelInfoState, statuses: readonly StatusEntry[], theme: StatusTheme, width: number): string => {
  const { cacheHitPercent, contextPercent, contextTokens, contextWindow, modelName, thinking, tokensPerSecond } = model
  const window = contextWindow > 0 ? formatTokens(contextWindow) : '—'
  const known = contextPercent !== undefined && contextTokens !== undefined
  const color = known ? contextColor(contextPercent) : 'muted'
  const filled = known ? Math.round((Math.max(0, Math.min(100, contextPercent)) / 100) * CONTEXT_BAR_WIDTH) : 0
  const bar = `${theme.fg(color, '■'.repeat(filled))}${theme.fg('dim', '·'.repeat(CONTEXT_BAR_WIDTH - filled))}`
  const values = known ? `${contextPercent.toFixed(1)}% · ${formatTokens(contextTokens)} / ${window}` : `— / ${window}`
  const context = `${theme.fg(color, 'Ctx')} ${bar} ${theme.fg(color, values)}`
  const metrics = [
    cacheHitPercent === undefined ? undefined : `Cache ${cacheHitPercent.toFixed(0)}%`,
    tokensPerSecond === undefined ? undefined : `${Math.round(tokensPerSecond)} tok/s`,
  ]
    .filter((value) => value !== undefined)
    .join(' · ')
  const [thinkingColor, thinkingLabel] = THINKING_LABELS[thinking]
  const right = [
    ...statuses.map((entry) => theme.fg(TONE_COLORS[entry.tone ?? 'muted'], entry.text)),
    ...(metrics === '' ? [] : [theme.fg('muted', metrics)]),
    `${theme.fg('muted', modelName)} ${theme.fg('dim', '∴')} ${theme.fg(thinkingColor, thinkingLabel)}`,
  ].join(' · ')
  return columns(context, right, width)
}
