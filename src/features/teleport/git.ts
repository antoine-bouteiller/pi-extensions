import { Effect } from 'effect'

import { type Exec, failureDetail, type TeleportError, teleportError } from './exec.js'

export interface LocalRepo {
  readonly branch: string
  readonly head: string
  readonly remote: string
  /** The upstream branch's ref on the remote, such as `refs/heads/main`. */
  readonly remoteRef: string
  readonly top: string
  readonly url: string
}

const GIT_TIMEOUT = 30_000

/**
 * Hosts and transports are ignored so that an ssh alias, an scp-style address, and an https URL of the same
 * repository compare equal.
 *
 * @internal
 */
export const repositoryPath = (url: string): string => {
  const trimmed = url.trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(?<path>\/.*)?$/i.exec(trimmed)
  const scpLike = /^[^/:]+:(?<path>.*)$/.exec(trimmed)
  const path = withScheme?.groups?.path ?? scpLike?.groups?.path ?? trimmed
  return path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .toLowerCase()
}

export const inspectLocalRepo = (exec: Exec, cwd: string): Effect.Effect<LocalRepo, TeleportError> =>
  Effect.gen(function* () {
    const git = (args: string[], failure: string) =>
      exec('git', args, { cwd, timeout: GIT_TIMEOUT }).pipe(
        Effect.flatMap((result) => (result.code === 0 && !result.killed ? Effect.succeed(result.stdout.trim()) : Effect.fail(teleportError(failure))))
      )
    const top = yield* git(['rev-parse', '--show-toplevel'], 'Not in a git repository.')
    const branch = yield* git(['symbolic-ref', '--quiet', '--short', 'HEAD'], 'HEAD is detached. Check out a branch before teleporting.')
    const changes = yield* git(['status', '--porcelain'], 'git status failed.')
    if (changes !== '') {
      const count = changes.split('\n').length
      return yield* teleportError(`Commit or stash ${count} uncommitted ${count === 1 ? 'change' : 'changes'} before teleporting.`)
    }
    const noUpstream = `${branch} has no upstream branch. Push it before teleporting.`
    const remote = yield* git(['config', `branch.${branch}.remote`], noUpstream)
    const remoteRef = yield* git(['config', `branch.${branch}.merge`], noUpstream)
    const url = yield* git(['remote', 'get-url', remote], `Remote ${remote} has no URL.`)
    const head = yield* git(['rev-parse', 'HEAD'], 'git rev-parse HEAD failed.')
    const listed = yield* exec('git', ['ls-remote', remote, remoteRef], { cwd, timeout: GIT_TIMEOUT })
    if (listed.code !== 0 || listed.killed) {
      return yield* teleportError(`Could not reach ${remote} to check that ${branch} is pushed: ${failureDetail(listed)}`)
    }
    const pushed = listed.stdout
      .split('\n')
      .map((line) => line.split('\t'))
      .find(([, ref]) => ref === remoteRef)?.[0]
    if (pushed !== head) {
      return yield* teleportError(`Push ${branch} to ${remote} before teleporting: ${remote} does not have ${head.slice(0, 12)} as ${remoteRef}.`)
    }
    return { branch, head, remote, remoteRef, top, url }
  })

/**
 * Prints `dir <dir>`, `top <root>`, and one `remote <name> <url>` line per remote of the checkout at `$1`, which may
 * start with `~`. `get-url` is the URL fetch uses: the first one, after `insteadOf` rewrites.
 */
export const REMOTE_INSPECT_SCRIPT = `case $1 in "~") dir=$HOME ;; "~/"*) dir=$HOME/\${1#"~/"} ;; *) dir=$1 ;; esac
cd -- "$dir" 2>/dev/null || { echo "$dir does not exist"; exit 1; }
top=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "$dir is not a git repository"; exit 1; }
echo "dir $(pwd -P)"
echo "top $top"
git remote | while read -r name; do echo "remote $name $(git remote get-url "$name")"; done`

/**
 * Switches the checkout at `$1` to branch `$5` at commit `$6`, fetched from ref `$3` of remote `$2` into its tracking
 * branch `$2/$4`. Every check runs before the checkout changes, and Git's default of overwriting ignored files is off.
 */
export const REMOTE_CHECKOUT_SCRIPT = `cd -- "$1" || exit 1
changes=$(git status --porcelain --untracked-files=no) || exit 1
[ -z "$changes" ] || { echo "$1 has uncommitted changes"; exit 1; }
git fetch --quiet "$2" "+$3:refs/remotes/$2/$4" || exit 1
[ "$(git rev-parse "refs/remotes/$2/$4")" = "$6" ] || { echo "$2 moved $4 since the local check. Teleport again."; exit 1; }
if git show-ref --verify --quiet "refs/heads/$5"; then
  git merge-base --is-ancestor "refs/heads/$5" "$6" || { echo "$5 in $1 has commits that are not on $2"; exit 1; }
  git switch --quiet --no-overwrite-ignore "$5" && git merge --ff-only --quiet --no-overwrite-ignore "$6" || exit 1
else
  git switch --quiet --no-overwrite-ignore --track -c "$5" "$2/$4" || exit 1
fi
[ "$(git rev-parse HEAD)" = "$6" ] || { echo "$5 in $1 is not at $6"; exit 1; }`

export interface RemoteCheckout {
  /** The inspected directory, without symbolic links. */
  readonly directory: string
  readonly top: string
  readonly remotes: readonly { readonly name: string; readonly url: string }[]
}

/** @internal */
export const parseRemoteInspect = (output: string): RemoteCheckout | undefined => {
  let directory: string | undefined
  let top: string | undefined
  const remotes: { name: string; url: string }[] = []
  for (const line of output.split(/\r?\n/)) {
    const pathMatch = /^(?<kind>dir|top) (?<path>\/.*)$/.exec(line.trimEnd())
    const remoteMatch = /^remote (?<name>\S+) (?<url>\S+)$/.exec(line.trim())
    if (pathMatch?.groups?.kind === 'dir') {
      directory = pathMatch.groups.path
    } else if (pathMatch?.groups?.kind === 'top') {
      top = pathMatch.groups.path
    } else if (remoteMatch?.groups?.name !== undefined && remoteMatch.groups.url !== undefined) {
      remotes.push({ name: remoteMatch.groups.name, url: remoteMatch.groups.url })
    }
  }
  return directory === undefined || top === undefined ? undefined : { directory, remotes, top }
}
