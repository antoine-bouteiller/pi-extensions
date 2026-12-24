# Personal Pi extensions

My personal extension for [Pi](https://github.com/earendil-works/pi)

**Requires the Bun-compiled version of Pi.**

## Install

```bash
pi install git:github.com/antoine-bouteiller/pi-extensions
```

## Features

- `ask_user` — Multiple-choice questions during a turn.
- `background_poll` — Background shell polling with completion notifications. The command exits 0 when the result is ready, and 99 when the work has failed, which wakes the agent without waiting for the timeout. Any other exit code retries. The agent can cancel a pending poll with `background_poll_stop`. In Rex, the session shows as working while a poll waits.
- `bash_output_cap` — Cap each direct `bash` result at 16 KB (Pi's own limit is 50 KB). The agent sees the end of the output and the path of a file with the full output. Calls made from a `codemode` script keep Pi's limit.
- `claude_code` — Load Claude commands as temporary Pi skills.
- `copy_soft_wrap` — In fullscreen mode (`tuiMode: "fullscreen"`), rejoin rows that Pi wrapped at the right edge of a message when you copy a mouse selection. A row is rejoined only when it reaches that edge and the next row's first word would not have fit on it, so intentional line breaks in prose are kept. Blank lines, headings, list items, block quotes, tables, rules, fenced code, and indentation changes also keep their breaks. A long word or URL broken mid-token is rejoined without a space, and the `outputPad` margin is removed from each row. Rows inside tool output, which has a narrower edge, keep their breaks. Regular mode is not affected: the terminal owns its selection. Adapted from [pi-copy-soft-wrap](https://github.com/hburaktasyurek/pi-copy-soft-wrap) (MIT, see `THIRD_PARTY_NOTICES.md`).
- `hashline` — Hash-anchored file reads and writes that reject stale edits.
- `meridian_session_affinity` — Session affinity and harness fingerprint scrubbing for Meridian requests. In Rex, when Meridian reports an expired Claude Code login, it opens `claude auth login` in a floating pane over Pi and retries the request once the login succeeds. It offers the login at most once per agent run.
- `peers` — Open independent Pi agents in new Rex tabs, and discover and message other running Pi agents.
- `prompt_rewind` — Edit your prompt when cancelling before a response.
- `provider_retry` — Extend retries to server and unknown-status provider failures, except an expired Claude Code login. When Meridian reports an upstream stall while `api.anthropic.com` is unreachable, hold the turn until the network returns, then retry it.
- `rules` — Load rules from `.claude/rules/` and `.agents/rules/`.
- `status_panel` — Show context, status entries, cache hit, throughput, model, and thinking in a one-line footer. Name an unnamed session from its first prompt, so `/resume` and the terminal title (and the Rex pane name) show it. With `"sessionTitleModel": "<provider>/<model-id>"` in `settings.json`, that model writes a short title in the background. Otherwise, or when the model is unavailable or fails, the name is the prompt's first 40 characters.
- `subagents` — Delegate to headless Pi sub-agents and receive their results automatically. In Rex, the session shows as working while a sub-agent runs.
- `teleport` — `/teleport` moves the session to another Rex host. See [Teleport](#teleport).
- `webfetch` — Fetch URLs as Markdown, text, or HTML.

## Teleport

`/teleport` moves the current session to another Rex host and exits this Pi.

1. It stops unless the working tree is clean and the branch's upstream on the remote points at `HEAD`.
2. In the Rex command palette, it asks for a reachable host, then a session (or a new one), then a tab to
   split (or a new tab). A new session or tab also asks for the project directory on the host, starting from
   the local directory under `~`. A split uses the directory of the tab's focused pane.
3. On the host, the directory must be in a checkout with a remote whose fetch URL names the same repository,
   with no uncommitted tracked changes. Teleport fetches the branch and stops if it moved since step 1, or if
   the host's branch has commits the remote lacks. It then creates or fast-forwards the branch, and never
   overwrites ignored files.
4. It copies the session file into a new private directory (`mktemp -d`) on the host and starts
   `pi --fork` on it in the new pane, through the host's interactive shell. That Pi continues the
   conversation as a new session.
5. This Pi exits once the new Pi reports its status to Rex. If the new Pi exits first, or does not report
   within 30 seconds, this Pi keeps running and names the pane that shows why.

A failure before step 4 starts Pi removes the private directory and any session teleport created.

Rex shows prompts only from an action in `init.lua`. Teleport runs `rex do pi_prompt` with the prompt as
arguments, and fails until this action exists:

```lua
rex.action({
  name = "pi_prompt",
  title = "Pi: Prompt",
  run = function(_, args)
    local value, why
    if args.items ~= nil then
      value, why = rex.ui.pick(args)
    else
      value, why = rex.ui.input(args)
    end
    return { value = value, why = why }
  end,
})
```

Teleport also fails when no connected Rex app can show the prompt.

## Delegation

### Sub-agents

The `subagents` feature runs delegated agents as headless children of the current session, in any
terminal. Each child is `pi --mode rpc`, started from `PATH` with this package loaded. No pane, tab,
or workspace is created.

- `spawn_agent({model,message,name?,thinking?,tools?,cwd?})` starts a child, submits its task, and
  returns its `agent_id`. `name` labels the child in results and dialogs. `thinking` sets its thinking
  level. `tools` restricts it to an allowlist (for example `["read","grep","find","ls"]`). `cwd`
  (absolute, `~/`-relative, or relative to the current directory) starts it in another folder.
  Children inherit the parent's environment. When the folder changes and `SHELL` is set, Pi first
  loads the interactive login shell's environment in that folder, separately from the RPC stream.
- `send_message({agent_id,message})` sends a follow-up. It starts a new run when the child is idle
  and steers the current run otherwise.
- `interrupt_agent({agent_id})` clears the child's queued messages and aborts its current run.
- `close_agent({agent_id})` stops the child.
- `list_agents()` lists the session's children with their status (`starting`, `working`, `idle`,
  or `blocked`) and whether a result is awaited.

Whenever a child's run settles, its final response arrives as a `subagent-result` message that wakes
the parent, as steering at the next turn boundary if it is busy. A child that exits while a result
is awaited is reported as `exited`, with its exit code and the end of its stderr.

While children run, the status bar shows `N sub-agents`. In the interactive TUI, `/subagents` lists
the session's running children and opens one in a read-only overlay that follows its persisted
conversation. The overlay sends nothing to the child. `ctrl+o` toggles its tool output, and `esc` or
`q` closes it.

A child's `select`, `confirm`, `input`, and `editor` dialogs open in the parent's UI, titled with
the child's name or model, one at a time. Only the user answers them; the parent agent never sees
them. Without a UI, they are cancelled at once. `editor` dialogs cannot be dismissed when their child
goes away, and their answer is then dropped. `ask_user` in a child returns its no-UI result.

Children are tied to the parent session. Ending, reloading, or switching the session closes their
input, sends `SIGTERM` after 5 seconds, and `SIGKILL` 5 seconds later. Each child's transcript is
written under `<agent dir>/subagents/sessions/<parent session id>/`, outside `/resume`, and is
never deleted by this package. The parent session records one `subagent` entry per child with its
transcript path. Children run with `PI_SUBAGENT=1` and without `REX_*` variables, so
they cannot spawn, open, discover, or message other agents. There is no limit on concurrent
children.

### Peers

Inside Rex (`REX_BLOCK` set), the `peers` feature exposes these tools.
Elsewhere, they fail with a message.

- `open_agent({model,message,thinking?,cwd?,session?,tab?})` opens one new tab in the
  caller's Rex session, without moving focus, runs an independent top-level Pi there, and gives it
  the task. Rex reads the interactive shell startup files in the target folder before starting Pi.
  The pane and a new tab keep Rex's default labels, as when Pi is started by hand.
  `cwd` elsewhere opens the tab in a session named after the folder, reused for later opens and
  recreated when gone. `session` names a Rex session by label or ID instead, created with that
  label when missing. `tab` names a tab in that session: the agent opens as a split of it, or in a
  new tab with that label when missing. The opened agent's results are not reported back.
- `discover_agents()` lists every other top-level Pi agent, across all sessions, with its pane ID,
  session label, cwd, and status. A pending background poll or running sub-agent counts as working.
- `message_peer({pane_id,message})` sends a message to one of them without waiting for a response.

A peer receives a message framed as coming from another agent's pane, not from its user, and replies,
if at all, with its own `message_peer`. An opened agent's first message says it was started at the
other agent's user's request.

In Rex, each interactive Pi running this package writes a presence record to
`<agent dir>/peers/rex/presence/<block>.json` with its pid, block, session, cwd, and inbox
directory, and removes it on exit. A peer is live only while its block exists and its pid runs. Pi
agents without this package are not discoverable. Messages are written as files into the peer's
inbox, which it polls every second and deletes after delivery, so nothing is typed into its
terminal. `rex` is taken from `REX_BIN_DIR`, else `PATH`.

### Models

Configure an explicit model allowlist in `~/.pi/agent/settings.json` (or your custom Pi agent
directory). Both `spawn_agent` and `open_agent` use it:

```json
{
  "subagents": {
    "allowedModels": ["azure-openai-responses/gpt-6-astra", "azure-openai-responses/gpt-6-sol"],
    "modelNotes": {
      "azure-openai-responses/gpt-6-astra": "highest-reasoning: complex implementation, debugging, design, and deep review of Claude-produced work",
      "azure-openai-responses/gpt-6-sol": "scouting, straightforward research, routine scoped implementation, and lightweight review of Claude-produced work"
    }
  }
}
```

Entries are exact `provider/model-id` values, not patterns. Trusted project `.pi/settings.json`
can replace the list, including with `[]`; untrusted project settings are ignored. Missing or empty
lists disable spawning and opening, and so do malformed settings, including unknown fields in the
`subagents` block. Only allowlisted
models currently available in Pi's model registry can be used; the usable list is exposed as the
choices of each tool's `model` argument, refreshed each turn, and checked again on every call.

Within that list, the agent prefers Azure OpenAI (`azure-openai-responses`) for implementation,
scouting, and research, and a different provider from the agent that produced the work for review.
These are preferences, not enforced roles. Optional `subagents.modelNotes` maps a model to a one-line
hint (at most 500 characters) shown in the `model` argument and taking precedence over those
defaults. Trusted project notes override global notes for matching model IDs.

## Development

From the repository root:

```bash
bun install --frozen-lockfile
bun run fmt:check
bun run lint
bun run knip
bun run test
pi -e .
```

`lint` also type-checks through Oxlint. `bun check` runs Bun's standalone type checker.
