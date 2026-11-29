# omniagent
Multi-agent control plane for orchestrating AI agents using their own provider credits

## Local development

From the repository root with Node.js 20 or later, run `npm run build` and `npm start`. Open `http://127.0.0.1:4173`. The dashboard listens only on loopback and rejects requests whose Host or Origin header is not `127.0.0.1` or `localhost` on its port, so other machines and other websites cannot reach the API. Run `npm run check` to check the server and web client for JavaScript syntax errors, and `npm test` to run the server tests.

CLI connections use Zsh on macOS and Linux. On Windows, install Git for Windows and add its `git.exe` to `PATH` so OmniAgent can locate Git Bash. Command templates use POSIX shell syntax on all platforms. For native Windows programs in custom templates, use `cygpath -w` when passing a Git Bash path as an argument. `OMNI_OUTPUT_FILE` already contains a native path.
