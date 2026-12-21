# ACP runtime specification

This spec covers the shared Agent Client Protocol (ACP) runner and the agents that run on it. The transport is JSON-RPC 2.0 over newline-delimited stdio. Each run spawns its own agent process. Antigravity predates this runner and keeps its own, described in [cli-antigravity-runtime.md](cli-antigravity-runtime.md).

Status: slice 1 of the epic OS-3211 (OS-3213). GitHub Copilot CLI is the only agent. A thread runs in Act or Ask to approve mode on Copilot's default model. It streams text, reasoning and tool rows, shows approval cards with Copilot's own choices and stops on Stop. A follow-up message fails with an explicit error until OS-3214 adds session loading, so the web app offers Copilot only behind the Developer setting **Agents: GitHub Copilot** ([user-settings-developer-section.md](user-settings-developer-section.md#current-toggles)). The setting also keeps the browser from picking Copilot by default: a draft, the last-used agent or a source thread's agent (new thread in a group) falls back to the default agent. This covers the new-thread composer, the PR guide, a new parallel workflow step and an assignment auto-start. A runtime saved on an automation or a workflow step still runs, and the CLI, MCP and API accept Copilot threads without the setting. Rich tool rows, plans, slash commands, models, images, host file and terminal services, project MCP and registry installation come in OS-3215 to OS-3221.

Facts marked **verified** come from traffic recorded on Copilot CLI 1.0.129 (signed in, Linux container, 2026-12-21).

## Scope

- Protocol code in `apps/cli/src/agent/runtimes/acp/`: the client (`client.ts`), the runner (`runner.ts`), permission handling (`interactions.ts`) and the stream policy and tool-string bounds (`streaming.ts`). Antigravity shares `client.ts` and `streaming.ts`.
- One folder per agent for what names it: `runtimes/githubCopilot/` holds Copilot's executable, environment, detection and runtime definition.
- Backend normalization in `apps/web/convex/cli/lib/runtimes/githubCopilot/`, over the generic mapping in `runtimes/acp/normalizeChunk.ts`.
- Selector, icon and modes in `apps/web/lib/cli-runtime-ui/github-copilot.tsx`.

## GitHub Copilot

**Detection.** Executable: `CONVOY_COPILOT_EXECUTABLE`, then `copilot` on `PATH`. `copilot --version` prints `GitHub Copilot CLI 1.0.129.` (verified) and takes about 0.1 seconds. Output without `GitHub Copilot CLI <version>` is not advertised, since AWS Copilot also installs as `copilot`. The advertised row is `{ type: "github-copilot", version }`. Detection does not check sign-in; a signed-out run fails with the sign-in message. No minimum version is set: the runner checks the protocol version `initialize` returns instead.

**Spawn.** `copilot --acp` in the run's working directory, detached. Child environment: the CLI's env minus `CONVOY_API_KEY` and `COPILOT_ALLOW_ALL`, plus `CONVOY_THREAD_ID` and `CONVOY_THREAD_CONTEXT`. `COPILOT_ALLOW_ALL` is removed because Copilot's help says it lets tools run without asking, and Convoy answers every request itself (see [Permissions](#permissions)). Whether it applies over ACP is unverified: with it set, the session's `allow_all` option still read `off`. Auto-update is left on: `COPILOT_AUTO_UPDATE=false` makes Copilot run the version built into the binary rather than the one `--version` reported.

**What `initialize` returns** (verified): `protocolVersion: 1`, `agentInfo.version`, `loadSession: true`, `promptCapabilities.image: true`, `mcpCapabilities.http` and `sse`, `sessionCapabilities.close` and `list`, `_meta.steering.supported: true`, and one auth method `copilot-login`. Convoy uses none of the optional capabilities yet.

**Sign-in.** Signed out, `session/new` fails with `-32000 Authentication required` (verified, with an empty `HOME`). The run fails with "GitHub Copilot is not signed in on this machine. Run `copilot login` in a terminal, then send the message again." Convoy never calls `authenticate`: Copilot's only method runs `copilot login` in a terminal.

**Instructions.** Copilot has no system-prompt channel over ACP, so delivery is `first-message`: the bound Project agent's block, the thread identity line and the workspace notice go before the first prompt's text.

**Other session updates** (verified): Copilot sends `available_commands_update` up to six times per session, `config_option_update` with its mode, model and permission options, `session_info_update` with a title, and `usage_update` before each step. On a cancel with no reply text yet, and after a denied edit, it sends the message chunk "Info: Operation cancelled by user", which the transcript shows.

**Sessions.** Copilot's session modes (agent, plan, autopilot) are left at `agent`. In Ask to approve, a session whose `allow_all` config option is not `off` (a saved Allow All, say) gets `session/set_config_option` to `off` before the prompt, so Copilot keeps asking. The prompt goes out only once `session/new` or that reply shows `allow_all` at `off`. A missing option, a missing or non-string value, or a reply that still says `on` fails the run before the prompt: "Copilot did not confirm that it will ask before running tools, so Ask to approve can't start. Turn Allow All off in Copilot, or switch the thread to Act." Act leaves it alone.

**Commands.** Copilot starts each shell command in its own session and process group (verified by a reviewer on 1.0.129). Stop's group kill does not reach them. Copilot kills a foreground command when it answers `cancelled`, but a command it detached (`mode: "async", detach: true`) keeps running after the run, and so can a foreground command when the 5-second force kill ends Copilot first.

## Run lifecycle

1. With a `continuationId` the run fails before spawning: "Convoy can't reopen a Copilot session yet, so this thread can't take a follow-up. Start a new thread." The error keeps the continuation id. A fresh session never replaces a lost one silently.
2. Resolve the executable. Failure: "Copilot is not installed on this machine: …", marked as a launch failure. A Stop that lands meanwhile ends the run without spawning.
3. `initialize` with `protocolVersion: 1` and `clientCapabilities` `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`. Another protocol version fails the run with "Copilot speaks ACP protocol version N; Convoy needs version 1. Update Copilot."
4. `session/new` with `cwd` and `mcpServers: []`, then the `convoy/acp_session` chunk.
5. `session/prompt` with one text block. The run ends when the prompt answers.

The runner checks for Stop after every setup request, so a Stop during setup sends nothing more to Copilot, the prompt included.

**Stop and the next send.** A stopped turn's prompt is never resent with the next message, even when Copilot never reported a session ([cli-message-context.md](cli-message-context.md#stranded-tail-rule-os-1672)). Explicit Retry still resends it.

**Stop.** Open approval cards are cancelled with `abandoned: true` before the `session/cancel` notification, and Copilot gets `cancelled` for each. Copilot answers the prompt with `stopReason: "cancelled"` within a second (verified, during an approval and mid-reply). The runner SIGKILLs Copilot's process group 5 seconds after Stop if Copilot is still alive, and after every run. See [Commands](#github-copilot) for what that kill misses.

**Partial output.** Every end of a run closes the open text segment: the prompt answer, a failed prompt, the process dying. A stopped reply keeps the text streamed so far: with partial streaming, the delta rows already sent stay on a stopped message. The closing segment itself reaches Convex only while the run still holds its claim, which Stop has already taken, so the text not yet flushed is lost, as on every runtime (OS-3224). That tail has no fixed bound: the flush buffer waits 500 ms, and a slow or retried append delays it further. With `--buffered` the open segment is lost; segments closed before Stop (text before a tool call, say) were already sent and stay. Tool rows still open when the reply ends show as interrupted, from the existing settled-message handling in the web app, without the output Copilot had sent so far (see [Tool calls](#tool-calls)).

**Process death.** An exit before the prompt answers fails the run with the exit code or signal and the last 12 lines of stderr. An exit after it leaves the turn answered. On POSIX, Copilot's exit kills its process group, whether or not the pipes closed. A command in its own session that inherited Copilot's pipes can keep them open after that; 2 seconds after the exit the runner kills the group again, closes its own ends of the pipes and ends the run. The command itself keeps running (see [Commands](#github-copilot)).

**Stop and the generator.** However a run ends (Stop took the claim, the run failed, the claim check failed), the thread processor finishes the run's generator for every runtime, so its `finally` clears the watchdog and kills the agent.

**Idle watchdog.** No ACP traffic for 600 seconds stops the run as Stop does and fails it with "Copilot produced no output for 10 minutes and was terminated.", during setup as well as during the prompt. An open approval card re-arms the watchdog.

## Chunk contract

| Chunk type | Data |
|---|---|
| `convoy/acp_session` | `{ sessionId, agentVersion }`, after `session/new`. The continuation id comes from here |
| `session/update` | the notification params, with tool updates folded and bounded (below) |
| `convoy/acp_text`, `convoy/acp_reasoning` | `{ sessionId, text }`, the accumulated text of one segment |
| `convoy/acp_prompt_result` | `{ sessionId, stopReason, usage }` when the prompt answers |

- Message and thought chunks are deltas. They are forwarded only with partial streaming; the backend marks them ephemeral and the flush buffer merges consecutive chunks of one kind (`acpChunkStreamPolicy`).
- `usage_update` is forwarded and does not close a text segment.
- Not forwarded: `session_info_update`, `current_mode_update`, `config_option_update` and `available_commands_update`. Slash commands arrive in OS-3216.

### Tool calls

The runner merges each tool's patches by `toolCallId`, later fields replacing earlier ones, and sends two rows: a `tool_call` for the first event of an id, and one `tool_call_update` with the merged fields once the status is `completed` or `failed`. A first event that is already final sends both. Updates without a final status are folded in and not sent, so a stopped command's row has no output until OS-3215. Copilot sends partial output that way during a shell command, then the whole output with `completed` (verified). A later change to the input is not re-sent. Every string keeps its last 8,000 characters behind an `[N characters omitted]` line.

## Modes

| Thread mode | Permission requests |
|---|---|
| `agent`, labeled "Act" | answered by the runner: `allow_once`, else `allow_always`, else `cancelled` |
| `default`, labeled "Ask to approve" | shown as approval cards |

Act prefers the one-time option, so it leaves a standing rule in Copilot only when Copilot offers no one-time option. Any mode other than `default` runs as Act.

## Permissions

**What Copilot asks** (verified, Manual permissions, the default): before every shell command and every file edit. A file search and a grep in the workspace asked nothing. A command's options were `allow_once` ("Allow once"), `allow_always` ("Always allow") and `reject_once` ("Deny"); `echo hi > x.txt` came without `allow_always`. Option ids equal their kinds. The request's `toolCall` holds `toolCallId`, `title`, `kind`, `status: "pending"` and `rawInput`, with `command` for `execute` and `fileName`, `diff` and `locations` for `edit`. The `tool_call` itself arrives before the request, and its `rawInput` can differ: an edit's row carries the patch text while the request carries the diff.

**Card.** Each request becomes a `tool-approval` bridge request:

| Payload field | Value |
|---|---|
| `toolName` | `toolCall.title`, else its `kind` |
| `title` | "Copilot wants to run a command" (`execute`), "Copilot wants to edit a file" (`edit`), else "Copilot wants to use <toolName>" |
| `inputJson` | `rawInput`, plus `command` and `file_path` (the first location) for the card preview |
| `availableDecisions` | Copilot's options in its order, each `{ label }` with the option's `name` (its id when the name is empty) |

The card shows one button per option with Copilot's label, and nothing else: no Allow on a deny-only request. The answer is `{ decisionIndex }`, and the runner replies with that option's own id. An index outside the list, or any other answer, is `cancelled`, never a broader grant. An answer that lands after Stop or after the prompt ended is `cancelled` too.

A denied command or edit ends `failed` with `rawOutput.message` "The user rejected this tool call." and Copilot ends the turn (verified).

**Lifecycle.**

- Requests reach the bridge from the `session/prompt` until the prompt answers. One that arrives before or after is answered `cancelled`. The ACP client hands each request on only after the lines read with it are handled, so a request that follows the prompt's answer in the same read finds the prompt closed, in Act as well.
- When the prompt answers with requests still open, Copilot has withdrawn them. The runner cancels each with `abandoned: false`.
- When the run is stopped or the prompt fails, open requests are cancelled with `abandoned: true` and Copilot gets `cancelled`.
- In Ask to approve without an interaction bridge, every request is `cancelled`.
- The client answers `cancelled` to a malformed request (no `toolCallId`, an empty or repeated option id) and never shows it. A request with no options is `cancelled` too, since no card button could answer it.

## Event normalization

The generic table is in [cli-antigravity-runtime.md](cli-antigravity-runtime.md#event-normalization). Copilot's adapter changes two things. A finished tool's output is its text content blocks, else `rawOutput.content` when it is a string, empty included. A shell call or a search repeats its text in `rawOutput.content` and `detailedContent`; a read sends no blocks, and its `detailedContent` is a diff. A failed tool's error is `rawOutput.message`, then the text content, then "Tool failed.". The tool name is the call's `title` (the command line for a shell call), so rows render as generic titled rows until OS-3215.

## Not yet supported

- Continuing a thread (OS-3214).
- File, diff and terminal rows (OS-3215), plans and slash commands (OS-3216), models and effort (OS-3217), images (OS-3218), host file and terminal services (OS-3219), project MCP (OS-3220) and registry installation (OS-3221).
- Steering, isolated projects (the run fails as unsandboxable) and team environments (no organization key exists for Copilot, so team runs are refused).
