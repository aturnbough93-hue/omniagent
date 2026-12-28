# omniagent
Multi-agent control plane for orchestrating AI agents using their own provider credits

## Local development

From the repository root with Node.js 20 or later, run `npm run build` and `npm start`. Open `http://127.0.0.1:4173`. The dashboard listens only on loopback and rejects requests whose Host or Origin header is not `127.0.0.1` or `localhost` on its port, so other machines and other websites cannot reach the API. Run `npm run check` to check the server and web client for JavaScript syntax errors, and `npm test` to run the server tests.

CLI connections use Zsh on macOS and Linux. On Windows, install Git for Windows and add its `git.exe` to `PATH` so OmniAgent can locate Git Bash. Command templates use POSIX shell syntax on all platforms. For native Windows programs in custom templates, use `cygpath -w` when passing a Git Bash path as an argument. `OMNI_OUTPUT_FILE` already contains a native path.

## Local control commands

Type a command in the dashboard's Task prompt and choose Run. These commands are local and do not require a connected account or GitHub. The goal commands intentionally separate dispatch from verification.

| Command | Behavior |
| --- | --- |
| `/goal <objective>` | Record or find an open objective; if agents are selected and you confirm, dispatch its first bounded round. |
| `/goal list`, `/goal show <id>` | Inspect goals, linked rounds, and verification status. |
| `/goal resume <id> <next step>` | Select enabled agents and explicitly confirm one bounded round. Use new evidence to choose the next step. The goal remains open. |
| `/goal verify <id> <evidence>` | Confirm actual independent evidence as the operator after a completed round. Agent output alone is not proof. |
| `/goal cancel <id>` | Stop future rounds while retaining evidence; running rounds cannot be cancelled here. |
| `/flush` | Write the current local run/conversation and memory state to disk now. |
| `/memory` or `/mem` | List saved memory IDs. Use `add <text>`, `view <id>`, `edit <id> <text>` or `delete <id>` to manage them. |
| `/dream` | Consolidate exact duplicate explicit memories locally; preserve distinct and unreadable entries. |

Memory entries are encrypted with the existing machine key. Explicit memories are not automatically harvested from prompts, nor inserted into provider requests. The local key and state directory still need to be protected by the OS. Do not store credentials in goals, evidence or memories. No semantic AI consolidation or background paid agent loop is enabled; the operator chooses each bounded round (at most eight per goal) and verifies evidence. Interrupted rounds are not automatically replayed. Goal records refer to retained run history.

The local API is `POST /api/commands` with JSON `{"command":"/goal list"}`. For a round, include selected `connectionIds`, `confirmRun:true`, and optional existing mode/judge selection; for verification include `confirmVerification:true`. Never expose the loopback server publicly.

### Optional Grok CLI

OmniAgent also recognizes `grok` as an optional CLI connection. Install from the [official Grok Build site](https://x.ai/build), verify `grok --version`, and select CLI transport explicitly. The unified installer changes aliases such as `agent` and can create a `cursor-agent` link; do not overwrite another agent's tools. Use a dedicated installation directory and a separately authorized Grok account when appropriate. The default CLI command is `grok -p "$OMNI_PROMPT" --output-format plain`; no bypass flag, sign-in, provider request, or inference is performed by installing OmniAgent. Usage may consume provider credits.
