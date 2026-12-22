# ACP runtime specification

This spec covers the shared Agent Client Protocol (ACP) runner and the agents that run on it. The transport is JSON-RPC 2.0 over newline-delimited stdio. Each run spawns its own agent process; a follow-up loads the thread's saved session ([Loading a session](#loading-a-session)). Antigravity predates this runner and keeps its own, described in [cli-antigravity-runtime.md](cli-antigravity-runtime.md).

Status: slices 1 to 6 of the epic OS-3211 (OS-3213 to OS-3218). GitHub Copilot CLI is the only agent. A thread runs in Act or Ask to approve mode on the model and reasoning effort picked in the composer ([Models and reasoning effort](#models-and-reasoning-effort)). It streams text, reasoning and tool rows (commands, file views and edits as rich rows), shows approval cards with Copilot's own choices and stops on Stop. Images go to Copilot as images ([Images](#images)). A follow-up loads the thread's saved Copilot session. The composer offers Copilot's own slash commands, and a standard ACP plan shows as the thread's plan ([Plans](#plans): Copilot 1.0.129 sends none). Until the batch's acceptance run, the web app offers Copilot only behind the Developer setting **Agents: GitHub Copilot** ([user-settings-developer-section.md](user-settings-developer-section.md#current-toggles)). The setting also keeps the browser from picking Copilot by default: a draft, the last-used agent or a source thread's agent (new thread in a group) falls back to the default agent. This covers the new-thread composer, the PR guide, a new parallel workflow step and an assignment auto-start. A runtime saved on an automation or a workflow step still runs, and the CLI, MCP and API accept Copilot threads without the setting. Host file and terminal services, project MCP and registry installation come in OS-3219 to OS-3221.

Facts marked **verified** come from traffic recorded on Copilot CLI 1.0.129 (signed in, Linux container, 2026-12-21).

## Scope

- Protocol code in `apps/cli/src/agent/runtimes/acp/`: the client (`client.ts`), the runner (`runner.ts`), permission handling (`interactions.ts`) and the stream policy and tool-string bounds (`streaming.ts`). Antigravity shares `client.ts` and `streaming.ts`.
- One folder per agent for what names it: `runtimes/githubCopilot/` holds Copilot's executable, environment, detection, model inventory and runtime definition. The inventory and the model selection over ACP config options are shared with Antigravity in `acp/models.ts`.
- Backend normalization in `apps/web/convex/cli/lib/runtimes/githubCopilot/`, over the generic mapping in `runtimes/acp/normalizeChunk.ts`. The model and effort catalog helpers in `runtimes/acp/models.ts` and `acp/effort.ts` are shared with Antigravity. The command list reader in `runtimes/acp/slashCommands.ts` is shared with Antigravity; each agent passes the commands it hides.
- Selector, icon and modes in `apps/web/lib/cli-runtime-ui/github-copilot.tsx`.

## GitHub Copilot

**Detection.** Executable: `CONVOY_COPILOT_EXECUTABLE`, then `copilot` on `PATH`. `copilot --version` prints `GitHub Copilot CLI 1.0.129.` (verified) and takes about 0.1 seconds. Output without `GitHub Copilot CLI <version>` is not advertised, since AWS Copilot also installs as `copilot`. The advertised row is `{ type: "github-copilot", version, models? }`, with `models` from the inventory ([Models and reasoning effort](#models-and-reasoning-effort)). Registration drops the row from a CLI older than 0.267.0 (`minAppVersion`), which would ignore the thread's model. Detection does not check sign-in; a signed-out run fails with the sign-in message. No minimum version is set: the runner checks the protocol version `initialize` returns instead.

**Spawn.** `copilot --acp` in the run's working directory, detached. Child environment: the CLI's env minus `CONVOY_API_KEY` and `COPILOT_ALLOW_ALL`, plus `CONVOY_THREAD_ID` and `CONVOY_THREAD_CONTEXT`. `COPILOT_ALLOW_ALL` is removed because Copilot's help says it lets tools run without asking, and Convoy answers every request itself (see [Permissions](#permissions)). Whether it applies over ACP is unverified: with it set, the session's `allow_all` option still read `off`. Auto-update is left on: `COPILOT_AUTO_UPDATE=false` makes Copilot run the version built into the binary rather than the one `--version` reported.

**What `initialize` returns** (verified): `protocolVersion: 1`, `agentInfo.version`, `loadSession: true`, `promptCapabilities.image: true`, `mcpCapabilities.http` and `sse`, `sessionCapabilities.close` and `list`, `_meta.steering.supported: true`, and one auth method `copilot-login`. Convoy uses `loadSession` and `promptCapabilities.image`, and none of the others yet.

**What `session/new` returns** (verified): `configOptions` with `mode`, `model` (category `model`), `allow_all` (category `permissions`) and, for a model with reasoning levels, `reasoning_effort` (category `thought_level`), plus the same models in a `models` field Convoy doesn't read.

**Sign-in.** Signed out, `session/new` fails with `-32000 Authentication required` (verified, with an empty `HOME`). The run fails with "GitHub Copilot is not signed in on this machine. Run `copilot login` in a terminal, then send the message again." Convoy never calls `authenticate`: Copilot's only method runs `copilot login` in a terminal.

**Instructions.** Copilot has no system-prompt channel over ACP, so delivery is `first-message`: the bound Project agent's block, the thread identity line and the workspace notice go before the first prompt's text.

**Other session updates** (verified): Copilot sends `available_commands_update` up to six times per session, `config_option_update` with its mode, model and permission options, `session_info_update` with a title, and `usage_update` before each step. On a cancel with no reply text yet, and after a denied edit, it sends the message chunk "Info: Operation cancelled by user", which the transcript shows.

**Sessions.** Copilot's session modes (agent, plan, autopilot) are left at `agent`. In Ask to approve, a session whose `allow_all` config option is not `off` (a saved Allow All, say) gets `session/set_config_option` to `off` before the prompt, so Copilot keeps asking. The check runs on a new and on a loaded session. The prompt goes out only once the reply to `session/new`, `session/load` or `session/set_config_option` shows `allow_all` at `off`, and so does the newest `config_option_update` read since that request, if one came. Copilot sends that full snapshot with the reply, in the same write (verified after `session/load`); a snapshot without `allow_all` counts as not `off`. A missing option, a missing or non-string value, or a reply or snapshot that still says `on` fails the run before the prompt: "Copilot did not confirm that it will ask before running tools, so Ask to approve can't start. Turn Allow All off in Copilot, or switch the thread to Act." Act leaves it alone.

**Commands.** Copilot starts each shell command in its own session and process group (verified by a reviewer on 1.0.129). Stop's group kill does not reach them. Copilot kills a foreground command when it answers `cancelled`, but a command it detached (`mode: "async", detach: true`) keeps running after the run, and so can a foreground command when the 5-second force kill ends Copilot first.

## Run lifecycle

1. Resolve the executable. Failure: "Copilot is not installed on this machine: …", marked as a launch failure. A Stop that lands meanwhile ends the run without spawning.
2. Spawn Copilot and `initialize` with `protocolVersion: 1` and `clientCapabilities` `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`. Another protocol version fails the run with "Copilot speaks ACP protocol version N; Convoy needs version 1. Update Copilot." A run with images fails here when `promptCapabilities.image` is not `true` ([Images](#images)).
3. A first run sends `session/new` with `cwd` and `mcpServers: []`. A follow-up (the run has a `continuationId`) sends `session/load` with that id, `cwd` and `mcpServers: []` ([Loading a session](#loading-a-session)).
4. Set the thread's model, then its reasoning effort ([Models and reasoning effort](#models-and-reasoning-effort)).
5. In Ask to approve, confirm `allow_all` is `off` ([Sessions](#github-copilot)).
6. If stdout's last read ended inside a line, wait for its newline, at most 2 seconds; the line reader holds that line until then, and it may be a newer snapshot or a permission request. A line still unfinished fails the run. Then the Ask check runs again, and nothing waits between it and the prompt's write.
7. `session/prompt` with the image blocks from [Images](#images), then one text block. The run ends when the prompt answers.
8. The `convoy/acp_session` chunk goes out once Copilot shows it works on the prompt: its first text, reasoning, tool or `plan` update, or the prompt's answer. Session metadata (`session_info_update`, `available_commands_update`, `config_option_update`, `current_mode_update`, `usage_update`) doesn't count.

A first run reports its new session only from step 8 on, in the chunk and in a failure. A run that fails before then (setup, a refused model, the Ask check, Copilot exiting as the prompt goes out) reports none, so the next message opens a fresh session with the agent instructions instead of loading one that never got them. A follow-up always reports its continuation id.

The runner checks for Stop after every setup request, so a Stop during setup sends nothing more to Copilot, the prompt included.

**Stop and the next send.** A stopped turn's prompt is never resent with the next message, even when Copilot never reported a session ([cli-message-context.md](cli-message-context.md#stranded-tail-rule-os-1672)). Explicit Retry still resends it. When the stopped run's session id reached Convex, the next message loads the session, which holds the stopped prompt but none of the reply streamed before Stop (verified by a reviewer on 1.0.129: 122 characters streamed, none replayed). The transcript shows that partial reply; Copilot doesn't remember it. Otherwise (a Stop during setup, or on a first run before its session chunk was saved) the stopped input is left out: the next message loads the previous session, if there is one, or starts fresh.

**Stop.** Open approval cards are cancelled with `abandoned: true` before the `session/cancel` notification, and Copilot gets `cancelled` for each. Copilot answers the prompt with `stopReason: "cancelled"` within a second (verified, during an approval and mid-reply). The runner SIGKILLs Copilot's process group 5 seconds after Stop if Copilot is still alive, and when the run ends. See [Commands](#github-copilot) for what that kill misses.

**Partial output.** Every end of a run closes the open text segment: the prompt answer, a failed prompt, the process dying. A stopped reply keeps the text streamed so far: with partial streaming, the delta rows already sent stay on a stopped message. The closing segment itself reaches Convex only while the run still holds its claim, which Stop has already taken, so the text not yet flushed is lost, as on every runtime (OS-3224). That tail has no fixed bound: the flush buffer waits 500 ms, and a slow or retried append delays it further. With `--buffered` the open segment is lost; segments closed before Stop (text before a tool call, say) were already sent and stay. A tool still open when the run ends gets a final `failed` row with the output Copilot had sent so far ([Tool calls](#tool-calls)). After Stop that row is lost with the text tail (OS-3224), and the web app shows the open row as interrupted, without that output.

**Process death.** An exit before the prompt answers fails the run with the exit code or signal and the last 12 lines of stderr. An exit after it leaves the turn answered. On POSIX, Copilot's exit kills its process group, whether or not the pipes closed. A command in its own session that inherited Copilot's pipes can keep them open after that; 2 seconds after the exit the runner kills the group again, closes its own ends of the pipes and ends the run. The command itself keeps running (see [Commands](#github-copilot)).

**Stop and the generator.** However a run ends (Stop took the claim, the run failed, the claim check failed), the thread processor finishes the run's generator for every runtime, so its `finally` clears the watchdog and kills the agent.

**Idle watchdog.** No ACP traffic for 600 seconds stops the run as Stop does and fails it with "Copilot produced no output for 10 minutes and was terminated.", during setup as well as during the prompt. An open approval card re-arms the watchdog.

## Loading a session

Copilot answers `session/load` after it replays the session's history as `session/update` notifications: `session_info_update`, `user_message_chunk`, `agent_message_chunk` and tool calls (verified). The runner forwards updates only once it sends `session/prompt`, so the replay never reaches the transcript. A `config_option_update` and an `available_commands_update` come after the answer (verified). The config update isn't forwarded; the command list is current state, so it goes out with the prompt ([Chunk contract](#chunk-contract)). A history update Copilot sent after the prompt went out would show as new content; none has been seen. Loading works from another working directory (verified), so a thread whose worktree moved still continues. Agent instructions go only before a new session's first prompt; a loaded session already holds them.

Measured on 1.0.129: a follow-up that loads its session answers in about 4.5 seconds, against 1.5 seconds on a process kept alive. Convoy doesn't keep idle processes: each idle Copilot holds about 280 MB, and a kept process would keep the first run's environment (its signed thread context, for one) for every later turn.

A follow-up never opens a fresh session in place of a lost one. Each failure keeps the continuation id, so the next message fails the same way:

| Case | Message |
|---|---|
| `initialize` lacks `loadSession: true` | "Copilot on this machine can't reopen a saved session, so this thread can't continue here. Start a new thread to continue." |
| `session/load` answers `-32002` (verified for an unknown id: "Resource not found: Session … not found") | "Copilot no longer has this thread's session, so it can't continue the conversation. Start a new thread to continue." |
| `session/load` answers `-32000` | The sign-in message |

A `-32002` from `session/new` keeps Copilot's own message.

## Chunk contract

| Chunk type | Data |
|---|---|
| `convoy/acp_session` | `{ sessionId, agentVersion }`, for a new or a loaded session, once Copilot works on the prompt (lifecycle step 8). The continuation id comes from here |
| `session/update` | the notification params, with tool updates folded and bounded (below) |
| `convoy/acp_text`, `convoy/acp_reasoning` | `{ sessionId, text }`, the accumulated text of one segment |
| `convoy/acp_prompt_result` | `{ sessionId, stopReason, usage }` when the prompt answers |

- Message and thought chunks are deltas. They are forwarded only with partial streaming; the backend marks them ephemeral and the flush buffer merges consecutive chunks of one kind (`acpChunkStreamPolicy`).
- `usage_update` and `plan` are forwarded and do not close a text segment. A `plan` counts as turn output for lifecycle step 8.
- `available_commands_update` is forwarded once per change in a run, as a `session/update` chunk. One read during setup, the replay of a load included, goes out when the prompt does, and the copies Copilot repeats with the same list are dropped ([Slash commands](#slash-commands)).
- Not forwarded: `session_info_update`, `current_mode_update` and `config_option_update`.

### Tool calls

The runner merges each tool's patches by `toolCallId`, later fields replacing earlier ones, and sends two rows: a `tool_call` for the first event of an id, and one `tool_call_update` with the merged fields once the status is `completed` or `failed`. A first event that is already final sends both. Updates without a final status are folded in and not sent: Copilot sends a command's output so far that way, then the whole output with `completed` (verified). Once an id's final row is out, every later event for it (a late patch, a repeated final event) is dropped, since the web app would show it as a second row. A dropped event doesn't close the open text segment. A later change to the input (a command replaced before it finished, say) is not re-sent either: the web composer takes a row's name and input from its first event, and a second one would add a row. Copilot hasn't been seen changing a call's input.

When the run ends with tools still open (the prompt answered, failed or Copilot died), each gets a `tool_call_update` with its merged fields, `status: "failed"` and `rawOutput.message` "Copilot ended the turn before this finished.", so a command keeps the output it had produced. These rows go before `convoy/acp_prompt_result`. Nothing is forwarded once the prompt's answer line is read: the JSON-RPC layer reports the answer as it reads the line, before the lines read after it in the same chunk. So a completion or text Copilot sends after its answer is dropped, whether it comes in the same read or a later one. On a failed run, the thread processor's flush buffer keeps only the append already in flight, so of several settled rows only the first may reach Convex. OS-3224 drains that buffer before marking the run failed.

Every string is clipped to 8,000 characters behind an `[N characters omitted]` line. An `execute` call keeps the end, its newest output, with the marker first. Any other tool keeps the start, with the marker last: a patch keeps its `diff --git` headers and a view its first lines, so the view's line numbers stay right.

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

- Requests reach the bridge from the `session/prompt` until the prompt answers. One that arrives before or after is answered `cancelled`. The ACP client hands each request on only after the lines read with it are handled, so a request that follows the prompt's answer in the same read finds the prompt closed, in Act as well. Whether the prompt was out is judged when the request's line is read, and setup finishes a line already begun before the prompt goes out (lifecycle step 5). A request read during setup (with the `session/load` answer, before or after it, or split from it) is `cancelled`.
- When the prompt answers with requests still open, Copilot has withdrawn them. The runner cancels each with `abandoned: false`.
- When the run is stopped or the prompt fails, open requests are cancelled with `abandoned: true` and Copilot gets `cancelled`.
- In Ask to approve without an interaction bridge, every request is `cancelled`.
- The client answers `cancelled` to a malformed request (no `toolCallId`, an empty or repeated option id) and never shows it. A request with no options is `cancelled` too, since no card button could answer it.

## Event normalization

The generic table is in [cli-antigravity-runtime.md](cli-antigravity-runtime.md#event-normalization). Copilot's adapter (`githubCopilot/normalizeChunk.ts`) maps three kinds of tool onto the thread's rich rows, using only what the merged update holds. The shapes below are verified on 1.0.129 with the `auto` model, the only one this account offered.

| Copilot tool | Detected by | Row | Input | Result |
|---|---|---|---|---|
| Shell command | `kind: "execute"` and `rawInput.command` | `Bash` | `{ command, description }` from `rawInput` | `{ stdout }`: the text content, else `rawOutput.content`, without Copilot's closing `<shellId: N completed with exit code X>` line |
| File view | `kind: "read"`, `rawInput.path` and no `rawInput.pattern` | `Read` | `{ file_path }`, plus `offset` and `limit` from `view_range: [start, end]` (`end` -1 means to the end, so no `limit`) | `{ file: { filePath, content, startLine } }` from `rawOutput.content`, the file's text without line numbers. The structured form is shown as is: a plain string would lose a TSV's leading numbers to the viewer's line-number stripping. Empty text is `""` |
| Edit (`apply_patch`, adds, deletes, several files) | `kind: "edit"` | `Apply changes` | `{ changes: [] }`: the call's `rawInput` is Copilot's own patch text, which names files but has no line numbers | `{ changes: [{ path, diff }] }`, one per `diff` content block, below |

- **Command errors.** A command whose exit code is not 0 is an error row: "Command exited with code N." and its output. The exit code comes from the `shell_exit` entry of `rawOutput.contents`, else the closing line. Only Copilot's completion line is stripped and read: `<shellId: N completed with exit code X>`, or `<detached command with shellId: N completed with exit code X>`. A failed command shows `rawOutput.message` ("The user rejected this tool call.", or the runner's reason when it settled the row), else "Command did not finish.", then its output so far.
- **Background commands** (verified). A command run with `mode: "async"` completes at once with the output `<command started in detached background with shellId: 0>`. Its output comes later from a `read` titled "Reading shell output" (`rawInput` `{ shellId, delay }`, no path). That is a titled row with Copilot's whole text, its completion line and exit code included, even on a non-zero exit: an error row would show only the tooltip's last lines. Its text is clipped like a view's, keeping the start.
- **View text.** To the end of the file (no `limit`), or in a closed range that stops short of its `limit` (EOF came first), one trailing newline is dropped, since it ends the last line. A filled closed range keeps it: `aaa\n` for `[1, 2]` is `aaa` and a blank line 2. An empty file or a view of blank lines comes back as Copilot's synthetic patch in both `content` and `detailedContent` (reported by a reviewer on 1.0.129); the view's text is then taken from the patch's hunk lines. A view counts as clipped only when the text before its last `[N characters omitted]` line is exactly 8,000 characters, the runner's cut, so a file that ends in such a line is shown as is. A clipped view shows whole lines only: the marker line goes, and so does a line the cut left partial, so the gutter and the title count file lines. A first line longer than the cut keeps its first 8,000 characters. A clipped view always gets a `startLine` (1 for a whole-file view), so the row's title shows the range it holds ("lines 1–112"); the row has no other notice.
- **Refused views.** A whole-file view of a large file can come back `completed` with a notice ("File too large to read at once…") in place of the text, reported by a reviewer on 1.0.129. A view whose `detailedContent` is not a `diff --git` patch is an error row with that notice. On 1.0.129 Copilot usually sets `forceReadLargeFiles` itself and reads the file (verified on a 24 KB file).
- **Edit diffs.** Each `diff` content block names a file by absolute `path` and holds old and new text: the whole file, or only the changed lines and their context (reviewer, 1.0.129). The row shows the file's section of `rawOutput.detailedContent`, Copilot's git patch of the edit, from its first `@@` hunk on. A section belongs to a file when its header ends in exactly ` b/<path>` or is `diff --git a/<path> b/dev/null` (a delete), with the leading `/` dropped from the path, so `file` never takes the section of `file copy`. When the header's `a/` side names another path, the file was moved (`*** Move to:`, reviewer on 1.0.129): the change is `{ path: <source>, kind: { type: "update", move_path: <path> } }`, the form the row reads a move from. A single moved file is titled with its source name, as for Codex. An add's or delete's section has a `copilot:whole-file-v1` line above the hunk, which the cut drops.

  A diff is kept only when it is whole: each hunk holds exactly the lines its `@@ -a,b +c,d @@` header counts, each line starting with `+`, `-` or a space, and only blank lines follow. A patch cut by the runner's bound, or by Copilot itself (it can end `detailedContent` with a `[Truncated` notice after saving the full output to a file, reviewer on 1.0.129), fails that check. A file whose section is missing or not whole is still listed, with an empty diff: the row names it and shows "No diff to show." and its lines aren't counted. No diff is rebuilt from the old and new texts. Copilot's summary in `rawOutput.content` ("Modified 7 file(s): /a, /b, …") is read only when the files it counts outnumber the listed changes, since a truncated edit can send fewer blocks than files. It then adds each path it names that no change did. A path may hold ", ": a one-file list is one path, and a longer list that doesn't split into its count adds nothing. With no file at all, the row is the titled `Apply changes` row, and a failed edit shows its message.
- **Everything else** stays a titled row: the name is the call's `title` ("Searching for 'add'", "Finding files matching *.js"), and the output is its text content, else `rawOutput.content` when it is a string, empty included. A failed tool's error is `rawOutput.message`, then the text content, then "Tool failed.". A file search (grep, glob) is not mapped: a glob arrives as `kind: "read"` with a `pattern` and a directory location, and a grep as `kind: "other"`, so neither can be told apart from a view without guessing.
- A view of a directory has the same shape as a file view and shows as a `Read` row listing its entries.
- A view or edit the runner settled shows its reason, "Copilot ended the turn before this finished."
- Paths are matched as Linux and macOS write them. A Windows path's section is not matched, so the file shows with no diff (unverified).

Rows are built from the stored chunks each time, so a reload shows the same rows.

## Models and reasoning effort

**What Copilot offers (verified on 1.0.129).** The `model` option lists the models the account and its providers offer; Convoy's test account offers only `auto` ("Auto", listed twice). A BYOK provider adds models with ids `<provider name>/<model>` (`Fake/llama3` from a `providers.json` provider named `Fake`). When a BYOK provider's catalog request fails (its server is down), the reply to `session/new` lacks the `model` option, and a `config_option_update` brings it, without that provider's models, about a second later. With the provider up, the reply carries the list, after waiting for the provider if it is slow (reviewer: `/models` delayed 3 and 8 seconds). Signed in with a `providers.json` provider, a new session reports the provider's model as current but sends its first prompt to GitHub, which answers "400 The requested model is not supported", until the model is selected explicitly (reviewer on 1.0.129). `reasoning_effort` (category `thought_level`) appears only for the selected model, and only when the model supports it: `low`, `medium`, `high`, `xhigh` for a `gpt-5.4` provider model; none for `auto` or a model the provider reports no reasoning for. `session/set_config_option` with an id the session doesn't list fails with -32602 `Invalid modelId '<id>': not one of this session's models.`, and an effort on a model without one with -32602 `This model does not support reasoning_effort configuration.` A listed model can still fail to select: `auto` under an environment-variable BYOK provider answers -32603 "Auto is unavailable for this account; choose a concrete model". Copilot sends the selected level to the provider as `reasoning_effort` (verified against a fake OpenAI-compatible provider), so it is the same setting Convoy's effort names.

**Inventory.** After the version check, detection spawns `copilot --acp` in a new temp directory, opens one session, reads the `model` option (from the reply, else from a snapshot within 5 seconds) and selects each model once, the current one too, to read its `thought_level` choices. A model Copilot refuses to select (an error reply), or whose reply reports another model as current, is left out; when that is the current model, it stays the inventory's default, so a Default run fails with Copilot's reason. Any other failure, Copilot exiting or its pipe closing, fails the inventory, so a cut-short list is never stored. Duplicate values (the two `auto` entries) count once, and at most 150 distinct values are tried. Then Copilot's process group is killed, the temp directory deleted and the session's folder `$COPILOT_HOME/session-state/<id>` (default `~/.copilot`) removed. When `session/new` failed, so there is no id, the folders whose `workspace.yaml` has `cwd:` set to the temp directory are removed instead: Copilot makes the folder before it fails. Only folders that appeared during the probe are read, so a long session history isn't scanned on every failed reconnect. An unused session isn't listed by `session/list` (verified). A process that inherited Copilot's pipes can't hold the inventory past 2 seconds after Copilot exits: then the client closes and a pending request fails. The inventory took 0.2 to 0.9 seconds on 1.0.129. The shared code is `runAcpInventory` and `collectAcpModels` in `acp/models.ts`; Antigravity's inventory runs on it too.

- Each model is reported as `{ slug, name, variants? }`, the Antigravity shape, capped at 150.
- Budget 20 seconds, fail soft: signed out, no model option or past the budget, the runtime registers without `models`, so the stored catalog is left alone.
- **Cache.** A successful inventory is kept in the CLI process for 10 minutes, keyed by the executable and version, so a reconnect inside that window reuses it and spawns nothing beyond `copilot --version`. Concurrent reads share one inventory. A failure isn't cached. The key doesn't cover the account or `providers.json`, so a `copilot login` or a new provider shows after the window, or at once after restarting `convoy connect`.

**Storage and options.** The catalog goes to `cliRuntimeCatalogs` like Antigravity's ([cli-thread-model-selection.md](cli-thread-model-selection.md#github-copilot-dynamic-models)). The composer offers `default` and each advertised model, and for a model with levels, Default plus its levels ([cli-thread-effort-selection.md](cli-thread-effort-selection.md)). `xhigh` is labeled "Extra high". A name two models share (two providers' `llama3`), or a model named "Default", is labeled with the id too: "llama3 (One/llama3)", "Default (Fake/Default)". An advertised id `default` (a provider model of that name) or one the stored-id rule rejects is dropped when the catalog is registered, so neither the composer nor MCP's `list_cli_profiles` offers it: it couldn't be stored as itself. The Default model accepts only the Default effort: the composer falls back to it, a strict MCP send with a level is rejected, and dispatch never sends one.

**Run.** After `session/new` or `session/load`, the model goes out with `session/set_config_option` on the option of category `model`, then the effort on the option of category `thought_level` unless it is already current. The runner checks for Stop after each write, so a Stop between them sends no effort; a Stop while the inventory is read for a Default follow-up stops the run at once, and the shared read goes on to fill the cache. Default always means the model a new session gets, selected explicitly:

| Thread | New session | Loaded session |
|---|---|---|
| A model | that model | that model |
| `default` model | the model the reply reports as current (selecting it routes a BYOK default to its provider, see above) | the inventory's model, read again past the cache window (Copilot keeps a loaded session's last model, verified) |
| An effort | that level; the run fails when the model doesn't offer it | the same |
| `default` effort | nothing: Copilot sets the model's own level | the level the inventory read for that model (Copilot keeps the last level too, verified) |

A new session whose reply lacks the `model` option (a provider down, above) on Default sets nothing. A loaded session uses the last successful inventory when a new read fails. With none since the CLI started, a follow-up on the Default model fails before the prompt: "Copilot didn't report its default model on this machine, so a follow-up on Default can't run. Pick a model in the composer, or check that Copilot is signed in (`copilot login`)." On an explicit model with the Default effort, the session then keeps its last level, as it does when the inventory's level isn't one the model now offers.

A refusal fails the run before the prompt with Copilot's reason: "Copilot can't run the model "Fake/gone": Invalid modelId 'Fake/gone': not one of this session's models. Pick another model in the composer." On Default it reads "its default model". A refused level reads "Copilot can't use the reasoning effort "high" on "gpt-5.4": … Pick another level in the composer." A level the model doesn't offer fails the same way before any write. Dispatch passes a chosen level on a chosen model even when the catalog lacks it (an MCP send, a catalog that changed after the message), so the run fails here rather than on another level, with "it offers low, medium, high, xhigh." or "it offers no levels." as the reason. A reply to either write that reports another model or level than the one selected fails too. Convoy never falls back to another model. A first run reports no session, so the next message starts fresh; a follow-up keeps its continuation.

**Verified end to end on 1.0.129** through the runner, with BYOK providers on a fake OpenAI-compatible server that logged each request: a thread on `Fake/llama3`, a follow-up on `Fake/claude-sonnet-4` and a follow-up on Default each reached the provider with that model (Default as `Fake/gpt-5.4`, the fresh session's); `gpt-5.4` at `high` sent `reasoning_effort: "high"`, and a Default follow-up sent `medium`. The signed-in account ran on `auto`. Not verified: a GitHub-hosted model other than `auto`, and a hosted model's levels, since the test account offers neither.

## Images

Copilot advertises `promptCapabilities.image` (verified). `image/png`, `image/jpeg`, `image/gif` and `image/webp` attachments go to `session/prompt` as `{ type: "image", data: <base64>, mimeType }` blocks ahead of the prompt text, each after a text block naming its message and file: `user-message-1 attachment: "red.png" (image/png)`. An inlined image stays out of the prompt's path list. The envelope is `prepareAcpRunExecution` in `runtimes/message-format.ts`, shared with Antigravity, so the limits are the same: an image over 10 MiB, or one that would take the run's images over 50 MiB in total, stays a path reference.

Verified on 1.0.129 (2026-12-22), with a blue circle on white: the model described a PNG, JPEG, GIF and WebP correctly, and a noisy 32 MB PNG too. A BMP or SVG block got `end_turn` and a reply saying the image wasn't readable: Copilot drops those types without an error. So they stay path references, like every other attachment. Copilot opens a path itself: given a PNG's path, it called its `view` tool and described it. A follow-up that loads the session still knew the image's color. The load replays the image prompt as history, which the runner drops ([Loading a session](#loading-a-session)).

**An agent that doesn't take images.** When `initialize` doesn't return `promptCapabilities.image: true` and the run has image blocks, the run fails before `session/new`: "Copilot on this machine doesn't accept images, so it would not see the ones attached to this message. Update Copilot, or send the message without images." Sending the text alone would drop the images without a word, since the prompt text no longer lists them. The stranded-tail scan treats that failure as history (`COPILOT_IMAGES_UNSUPPORTED_REASON`, the same text on both sides), so a later send doesn't carry the refused images again ([cli-message-context.md](cli-message-context.md#stranded-tail-rule-os-1672)); Retry still resends them. Tested with a fixture; Copilot 1.0.129 always advertises images.

An inline image the CLI can't read (permissions, a deleted cache file) stays a path reference instead of failing the run's preparation, so Copilot reports the file it couldn't open.

## Plans

A standard ACP `plan` update (`entries` of `{ content, priority, status }`, the whole list each time) becomes the thread's plan: `plan-progress` with one step per entry whose `content` is not blank, `in_progress` as `in-progress`, and any status other than `pending`, `in_progress` or `completed` as `pending`. `priority` is not shown. An update with no usable entry stays silent metadata. The shared fold stores the plan on the thread and skips an unchanged one ([cli-thread-plan-progress.md](cli-thread-plan-progress.md)). Only Copilot opts in (`normalizeAcpChunk(…, { plans: true })`). Antigravity keeps `plan` silent: agy's plan updates have not been captured, and its spec maps them to metadata.

**Copilot sends no `plan` (verified on 1.0.129, 2026-12-21).** Three runs sent none: a three-step task in agent mode, the same in Copilot's plan mode (`session/set_mode` to `https://agentclientprotocol.com/protocol/session-modes#plan`), and a prompt asking it to track the steps in its todo tool. Copilot tracks steps in other ways: `session_artifacts` writes of a `checkpoint.md`, SQL through a tool titled after the step (`CREATE TABLE task_plan …`, `UPDATE task_plan SET status = 'completed' …`), and, in plan mode, an `apply_patch` of a `plan.md` in its session folder. Its internal API reads a `todos` table (`plan.readSqlTodos` in its `api.schema.json`), but ACP doesn't expose it. Convoy doesn't parse any of these: the table and column names are whatever the model writes. So a Copilot thread shows no plan until Copilot sends the standard update. The mapping is tested with a fixture.

## Slash commands

**What Copilot sends (verified on 1.0.129).** `available_commands_update` with `availableCommands` of `{ name, description, input: { hint } }`, before the `session/new` answer and up to six more times before the turn's first output, each the same list. 1.0.129 listed 36 built-ins (`compact`, `review`, `context`, `usage`, `init`, `rename`, `skills`, …). A workspace's skills join the list: a skill in `<cwd>/.github/skills/hello-ws/` added `hello-ws`, and a run in another directory didn't list it.

**Size.** The runner sends the list as one chunk. One past the 100,000-character chunk budget goes out with names only (`commandListData`), since the scrubber would cut the JSON and the stored list would stay stale. If the names alone are still past it, the list keeps the first names that fit and drops the rest: Copilot lists its built-ins first and a workspace's skills after them.

**Discovery.** At chunk append the backend reads the batch's last list into the `cliRuntimeFacts` row for the thread's profile, runtime and path, with `input.hint` as the argument hint (`githubCopilot/slashCommands.ts`). So each workspace keeps its own list, and a path with none yet falls back to a sibling's until its first run reports ([cli-runtime-commands.md](cli-runtime-commands.md#discovery-runtime-facts-channel)). Nothing is offered before discovery.

**What runs (verified on 1.0.129).** A command that is the whole prompt runs as Copilot's own command. Captured: `context`, `usage`, `compact`, `rename`, `review`, `session`, `env`, `mcp`, `skills`, `plugin`, `memory`, `list-dirs`, `index`, `init`, `reset-allowed-tools`, `blame`, `chronicle` (bare and `tips`), `subconscious` (bare and `run`), `security-review`, `rubber-duck` and `research`. The last two ended in Copilot's "400 The requested model is not supported" from a subagent on the test account, shown as its reply text. `security-review` ran its tools and ended with no text. Skills come from the workspace and are not checked one by one.

**Hidden commands.** These are left out of the list, because a thread can't run them as Copilot means them. Recheck the table when the tested Copilot version changes:

| Command | Why |
|---|---|
| `model` | "The model-picker dialog is only available in the interactive CLI." (verified). The composer's model picker sets the model |
| `autopilot`, `plan` | Switch Copilot's session mode (`/autopilot` sent `current_mode_update`, verified); Convoy keeps `agent` |
| `allow-all`, `permissions` | Change the approval policy Act and Ask to approve set |
| `cwd`, `add-dir`, `remove-dir` | Change the session's directories, which the next run's `session/load` resets (`add-dir`, reviewer on 1.0.129). `--save` changes file access for the repository. A `/cwd` to another directory sent that directory's command list, which Convex would store under the thread's path (reviewer) |
| `sandbox` | Turns sandboxing on or off "for all sessions" (verified) |
| `reset-allowed-tools` | Clears saved approvals for the location, "including extension launches approved for every repository or a parent folder" (verified), with no approval card |
| `memory`, `mcp`, `skills`, `plugin` | Their subcommands change settings for every session: memory on or off, MCP servers enabled or disabled, skills and plugins added or removed. `/env` still shows MCP servers, skills and plugins |
| `index` | Can request GitHub indexing of the repository |
| `share`, `remote` | Publish the session outside the machine |
| `login`, `logout` | Sign-in belongs to the machine, not the thread. Not listed by 1.0.129; hidden in case a later version lists them |
| `every`, `after`, `fleet` | Schedule prompts or start work in a process that exits when the run ends. A bare `/fleet` replied with nothing (verified) |
| `escalate` | "/escalate is disabled; enable the ESCALATE_COMMAND feature flag to use it." (verified), yet the turn ends `end_turn` |

The list is `hiddenRuntimeCommands` on the backend runtime definition. Besides filtering the stored list, `requireRuntimeCommandRunner` refuses a runtime-command message that names one, case-insensitively (the stored list drops them case-insensitively too, so a skill named `Logout` is neither offered nor run), with `RUNTIME_COMMAND_HIDDEN`. That covers `send`, the edit path and thread creation, so MCP and API callers can't run one either. Typed as prose, a hidden command goes inside the run envelope, and Copilot doesn't run it. A raw `/autopilot` that did reach Copilot left the session in autopilot for later runs (reviewer on 1.0.129); nothing in Convoy resets the mode.

**Execution.** A solo runtime command message is sent raw, as the whole prompt text, with no run envelope, instructions or workspace notice (`rawRuntimeCommand`). Two text blocks don't work: with the command first and the instructions second, Copilot's model answered "Renamed to **Foo**." in place of the command's own "Session renamed to: Foo" (verified). So a command needs a session that already holds the instructions:

- A thread can't open on a command: Copilot has no `supportsFirstMessageRuntimeCommand`, so `createThreadCore` rejects it ([cli-runtime-commands.md](cli-runtime-commands.md#agent-callers-mcp)).
- A command in a thread whose earlier runs reported no session (a setup that failed, a Stop before the first output) fails before Copilot starts: "Copilot runs slash commands only after the thread's first reply. Send an ordinary message first, then the command." The stranded-tail scan treats that failure as history, as it does a Stop (`COPILOT_COMMAND_NEEDS_SESSION_REASON`, the same text on both sides). Without that, the refused command would run again ahead of the ordinary message sent to recover, and fail again. The next ordinary message opens the session with the instructions.

A command's output is Copilot's message text ("Compacted conversation history and removed 1 message and 0 tokens."), shown as a normal reply. `/compact` has no compaction row.

## Not yet supported

- Host file and terminal services (OS-3219), project MCP (OS-3220) and registry installation (OS-3221).
- Steering, isolated projects (the run fails as unsandboxable) and team environments (no organization key exists for Copilot, so team runs are refused).
