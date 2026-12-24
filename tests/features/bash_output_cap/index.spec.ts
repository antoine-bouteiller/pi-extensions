import { type ToolResultEvent } from '@earendil-works/pi-coding-agent'
import { describe, expect, it } from '@tests/utils/bun_effect.js'
import { asResult } from '@tests/utils/casts.js'
import { createFakePi } from '@tests/utils/fake_pi.js'
import { runtime } from '@tests/utils/runtime.js'
import { Effect } from 'effect'

import { feature } from '@/features/bash_output_cap/index.js'

const CAP_BYTES = 16 * 1024

interface CappedResult {
  content: { type: string; text: string }[]
}

const lines = (count: number) => Array.from({ length: count }, (_value, index) => `line ${index}`).join('\n')

type CapturedEvent = Omit<ToolResultEvent, 'details' | 'toolName'> & {
  details: { fullOutputPath: string; truncation: { totalBytes: number; totalLines: number; truncated: boolean } } | undefined
  toolName: ToolResultEvent['toolName']
}

const bashEvent = (text: string, overrides: Partial<CapturedEvent> = {}): CapturedEvent => ({
  content: [{ text, type: 'text' }],
  details: undefined,
  input: { command: 'cat file' },
  isError: false,
  toolCallId: 'call-1',
  toolName: 'bash',
  type: 'tool_result',
  ...overrides,
})

const cap = (event: CapturedEvent) =>
  Effect.promise(() => {
    const { emit, pi } = createFakePi()
    feature().implementation.register(pi, runtime)
    return emit('tool_result', event, { cwd: '/' })
  }).pipe(Effect.map(([result]) => asResult<CappedResult | undefined>(result)?.content[0]?.text))

const savedPath = (text: string | undefined): string => /Full output saved to: (?<path>[^\]\s]+)\]/.exec(text ?? '')?.groups?.path ?? ''

describe('bash_output_cap', () => {
  it.effect('keeps the tail and the exit status within the cap, and saves the full output', () =>
    Effect.gen(function* () {
      const output = `${lines(5000)}\n\nCommand exited with code 1`

      const text = yield* cap(bashEvent(output, { isError: true }))

      expect(text).toContain('line 4999\n\nCommand exited with code 1')
      expect(text).not.toContain('line 0\n')
      expect(Buffer.byteLength(text ?? '')).toBeLessThanOrEqual(CAP_BYTES)
      expect(yield* Effect.promise(() => Bun.file(savedPath(text)).text())).toBe(output)
    })
  )

  it.effect("points at Pi's own log and totals when Pi already truncated the output", () =>
    Effect.gen(function* () {
      const notice = '\n\n[Showing lines 4001-9000 of 9000 (50.0KB limit). Full output: /tmp/pi-bash-1.log]'
      const details = { fullOutputPath: '/tmp/pi-bash-1.log', truncation: { totalBytes: 98_304, totalLines: 9000, truncated: true } }

      const text = yield* cap(bashEvent(`${lines(5000)}${notice}\n\nCommand exited with code 2`, { details, isError: true }))

      expect(text).toContain('line 4999\n\nCommand exited with code 2')
      expect(text).toContain('of 9000 lines')
      expect(text).toContain('of 96.0KB')
      expect(text).not.toContain('Showing lines 4001-9000')
      expect(savedPath(text)).toBe('/tmp/pi-bash-1.log')
    })
  )

  it.effect('leaves short output, nested calls, and other tools unchanged', () =>
    Effect.gen(function* () {
      const long = lines(5000)

      expect(yield* cap(bashEvent('short'))).toBeUndefined()
      expect(yield* cap(bashEvent(long, { parentToolCallId: 'codemode-1' }))).toBeUndefined()
      expect(yield* cap(bashEvent(long, { toolName: 'read' }))).toBeUndefined()
    })
  )
})
