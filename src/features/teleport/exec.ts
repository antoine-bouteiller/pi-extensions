import { type ExecResult, type ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Effect, Schema } from 'effect'

export class TeleportError extends Schema.TaggedError<TeleportError, { readonly brand: unique symbol }>()('TeleportError', {
  cancelled: Schema.Boolean,
  message: Schema.String,
}) {}

export const teleportError = (message: string) => TeleportError.make({ cancelled: false, message })
export const teleportCancelled = () => TeleportError.make({ cancelled: true, message: 'Teleport cancelled.' })

export type Exec = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeout: number }
) => Effect.Effect<ExecResult, TeleportError>

export const makeExec =
  (pi: ExtensionAPI): Exec =>
  (command, args, options) =>
    Effect.tryPromise({
      catch: (error) => teleportError(`${command} failed: ${error instanceof Error ? error.message : String(error)}`),
      try: () => pi.exec(command, [...args], options),
    })

/** The last lines of a failed command, enough to explain it in a notification. */
export const failureDetail = (result: { readonly stderr: string; readonly stdout: string }): string =>
  (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-5).join('\n').slice(0, 1000)
