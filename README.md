# omniagent
Multi-agent control plane for orchestrating AI agents using their own provider credits

## Local development

From the repository root with Node.js 20 or later, run `npm run build` and `npm start`. Open `http://127.0.0.1:4173`. The dashboard listens only on loopback and rejects requests whose Host or Origin header is not `127.0.0.1` or `localhost` on its port, so other machines and other websites cannot reach the API. Run `npm run check` to check the server and web client for JavaScript syntax errors, and `npm test` to run the server tests.

CLI connections use Zsh on macOS and Linux. On Windows, install Git for Windows and add its `git.exe` to `PATH` so OmniAgent can locate Git Bash. Command templates use POSIX shell syntax on all platforms. For native Windows programs in custom templates, use `cygpath -w` when passing a Git Bash path as an argument. `OMNI_OUTPUT_FILE` already contains a native path.

## PourSTL Bartender AI inference seam (isolated, not deployed)

Andrew's Bartender AI customer interface lives in PourSTL; OmniAgent owns the
isolated inference policy. `src/bartender-inference.mjs` is a dependency-free,
Worker-portable ESM module. It does not use the existing coding/admin server,
listen on a port, connect to a provider, or log prompts. Import only this
module into a dedicated inference adapter; **never** expose the coding agent
APIs or send customer prompts through the admin orchestration runtime.

`createBartenderInference({authorize,reserve,primary,fallback,allowFallback,timeoutMs})`
returns `infer({question,conversationId}, trustedContext)`. Request keys are
exactly those two strings; question max 2,000 UTF-16 units/8 KiB; UUIDv4 is
random/nonidentifying and is not forwarded to a provider. Gateway must enforce
raw JSON body limit and authenticate before invoking this module. Gateway
provides an opaque, trusted, authenticated context; no context from customer
JSON. `authorize` must complete authentication, rate/abuse and idempotency
checks and return literal true; `reserve` must perform a durable atomic
per-actor and global budget reservation before each provider attempt and return
literal true only if allowed. Reservation dimension includes full system and
question UTF-8 bytes plus output cap; adapter must account for conservative
provider-specific overhead and rates, not treat bytes as exact tokens. Timed
out/ambiguous reservations are never refunded by this module. Unknown budget,
missing, failed or denied authorization/reservation means no inference.
No persistent budget, rate limiter, service authentication or idempotency
implementation is provided here; those are mandatory deployment gates.

Primary and optional fallback are trusted server-selected capabilities with
fixed distinct IDs and a text-only `call({system,question,maxOutputTokens,signal})`
function, accepting the abort signal and returning `{status:'ok',text:string}`,
`{status:'unavailable'}`, or `{status:'denied'}`. One fallback attempt only
when explicitly enabled and primary explicitly unavailable, independently
reserved. No fallback on denial, timeout, malformed result, or thrown error.
One bounded overall deadline including auth/reservation and both attempts;
adapter must honor abort and no hidden SDK retries. Responses are plain text
not trusted HTML/Markdown. Success `{ok:true,answer,source:'omniagent'}` only
after actual bounded nonempty text; failure `{ok:false,code}` with stable
non-sensitive code. Client uses deterministic local assistant on failure;
never claim model-backed AI from mocks. Adapter must disable raw prompt/answer
tracing, verify provider retention, use existing approved free allowance and
keep credentials out of clients. No actual provider/hosting integration,
claims of deployment, real quota, or live UI tests are included.

Run synthetic isolated tests: `node --test test/bartender-inference.test.mjs`.
