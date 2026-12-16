import { type ExtensionCommandContext } from '@earendil-works/pi-coding-agent'
import { Cause, Effect, Result } from 'effect'
import { FileSystem } from 'effect/FileSystem'

import { Env } from '#shared/effect/env'
import { Ui } from '#shared/effect/pi_services'
import { basename } from '#shared/utils/path'

import { type Exec, type TeleportError, teleportError } from './exec.js'
import { inspectLocalRepo, type LocalRepo, parseRemoteInspect, REMOTE_CHECKOUT_SCRIPT, REMOTE_INSPECT_SCRIPT, repositoryPath } from './git.js'
import { makeRex, type Rex } from './rex.js'

const STATUS_KEY = 'teleport'
const NEW = 'new'

type Target =
  | { readonly kind: 'session'; readonly label: string; readonly directory: string }
  | { readonly kind: 'window'; readonly session: string; readonly label: string; readonly directory: string }
  | { readonly kind: 'split'; readonly session: string; readonly block: string; readonly directory: string }

const homeRelative = (path: string, home: string | undefined): string => {
  if (home === undefined || home === '' || home === '/') {
    return path
  }
  if (path === home) {
    return '~'
  }
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

const askDirectory = (rex: Rex, host: string, initial: string) =>
  rex.input({ confirm: 'Use this directory', title: `Project directory on ${host}`, value: initial })

const chooseHost = (rex: Rex) =>
  Effect.gen(function* () {
    const hosts = yield* rex.hosts()
    if (hosts.length === 0) {
      return yield* teleportError('No Rex host is reachable. Check `rex hosts check`.')
    }
    const answer = yield* rex.pick({
      items: hosts.map((host) => ({
        icon: 'server',
        id: host.label,
        title: host.label,
        ...(host.endpoint !== undefined && { subtitle: host.endpoint }),
      })),
      placeholder: 'Filter hosts',
      title: 'Teleport Pi to host',
    })
    return typeof answer === 'string' ? answer : answer.text
  })

const typedOr = (answer: string | { readonly text: string }, fallback: string) =>
  typeof answer === 'string' || answer.text.trim() === '' ? fallback : answer.text.trim()

const chooseTarget = (rex: Rex, host: string, repo: LocalRepo, initialDirectory: string) =>
  Effect.gen(function* () {
    const sessionLabel = basename(repo.top)
    const sessions = yield* rex.sessions(host)
    const session = yield* rex.pick({
      items: [
        { icon: 'plus', id: NEW, subtitle: `Named ${sessionLabel} unless you type a name`, title: 'New session' },
        ...sessions.map((entry) => ({ icon: 'terminal', id: entry.session_id, title: entry.label ?? entry.session_id })),
      ],
      otherAllowed: true,
      placeholder: 'Filter sessions, or type a name for a new one',
      title: `Session on ${host}`,
    })
    if (typeof session !== 'string' || session === NEW) {
      return {
        directory: yield* askDirectory(rex, host, initialDirectory),
        kind: 'session',
        label: typedOr(session, sessionLabel),
      } satisfies Target
    }
    const windows = yield* rex.windows(host, session)
    const tab = yield* rex.pick({
      items: [
        { icon: 'plus', id: NEW, subtitle: `Named ${repo.branch} unless you type a name`, title: 'New tab' },
        ...windows.map((window) => ({ icon: 'terminal', id: window.window_id, subtitle: 'Split this tab', title: window.label ?? window.window_id })),
      ],
      otherAllowed: true,
      placeholder: 'Filter tabs, or type a name for a new one',
      title: 'Tab',
    })
    const window = windows.find((candidate) => candidate.window_id === tab)
    if (window === undefined) {
      return {
        directory: yield* askDirectory(rex, host, initialDirectory),
        kind: 'window',
        label: typedOr(tab, repo.branch),
        session,
      } satisfies Target
    }
    if (window.focused_block_id === undefined) {
      return yield* teleportError(`Tab ${window.label ?? window.window_id} has no pane to split.`)
    }
    const directory = (yield* rex.cwd(host, session, window.focused_block_id)) ?? (yield* askDirectory(rex, host, initialDirectory))
    return { block: window.focused_block_id, directory, kind: 'split', session } satisfies Target
  })

/** Verifies that `directory` on the host is a checkout of the same repository, then checks out the local commit there. */
const checkoutOnHost = (rex: Rex, host: string, session: string, directory: string, repo: LocalRepo) =>
  Effect.gen(function* () {
    const inspected = yield* rex.execSession(host, session, ['sh', '-c', REMOTE_INSPECT_SCRIPT, 'sh', directory])
    const checkout = inspected.code === 0 ? parseRemoteInspect(inspected.output) : undefined
    if (checkout === undefined) {
      return yield* teleportError(`Cannot use ${directory} on ${host}: ${inspected.output || 'unexpected output'}`)
    }
    const expected = repositoryPath(repo.url)
    const remote = checkout.remotes.find((candidate) => repositoryPath(candidate.url) === expected)
    if (remote === undefined) {
      return yield* teleportError(`${checkout.top} on ${host} is not a checkout of ${repo.url}.`)
    }
    const tracking = repo.remoteRef.replace(/^refs\/heads\//, '')
    const switched = yield* rex.execSession(host, session, [
      'sh',
      '-c',
      REMOTE_CHECKOUT_SCRIPT,
      'sh',
      checkout.top,
      remote.name,
      repo.remoteRef,
      tracking,
      repo.branch,
      repo.head,
    ])
    if (switched.code !== 0) {
      return yield* teleportError(`Checking out ${repo.branch} on ${host} failed: ${switched.output || `exit ${switched.code}`}`)
    }
    return checkout.directory
  })

/** A new private directory on the host: `mktemp -d` creates it with mode 0700, so only its owner can read the transcript. */
const stagingDirectory = (rex: Rex, host: string, session: string) =>
  rex
    .execSession(host, session, ['sh', '-c', `mktemp -d "\${TMPDIR:-/tmp}/pi-teleport.XXXXXX"`])
    .pipe(
      Effect.flatMap(({ code, output }) =>
        code === 0 && output.startsWith('/') && !output.includes('\n')
          ? Effect.succeed(output)
          : Effect.fail(teleportError(`Could not create a private directory on ${host}: ${output || `exit ${code}`}`))
      )
    )

interface Leftovers {
  readonly createdSession: boolean
  staging?: string
}

/** Removes what a failed teleport left on the host. A session that cannot be removed is reported with the failure. */
const undoOnFailure =
  (rex: Rex, host: string, session: string, leftovers: Leftovers) =>
  <Value, Services>(effect: Effect.Effect<Value, TeleportError, Services>) => {
    const undo = Effect.gen(function* () {
      if (leftovers.staging !== undefined) {
        yield* rex.execSession(host, session, ['rm', '-rf', '--', leftovers.staging]).pipe(Effect.ignore)
      }
      if (leftovers.createdSession) {
        yield* rex.kill(host, session)
      }
    })
    return effect.pipe(
      Effect.onError((cause) => (Result.isSuccess(Cause.findFail(cause)) ? Effect.void : Effect.ignore(undo))),
      Effect.catchTag('TeleportError', (error) =>
        undo.pipe(
          Effect.matchEffect({
            onFailure: () =>
              Effect.fail(teleportError(`${error.message.replace(/\.?$/, '.')} The new session ${session} on ${host} could not be removed.`)),
            onSuccess: () => Effect.fail(error),
          })
        )
      )
    )
  }

const savedSessionFile = (ctx: ExtensionCommandContext) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    if (!ctx.isIdle()) {
      return yield* teleportError('Wait for the current turn to finish before teleporting.')
    }
    const sessionFile = ctx.sessionManager.getSessionFile()
    if (sessionFile === undefined || !(yield* fs.exists(sessionFile).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* teleportError('This session has nothing saved to teleport yet.')
    }
    return sessionFile
  })

/**
 * Moves this Pi session to a Rex host: checks out the pushed branch in a checkout of the same repository there, starts
 * `pi --fork` on a private copy of the session file, and exits this Pi once that Pi has started.
 */
export const teleport = (exec: Exec, ctx: ExtensionCommandContext) =>
  Effect.gen(function* () {
    const ui = yield* Ui
    const env = yield* Env
    const sessionFile = yield* savedSessionFile(ctx)
    const repo = yield* inspectLocalRepo(exec, ctx.cwd)
    const rex = makeRex(exec, env.all.REX_BIN_DIR === undefined ? 'rex' : `${env.all.REX_BIN_DIR}/rex`, ctx.cwd)
    const host = yield* chooseHost(rex)
    const target = yield* chooseTarget(rex, host, repo, homeRelative(ctx.cwd, env.all.HOME))

    yield* Effect.gen(function* () {
      yield* ui.setStatus(STATUS_KEY, `Teleporting to ${host}…`)
      const placement =
        target.kind === 'session'
          ? { ...(yield* rex.newSession(host, target.label, repo.branch)), created: true }
          : { block: undefined, created: false, session: target.session }
      const { session } = placement
      const leftovers: Leftovers = { createdSession: placement.created }
      const block = yield* Effect.gen(function* () {
        const directory = yield* checkoutOnHost(rex, host, session, target.directory, repo)
        leftovers.staging = yield* stagingDirectory(rex, host, session)
        const file = `${leftovers.staging}/${basename(sessionFile)}`
        yield* rex.copy(host, session, sessionFile, file)
        const command = ['pi', '--fork', file]
        if (target.kind === 'split') {
          return yield* rex.split(host, session, target.block, directory, command)
        }
        if (target.kind === 'window') {
          return yield* rex.newWindow(host, session, target.label, directory, command)
        }
        if (placement.block === undefined) {
          return yield* teleportError(`Rex did not report the pane of the new session on ${host}.`)
        }
        return yield* rex.split(host, session, placement.block, directory, command)
      }).pipe(undoOnFailure(rex, host, session, leftovers))
      yield* rex.piStarted(host, session, block)
      if (placement.block !== undefined) {
        // The new session's first pane only hosted the commands above; Pi's pane replaces it.
        yield* Effect.ignore(rex.closeBlock(host, session, placement.block))
      }
    }).pipe(Effect.ensuring(ui.setStatus(STATUS_KEY, undefined)))

    yield* ui.notify(`Teleported to ${host}. This Pi now exits.`, 'info')
    ctx.shutdown()
  })
