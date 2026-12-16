import { type ExtensionCommandContext } from '@earendil-works/pi-coding-agent'
import { Effect } from 'effect'
import { FileSystem } from 'effect/FileSystem'

import { Env } from '#shared/effect/env'
import { Ui } from '#shared/effect/pi_services'
import { basename } from '#shared/utils/path'

import { type Exec, teleportError } from './exec.js'
import { inspectLocalRepo, type LocalRepo, parseRemoteInspect, REMOTE_CHECKOUT_SCRIPT, REMOTE_INSPECT_SCRIPT, repositoryPath } from './git.js'
import { makeRex, type Rex } from './rex.js'

const STATUS_KEY = 'teleport'
const NEW = 'new'

type Target =
  | { readonly kind: 'session'; readonly label: string; readonly directory: string }
  | { readonly kind: 'window'; readonly session: string; readonly label: string; readonly directory: string }
  | { readonly kind: 'split'; readonly session: string; readonly block: string; readonly directory: string }

const shellQuote = (value: string): string => `'${value.replaceAll("'", String.raw`'\''`)}'`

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
    return checkout.top
  })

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
 * Moves this Pi session to a Rex host: checks out the pushed branch in a checkout of the same repository there, forks
 * the session file into it, and exits this Pi.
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
        target.kind === 'session' ? yield* rex.newSession(host, target.label, repo.branch) : { block: undefined, session: target.session }
      const { session } = placement
      const remoteFile = `/tmp/pi-teleport-${basename(sessionFile)}`
      yield* Effect.gen(function* () {
        const top = yield* checkoutOnHost(rex, host, session, target.directory, repo)
        const directory = repo.prefix === '' ? top : `${top}/${repo.prefix.replace(/\/$/, '')}`
        yield* rex.copy(host, session, sessionFile, remoteFile)
        const block =
          placement.block ??
          (target.kind === 'split'
            ? yield* rex.split(host, session, target.block, directory)
            : yield* rex.newWindow(host, session, target.label, directory))
        yield* rex.send(host, session, block, `cd ${shellQuote(directory)} && pi --fork ${shellQuote(remoteFile)}`)
      }).pipe(Effect.tapError(() => (target.kind === 'session' ? rex.kill(host, session) : Effect.void)))
    }).pipe(Effect.ensuring(ui.setStatus(STATUS_KEY, undefined)))

    yield* ui.notify(`Teleported to ${host}. This Pi now exits.`, 'info')
    ctx.shutdown()
  })
