import { DEFAULT_MAX_LINES, isBashToolResult, type ToolResultEvent, type ToolResultEventResult } from '@earendil-works/pi-coding-agent'
import { Effect } from 'effect'
import { type FileSystem } from 'effect/FileSystem'
import { type Path } from 'effect/Path'

import { truncateOutput, truncationNotice, writePrivateTempFileEffect } from '#shared/utils/tool_output'

const MAX_BYTES = 16 * 1024
const NOTICE_BYTES = 1024
const READ_HINT = '\n[Search the saved output or read only the ranges you need.]'

// Pi's notice gives a line range that is wrong once the output is cut again. An exit status can follow it.
const PI_TRUNCATION_NOTICE = /\n\n\[Showing (?:lines|last) [^\n]*\](?=(?:\n\n[^\n]*)?$)/

export const capBashOutput = (event: ToolResultEvent): Effect.Effect<ToolResultEventResult | undefined, never, FileSystem | Path> =>
  Effect.gen(function* () {
    // A codemode script consumes nested results itself, so they never reach the context as is.
    if (!isBashToolResult(event) || event.parentToolCallId !== undefined) {
      return undefined
    }
    const [block] = event.content
    if (event.content.length !== 1 || block?.type !== 'text' || Buffer.byteLength(block.text) <= MAX_BYTES) {
      return undefined
    }

    const piLogPath = event.details?.fullOutputPath
    const text = piLogPath === undefined ? block.text : block.text.replace(PI_TRUNCATION_NOTICE, '')
    const fullOutputPath = piLogPath ?? (yield* writePrivateTempFileEffect(text, { prefix: 'pi-bash-output-' }))
    const capped = truncateOutput(text, { from: 'tail', maxBytes: MAX_BYTES - NOTICE_BYTES, maxLines: DEFAULT_MAX_LINES })
    const { totalBytes, totalLines } = event.details?.truncation ?? capped
    const notice = truncationNotice({ ...capped, totalBytes, totalLines }, { from: 'tail', fullOutputPath })
    return { content: [{ text: `${capped.content}${notice}${READ_HINT}`, type: 'text' as const }] }
  }).pipe(Effect.orElseSucceed(() => undefined))
