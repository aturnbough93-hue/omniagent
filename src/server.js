const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { createCommands } = require('./commands');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DATA_DIR = process.env.OMNIAGENT_DATA_DIR || path.join(process.env.HOME || ROOT, '.omniagent');
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const KEY_FILE = path.join(DATA_DIR, 'secret.key');
const PORT = Number(process.env.PORT || 4173);
const IS_WINDOWS = process.platform === 'win32';
const WINDOWS_SYSTEM_DIR = IS_WINDOWS ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : null;
const LISTEN_HOST = '127.0.0.1';

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadKey() {
  if (!fs.existsSync(KEY_FILE)) {
    fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
}
const MACHINE_KEY = loadKey();

function encryptSecret(value) {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MACHINE_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') };
}

function decryptSecret(payload) {
  if (!payload) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', MACHINE_KEY, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

const emptyState = { connections: [], runs: [], activity: [], repoScans: [], missions: [], integrations: {}, settings: {}, goals: [], memories: [] };
function loadState() {
  try {
    return { ...emptyState, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
  } catch {
    return structuredClone(emptyState);
  }
}
let state = loadState();
function saveState() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, DATA_FILE);
}

// Interrupted goal rounds are never silently replayed after restart.
let interruptedGoals = false;
for (const run of state.runs) {
  if (run.goalId && ['queued', 'running'].includes(run.status)) {
    run.status = 'interrupted'; run.completedAt = new Date().toISOString(); interruptedGoals = true;
  }
}
if (interruptedGoals) saveState();
const commands = createCommands({ state, save: saveState, start: startOrchestration, id, now, encrypt: encryptSecret, decrypt: decryptSecret });

function id(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}
function now() { return new Date().toISOString(); }
function logActivity(type, message, meta = {}) {
  state.activity.unshift({ id: id('evt'), at: now(), type, message, meta });
  state.activity = state.activity.slice(0, 300);
  saveState();
}

const providers = [
  {
    id: 'openai', name: 'OpenAI / Codex', maker: 'OpenAI', kind: 'openai', access: 'API + Codex CLI',
    endpoint: 'https://api.openai.com/v1', defaultModel: '', cliNames: ['codex'],
    commandTemplate: 'codex exec --approve-for-me --skip-git-repo-check -c sandbox_workspace_write.network_access=true -o "$OMNI_OUTPUT_FILE" "$OMNI_PROMPT" < /dev/null',
    creditRoute: 'OpenAI API balance or the signed-in ChatGPT/Codex plan in the CLI',
    docs: 'https://developers.openai.com/codex/cli', source: 'https://agentatlas.dev/guides/headless-mode-ai-coding-agents/',
    notes: 'Codex CLI supports non-interactive codex exec runs; API use is billed per token.'
  },
  {
    id: 'anthropic', name: 'Claude / Claude Code', maker: 'Anthropic', kind: 'anthropic', access: 'API + Claude Code CLI',
    endpoint: 'https://api.anthropic.com', defaultModel: '', cliNames: ['claude'],
    commandTemplate: 'claude -p "$OMNI_PROMPT" --output-format text',
    creditRoute: 'Anthropic API balance or the signed-in Claude subscription in Claude Code',
    docs: 'https://code.claude.com/docs/en/headless', source: 'https://code.claude.com/docs/en/headless',
    notes: 'Claude Code headless mode uses claude -p and inherits local authentication.'
  },
  {
    id: 'gemini', name: 'Gemini / Gemini CLI', maker: 'Google', kind: 'gemini', access: 'API + Gemini CLI',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: '', cliNames: ['gemini'],
    commandTemplate: 'gemini -p "$OMNI_PROMPT"',
    creditRoute: 'Gemini API billing or the signed-in Google/Gemini CLI entitlement',
    docs: 'https://geminicli.com/docs/cli/cli-reference/', source: 'https://geminicli.com/docs/cli/cli-reference/',
    notes: 'Gemini CLI supports gemini -p for one-shot headless prompts.'
  },
  {
    id: 'xai', name: 'Grok / Grok Build', maker: 'xAI', kind: 'openai', access: 'OpenAI-compatible API + Grok CLI',
    endpoint: 'https://api.x.ai/v1', defaultModel: '', cliNames: ['grok'],
    commandTemplate: 'grok -p "$OMNI_PROMPT" --output-format plain', creditRoute: 'xAI API balance or the signed-in Grok CLI account',
    docs: 'https://x.ai/build', source: 'https://x.ai/build',
    notes: 'Optional Grok Build CLI uses its own authorization. Install separately, verify grok --version, and do not bypass approval or assume free model usage.'
  },
  {
    id: 'kimi', name: 'Kimi / Kimi Code', maker: 'Moonshot AI', kind: 'openai', access: 'OpenAI-compatible API + CLI',
    endpoint: 'https://api.moonshot.ai/v1', defaultModel: '', cliNames: ['kimi'],
    commandTemplate: 'kimi -p "$OMNI_PROMPT"',
    creditRoute: 'Moonshot API balance or signed-in Kimi Code plan',
    docs: 'https://platform.moonshot.ai/docs', source: 'https://plan2api.com/claude-code-alternative',
    notes: 'Kimi tooling is commonly configured through an OpenAI-compatible endpoint.'
  },
  {
    id: 'devin', name: 'Devin', maker: 'Cognition AI', kind: 'devin', access: 'Devin API sessions',
    endpoint: 'https://api.devin.ai', defaultModel: '', cliNames: [],
    commandTemplate: '', creditRoute: 'Devin ACUs / organization usage credits',
    docs: 'https://docs.devin.ai/api-reference/v1/sessions/create-a-new-devin-session', source: 'https://docs.devin.ai/api-reference/v1/sessions/create-a-new-devin-session',
    notes: 'Creates a real Devin session and returns its URL; it is a delegating agent rather than a synchronous text model.'
  },
  {
    id: 'cursor', name: 'Cursor Agent', maker: 'Anysphere', kind: 'cli', access: 'Cursor CLI / editor subscription',
    endpoint: '', defaultModel: '', cliNames: ['agent', 'cursor-agent', 'cursor'],
    commandTemplate: 'agent -p "$OMNI_PROMPT"',
    creditRoute: 'Cursor plan usage included in the signed-in desktop/CLI account',
    docs: 'https://cursor.com/docs', source: 'https://agentatlas.dev/guides/headless-mode-ai-coding-agents/',
    notes: 'Cursor does not expose a general public agent API; the CLI/editor entitlement is the integration path.'
  },
  {
    id: 'copilot', name: 'GitHub Copilot CLI', maker: 'GitHub', kind: 'cli', access: 'Copilot CLI subscription',
    endpoint: '', defaultModel: '', cliNames: ['copilot'],
    commandTemplate: 'copilot -p "$OMNI_PROMPT"',
    creditRoute: 'GitHub Copilot plan entitlement in the signed-in CLI',
    docs: 'https://docs.github.com/copilot', source: 'https://agentatlas.dev/guides/headless-mode-ai-coding-agents/',
    notes: 'Copilot CLI supports copilot -p for scripts when installed and authenticated.'
  },
  {
    id: 'deepseek', name: 'DeepSeek', maker: 'DeepSeek', kind: 'openai', access: 'OpenAI-compatible API',
    endpoint: 'https://api.deepseek.com/v1', defaultModel: '', cliNames: [],
    commandTemplate: '', creditRoute: 'DeepSeek API token balance',
    docs: 'https://api-docs.deepseek.com/', source: 'https://api-docs.deepseek.com/',
    notes: 'OpenAI-compatible API adapter.'
  },
  {
    id: 'mistral', name: 'Mistral / Le Chat', maker: 'Mistral AI', kind: 'openai', access: 'OpenAI-compatible API',
    endpoint: 'https://api.mistral.ai/v1', defaultModel: '', cliNames: [],
    commandTemplate: '', creditRoute: 'Mistral API token balance',
    docs: 'https://docs.mistral.ai/', source: 'https://docs.mistral.ai/',
    notes: 'OpenAI-compatible API adapter.'
  },
  {
    id: 'openrouter', name: 'OpenRouter', maker: 'OpenRouter', kind: 'openai', access: 'Unified OpenAI-compatible API',
    endpoint: 'https://openrouter.ai/api/v1', defaultModel: '', cliNames: [],
    commandTemplate: '', creditRoute: 'OpenRouter credit balance',
    docs: 'https://openrouter.ai/docs', source: 'https://openrouter.ai/docs',
    notes: 'A single key can route many model families, but it is an aggregator rather than the vendors\' own agent bots.'
  },
  {
    id: 'opencode', name: 'OpenCode', maker: 'Anomaly', kind: 'cli', access: 'CLI harness for many providers',
    endpoint: '', defaultModel: '', cliNames: ['opencode'],
    commandTemplate: 'opencode run "$OMNI_PROMPT"',
    creditRoute: 'Whichever provider key/plan OpenCode is configured to use',
    docs: 'https://opencode.ai/docs/', source: 'https://caprock.dev/guides/ai-coding-agents/',
    notes: 'Open-source harness; useful as a local agent runner, not a model credit provider itself.'
  },
  {
    id: 'custom-openai', name: 'Custom OpenAI-compatible endpoint', maker: 'Any provider', kind: 'openai', access: 'Custom API',
    endpoint: '', defaultModel: '', cliNames: [], commandTemplate: '',
    creditRoute: 'The connected provider\'s own API balance', docs: '', source: '',
    notes: 'Use this for additional providers, enterprise gateways, local model servers, or new market entrants.'
  },
  {
    id: 'custom-webhook', name: 'Custom webhook bot', maker: 'Any vendor', kind: 'webhook', access: 'HTTP bot endpoint',
    endpoint: '', defaultModel: '', cliNames: [], commandTemplate: '',
    creditRoute: 'The bot endpoint\'s own vendor account or usage credit pool', docs: '', source: '',
    notes: 'POSTs JSON with the prompt to a vendor, internal automation, or bot endpoint and reads output/text/message/result from the response.'
  },
  {
    id: 'custom-cli', name: 'Custom CLI agent', maker: 'Any vendor', kind: 'cli', access: 'Local CLI subscription',
    endpoint: '', defaultModel: '', cliNames: [], commandTemplate: 'your-agent -p "$OMNI_PROMPT"',
    creditRoute: 'The signed-in CLI vendor account', docs: '', source: '',
    notes: 'Add any agent CLI that accepts a prompt. The prompt is exposed to the command as OMNI_PROMPT.'
  },
  {
    id: 'manual', name: 'Manual / browser-only agent', maker: 'Any vendor', kind: 'manual', access: 'Manual handoff',
    endpoint: '', defaultModel: '', cliNames: [], commandTemplate: '',
    creditRoute: 'The vendor account used manually in a browser', docs: '', source: '',
    notes: 'For closed agents with no API or CLI. OmniAgent tracks the assignment and result but cannot automate usage.'
  }
];

function findCliShell() {
  if (!IS_WINDOWS) return '/bin/zsh';
  try {
    const gitPaths = execFileSync(path.join(WINDOWS_SYSTEM_DIR, 'where.exe'), ['$PATH:git.exe'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true
    });
    for (const gitPath of gitPaths.trim().split(/\r?\n/)) {
      const bashPath = path.resolve(path.dirname(gitPath), '..', 'bin', 'bash.exe');
      if (fs.existsSync(bashPath)) return bashPath;
    }
  } catch {}
  return null;
}
const CLI_SHELL = findCliShell();

function detectCli(command) {
  if (!command || !CLI_SHELL) return null;
  try {
    return execFileSync(CLI_SHELL, ['-lc', 'command -v -- "$1"', 'omniagent', command], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
    }).trim() || null;
  } catch {
    return null;
  }
}
function cliStatus() {
  const names = new Set();
  providers.forEach(p => (p.cliNames || []).forEach(c => names.add(c)));
  return [...names].map(name => {
    const path = detectCli(name);
    return { name, installed: Boolean(path), path };
  });
}

function runProcess(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${command} timed out`));
    }, options.timeoutMs || 10000);
    child.stdout.on('data', d => { stdout += d; if (stdout.length > 500000) child.kill(); });
    child.stderr.on('data', d => { stderr += d; if (stderr.length > 100000) stderr = stderr.slice(-100000); });
    child.on('error', err => { clearTimeout(timeout); reject(err); });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `${command} exited ${code}`).trim().slice(0, 1000)));
    });
  });
}

async function githubOauthTokenRequest(params) {
  return fetchJson('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  }, 15000);
}

async function refreshGithubTokenIfNeeded() {
  const oauth = state.integrations?.githubOauth;
  const expiresAt = Date.parse(state.integrations?.github?.expiresAt || 0) || 0;
  const refreshToken = decryptSecret(oauth?.refreshSecret);
  if (!oauth?.clientId || !refreshToken || !expiresAt || Date.now() < expiresAt - 300000) return;
  try {
    const params = {
      client_id: oauth.clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken
    };
    const clientSecret = decryptSecret(oauth.clientSecret);
    if (clientSecret) params.client_secret = clientSecret;
    const data = await githubOauthTokenRequest(params);
    if (!data.access_token) throw new Error(data.error_description || data.error || 'GitHub token refresh failed');
    state.integrations.github = {
      secret: encryptSecret(data.access_token),
      updatedAt: now(),
      expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString() : '',
      scope: data.scope || state.integrations.github?.scope || ''
    };
    if (data.refresh_token) oauth.refreshSecret = encryptSecret(data.refresh_token);
    githubAuthCache = { at: 0, value: null };
    logActivity('github-token-refreshed', 'GitHub OAuth access token refreshed');
    saveState();
  } catch (error) {
    logActivity('github-token-refresh-failed', `GitHub OAuth token refresh failed: ${error.message}`);
    saveState();
  }
}

let githubAuthCache = { at: 0, value: null };
async function resolveGithubAuth() {
  if (Date.now() - githubAuthCache.at < 30000 && githubAuthCache.value) return githubAuthCache.value;
  await refreshGithubTokenIfNeeded();
  const saved = decryptSecret(state.integrations?.github?.secret);
  if (saved) {
    githubAuthCache = { at: Date.now(), value: { token: saved, source: 'saved token', connected: true } };
    return githubAuthCache.value;
  }
  const envToken = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  if (envToken) {
    githubAuthCache = { at: Date.now(), value: { token: envToken, source: 'environment token', connected: true } };
    return githubAuthCache.value;
  }
  try {
    const result = await runProcess('gh', ['auth', 'token'], { timeoutMs: 5000 });
    const token = result.stdout.trim();
    if (token) {
      githubAuthCache = { at: Date.now(), value: { token, source: 'local gh CLI', connected: true } };
      return githubAuthCache.value;
    }
  } catch {}
  githubAuthCache = { at: Date.now(), value: { token: '', source: 'unauthenticated public GitHub API', connected: false } };
  return githubAuthCache.value;
}

async function githubApi(pathname, auth, options = {}) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'omniagent-control-plane',
    'x-github-api-version': '2022-11-28'
  };
  if (auth?.token) headers.authorization = `Bearer ${auth.token}`;
  return fetchJson(`https://api.github.com${pathname}`, { ...options, headers: { ...headers, ...(options.headers || {}) } }, options.timeoutMs || 30000);
}

async function scanOneRepository(fullName, auth) {
  const clean = String(fullName || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/^\/+|\/+$/g, '');
  const encoded = clean.split('/').map(encodeURIComponent).join('/');
  const scan = { fullName: clean, openIssueCount: 0, openIssues: [], failingRunCount: 0, failingRuns: [], openPrCount: 0, openPrs: [], error: null };
  try {
    const [repo, issues, pulls, workflowRuns] = await Promise.all([
      githubApi(`/repos/${encoded}`, auth),
      githubApi(`/repos/${encoded}/issues?state=open&per_page=20`, auth).catch(() => []),
      githubApi(`/repos/${encoded}/pulls?state=open&per_page=20`, auth).catch(() => []),
      githubApi(`/repos/${encoded}/actions/runs?per_page=30`, auth).catch(() => ({ workflow_runs: [] }))
    ]);
    scan.private = Boolean(repo.private);
    scan.defaultBranch = repo.default_branch || 'main';
    scan.description = repo.description || '';
    scan.url = repo.html_url || `https://github.com/${clean}`;
    scan.openIssues = (Array.isArray(issues) ? issues : []).filter(issue => !issue.pull_request).slice(0, 10).map(issue => ({
      number: issue.number, title: issue.title, url: issue.html_url, labels: (issue.labels || []).map(label => label.name || label).slice(0, 5),
      body: String(issue.body || '').slice(0, 800)
    }));
    scan.openIssueCount = scan.openIssues.length;
    scan.openPrs = (Array.isArray(pulls) ? pulls : []).slice(0, 10).map(pr => ({ number: pr.number, title: pr.title, url: pr.html_url }));
    scan.openPrCount = scan.openPrs.length;
    scan.failingRuns = (workflowRuns.workflow_runs || []).filter(run => run.conclusion === 'failure').slice(0, 10).map(run => ({
      id: run.id, name: run.name, title: run.head_commit?.message?.split('\n')[0] || '', url: run.html_url, branch: run.head_branch, createdAt: run.created_at
    }));
    scan.failingRunCount = scan.failingRuns.length;
  } catch (error) {
    scan.error = String(error.message || error);
  }
  return scan;
}

async function discoverRepositories(auth, explicitRepos = []) {
  const cleanExplicit = (explicitRepos || []).map(x => String(x).trim()).filter(Boolean);
  if (cleanExplicit.length) return [...new Set(cleanExplicit)].slice(0, 50);
  if (auth?.token) {
    const repos = await githubApi('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member', auth);
    return repos.map(repo => repo.full_name).filter(Boolean).slice(0, 50);
  }
  try {
    const result = await runProcess('gh', ['repo', 'list', '--limit', '50', '--json', 'nameWithOwner'], { timeoutMs: 10000 });
    return JSON.parse(result.stdout).map(repo => repo.nameWithOwner).filter(Boolean);
  } catch {
    throw new Error('Connect a GitHub token or sign in to gh before scanning private repositories.');
  }
}

function buildAutopilotPrompt(repoScan) {
  const issues = (repoScan.openIssues || []).map(issue => `- #${issue.number}: ${issue.title} (${issue.url}) labels=${(issue.labels || []).join(',') || 'none'}\n  ${String(issue.body || '').replace(/\s+/g, ' ').slice(0, 500)}`).join('\n') || '- No open issues returned by the scan.';
  const failing = (repoScan.failingRuns || []).map(run => `- ${run.name || 'workflow'} on ${run.branch || repoScan.defaultBranch}: ${run.title || run.url} (${run.url})`).join('\n') || '- No failing workflow runs returned by the scan.';
  const openPrs = (repoScan.openPrs || []).map(pr => `- #${pr.number}: ${pr.title} (${pr.url})`).join('\n') || '- No open pull requests returned by the scan.';
  return `You are an autonomous repository repair agent working through OmniAgent. Your current working directory is already a fresh git checkout of ${repoScan.fullName} (${repoScan.url}).\n\nMission: triage the open issues and failing tests or CI, then fix real actionable code problems. Thoroughly debug root causes, apply minimal correct patches, run the relevant tests/build checks, create a descriptive branch, commit the patch, push it, and submit a comprehensive pull request for human review. Do not merge the pull request. Do not commit or print secrets. Use only this agent connection's own account, credits, and permissions.\n\nGitHub authentication is available through GH_TOKEN/GITHUB_TOKEN for gh and git operations when configured. Never echo those variables. If every open item is manual owner work, a release checklist, already covered by an open pull request, or otherwise not actionable in code, do not create a patch or pull request; report why no code change is appropriate.\n\nCurrent scan signals:\nOpen issues:\n${issues}\n\nRecent failing workflow runs:\n${failing}\n\nOpen pull requests:\n${openPrs}\n\nRequired completion report: triage decision, root cause, files changed, verification commands and results, pull request URL when one is created, and any remaining risks.`;
}

async function performRepositoryScan(options = {}) {
  const auth = await resolveGithubAuth();
  const repoNames = await discoverRepositories(auth, options.repos);
  const repos = await Promise.all(repoNames.map(name => scanOneRepository(name, auth)));
  const scan = {
    id: id('scan'), createdAt: now(), authSource: auth.source, repos,
    totals: {
      repositories: repos.length,
      reachable: repos.filter(r => !r.error).length,
      openIssues: repos.reduce((sum, r) => sum + (r.openIssueCount || 0), 0),
      failingRuns: repos.reduce((sum, r) => sum + (r.failingRunCount || 0), 0),
      openPrs: repos.reduce((sum, r) => sum + (r.openPrCount || 0), 0)
    }
  };
  state.repoScans = state.repoScans || [];
  state.repoScans.unshift(scan);
  state.repoScans = state.repoScans.slice(0, 20);
  logActivity('repo-scan', `Repository scan found ${scan.totals.openIssues} open issue(s) and ${scan.totals.failingRuns} failing run(s) across ${scan.totals.repositories} repo(s)`, { scanId: scan.id });
  saveState();
  return scan;
}

function autopilotEligibleTargets(scan, options = {}) {
  let targets = (scan.repos || []).filter(repo => !repo.error && ((repo.openIssueCount || 0) > 0 || (repo.failingRunCount || 0) > 0));
  if (Array.isArray(options.repos) && options.repos.length) {
    const wanted = new Set(options.repos);
    targets = targets.filter(repo => wanted.has(repo.fullName));
  }
  if (options.respectCooldown !== false) {
    const cooldownHours = Number(options.cooldownHours || state.settings?.autopilot?.cooldownHours || 24);
    const cutoff = Date.now() - cooldownHours * 3600000;
    const recent = new Set((state.runs || [])
      .filter(run => run.origin === 'repository-autopilot' && run.repo && Date.parse(run.createdAt || 0) > cutoff)
      .map(run => run.repo));
    targets = targets.filter(repo => !recent.has(repo.fullName));
  }
  return targets;
}

function startAutopilotMission(scan, options = {}) {
  const selected = Array.isArray(options.connectionIds) && options.connectionIds.length
    ? options.connectionIds
    : state.connections.filter(c => c.enabled !== false && ['cli', 'devin', 'webhook'].includes(c.kind)).map(c => c.id);
  if (!selected.length) return { error: 'Connect or select at least one execution-capable agent (CLI, Devin, or webhook)' };
  const targets = autopilotEligibleTargets(scan, options);
  if (!targets.length) return { error: 'No scanned repositories currently need new fix missions' };
  const mission = { id: id('mission'), scanId: scan.id, createdAt: now(), status: 'running', runIds: [], repos: targets.map(r => r.fullName) };
  const errors = [];
  for (const repo of targets) {
    const started = startOrchestration({
      prompt: buildAutopilotPrompt(repo),
      mode: options.mode || 'parallel',
      connectionIds: selected,
      judgeConnectionId: options.judgeConnectionId || null,
      origin: 'repository-autopilot',
      missionId: mission.id,
      repo: repo.fullName
    });
    if (started.error) errors.push({ repo: repo.fullName, error: started.error });
    else mission.runIds.push(started.run.id);
  }
  if (!mission.runIds.length) return { error: errors[0]?.error || 'No autopilot runs could be started', errors };
  state.missions = state.missions || [];
  state.missions.unshift(mission);
  state.missions = state.missions.slice(0, 100);
  logActivity('autopilot-started', `Autopilot started ${mission.runIds.length} repository fix run(s)`, { missionId: mission.id, repos: mission.repos });
  saveState();
  return { mission, errors };
}

function autopilotGitconfigPath() {
  return path.join(DATA_DIR, 'gitconfig-autopilot');
}

function writeAutopilotGitconfig() {
  const file = autopilotGitconfigPath();
  fs.writeFileSync(file, `[user]\n\tname = OmniAgent\n\temail = omniagent@localhost\n[credential]\n\thelper = \"!f() { test \\\"$1\\\" = get && printf 'username=x-access-token\\\\npassword=%s\\\\n' \\\"$OMNIAGENT_GITHUB_TOKEN\\\"; }; f\"\n`);
  fs.chmodSync(file, 0o600);
  return file;
}

async function prepareAutopilotWorkspace(run) {
  if (run.origin !== 'repository-autopilot' || !run.repo) return null;
  const auth = await resolveGithubAuth();
  if (!auth.token) throw new Error('A GitHub token with repository write and pull request permissions is required before autopilot can patch repositories');
  const safeRepo = run.repo.replace(/[^a-z0-9_.-]/gi, '-');
  const workspace = path.join(DATA_DIR, 'workspaces', `${run.id}-${safeRepo}`);
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(workspace), { recursive: true });
  const gitconfig = writeAutopilotGitconfig();
  const env = {
    GIT_CONFIG_GLOBAL: gitconfig,
    OMNIAGENT_GITHUB_TOKEN: auth.token,
    GH_TOKEN: auth.token,
    GITHUB_TOKEN: auth.token
  };
  await runProcess('git', ['clone', '--depth', '1', `https://github.com/${run.repo}.git`, workspace], { env, timeoutMs: 120000 });
  run.workspace = workspace;
  run.gitconfig = gitconfig;
  updateRun(run);
  return { workspace, gitconfig, githubToken: auth.token };
}

async function autopilotSchedulerTick() {
  const settings = state.settings?.autopilot;
  if (!settings?.enabled) return;
  const intervalMinutes = Math.max(15, Number(settings.intervalMinutes || 360));
  const lastRun = Date.parse(settings.lastRunAt || 0) || 0;
  if (Date.now() - lastRun < intervalMinutes * 60000) return;
  state.settings.autopilot.lastRunAt = now();
  saveState();
  try {
    const scan = await performRepositoryScan({ repos: settings.repos || [] });
    const result = startAutopilotMission(scan, {
      connectionIds: settings.connectionIds || [],
      mode: settings.mode || 'parallel',
      respectCooldown: true,
      cooldownHours: settings.cooldownHours || 24
    });
    if (result.error) logActivity('autopilot-idle', result.error, { scanId: scan.id });
  } catch (error) {
    logActivity('autopilot-error', String(error.message || error));
  }
}

function startOrchestration({ prompt, mode = 'parallel', connectionIds = [], judgeConnectionId = null, origin = 'manual', missionId = null, repo = null, goalId = null, goalStep = null }) {
  const known = new Set(state.connections.map(c => c.id));
  const missing = connectionIds.filter(x => !known.has(x));
  if (!prompt) return { error: 'Prompt is required' };
  if (!connectionIds.length) return { error: 'Select at least one agent' };
  if (missing.length) return { error: 'Unknown connection selected' };
  const run = {
    id: id('run'), prompt, mode, connectionIds,
    judgeConnectionId, status: 'queued', createdAt: now(), results: [], origin, missionId, repo, ...(goalId ? { goalId } : {})
  };
  if (goalId) {
    const goal = state.goals.find(g => g.id === goalId);
    if (!goal) return { error: 'Goal not found' };
    goal.rounds.push({ runId: run.id, step: goalStep, createdAt: now() });
    goal.updatedAt = now();
  }
  state.runs.unshift(run);
  state.runs = state.runs.slice(0, 200);
  saveState();
  executeRun(run).catch(error => {
    run.status = 'failed';
    run.error = String(error.message || error);
    run.completedAt = now();
    updateRun(run);
  });
  return { run };
}

function resolveConnectionKind(provider, transport) {
  const remoteKinds = ['openai', 'anthropic', 'gemini', 'devin', 'webhook'];
  const cliCapable = provider.kind === 'cli' || (provider.cliNames || []).length > 0;
  if (transport === 'cli' && cliCapable) return 'cli';
  if (transport === 'api' && remoteKinds.includes(provider.kind)) return provider.kind;
  if (transport === 'manual' && provider.kind === 'manual') return 'manual';
  return provider.kind;
}

function publicConnection(conn) {
  const provider = providers.find(p => p.id === conn.providerId) || {};
  return {
    id: conn.id, providerId: conn.providerId, label: conn.label, kind: conn.kind,
    baseUrl: conn.baseUrl, model: conn.model, commandTemplate: conn.commandTemplate,
    budgetUsd: conn.budgetUsd || 0, inputCostPerMillion: conn.inputCostPerMillion || 0,
    outputCostPerMillion: conn.outputCostPerMillion || 0, maxTokens: conn.maxTokens || 1200,
    enabled: conn.enabled !== false, hasSecret: Boolean(conn.secret), createdAt: conn.createdAt, updatedAt: conn.updatedAt,
    provider: { name: provider.name, maker: provider.maker, access: provider.access, creditRoute: provider.creditRoute, docs: provider.docs }
  };
}

function jsonResponse(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 2_000_000) { reject(new Error('Request too large')); req.destroy(); }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function monthCost(connectionId) {
  const month = new Date().toISOString().slice(0, 7);
  return state.runs
    .filter(r => (r.createdAt || '').startsWith(month))
    .reduce((sum, run) => {
      const resultCost = (run.results || [])
        .filter(r => r.connectionId === connectionId)
        .reduce((inner, r) => inner + (Number(r.costUsd) || 0), 0);
      const synthesisCost = run.synthesis?.connectionId === connectionId ? Number(run.synthesis.costUsd) || 0 : 0;
      return sum + resultCost + synthesisCost;
    }, 0);
}

function estimateCost(conn, usage) {
  if (!usage) return 0;
  const input = usage.prompt_tokens ?? usage.input_tokens ?? usage.inputTokens ?? 0;
  const output = usage.completion_tokens ?? usage.output_tokens ?? usage.outputTokens ?? 0;
  return (input / 1e6) * (conn.inputCostPerMillion || 0) + (output / 1e6) * (conn.outputCostPerMillion || 0);
}

function normalizeOpenAIUsage(usage) {
  if (!usage) return null;
  return {
    prompt_tokens: usage.prompt_tokens || 0,
    completion_tokens: usage.completion_tokens || 0,
    total_tokens: usage.total_tokens || 0
  };
}

async function fetchJson(url, options = {}, timeoutMs = 120000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (!response.ok) {
      const detail = data.error?.message || data.message || data.detail || text.slice(0, 500);
      throw new Error(`${response.status} ${response.statusText}: ${detail}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function joinUrl(base, suffix) {
  return `${String(base || '').replace(/\/+$/, '')}${suffix}`;
}

async function runOpenAICompatible(conn, prompt) {
  const key = decryptSecret(conn.secret);
  if (!key) throw new Error('Missing API key');
  if (!conn.baseUrl) throw new Error('Missing base URL');
  if (!conn.model) throw new Error('Missing model');
  const body = {
    model: conn.model,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: conn.maxTokens || 1200
  };
  let data;
  try {
    data = await fetchJson(joinUrl(conn.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body)
    });
  } catch (error) {
    if (!/max_tokens|max_completion/i.test(String(error.message))) throw error;
    delete body.max_tokens;
    data = await fetchJson(joinUrl(conn.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body)
    });
  }
  const choice = data.choices?.[0];
  return {
    output: choice?.message?.content || choice?.text || data.output_text || JSON.stringify(data),
    usage: normalizeOpenAIUsage(data.usage),
    rawId: data.id || null
  };
}

async function runAnthropic(conn, prompt) {
  const key = decryptSecret(conn.secret);
  if (!key) throw new Error('Missing API key');
  if (!conn.model) throw new Error('Missing model');
  const anthropicBase = String(conn.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const messagesUrl = anthropicBase.endsWith('/v1') ? `${anthropicBase}/messages` : `${anthropicBase}/v1/messages`;
  const data = await fetchJson(messagesUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: conn.model,
      max_tokens: conn.maxTokens || 1200,
      messages: [{ role: 'user', content: prompt }]
    })
  });
  return {
    output: (data.content || []).map(part => part.text || '').join('\n').trim() || JSON.stringify(data),
    usage: {
      prompt_tokens: data.usage?.input_tokens || 0,
      completion_tokens: data.usage?.output_tokens || 0,
      total_tokens: (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0)
    },
    rawId: data.id || null
  };
}

async function runGemini(conn, prompt) {
  const key = decryptSecret(conn.secret);
  if (!key) throw new Error('Missing API key');
  if (!conn.model) throw new Error('Missing model');
  const base = (conn.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const model = String(conn.model).replace(/^models\//, '');
  const data = await fetchJson(`${base}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] })
  });
  const usage = data.usageMetadata ? {
    prompt_tokens: data.usageMetadata.promptTokenCount || 0,
    completion_tokens: data.usageMetadata.candidatesTokenCount || 0,
    total_tokens: data.usageMetadata.totalTokenCount || 0
  } : null;
  return {
    output: (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('\n').trim() || JSON.stringify(data),
    usage,
    rawId: data.responseId || null
  };
}

async function runWebhook(conn, prompt) {
  if (!conn.baseUrl) throw new Error('Missing webhook URL');
  const key = decryptSecret(conn.secret);
  const headers = { 'content-type': 'application/json' };
  if (key) headers.authorization = key.startsWith('Bearer ') ? key : `Bearer ${key}`;
  const data = await fetchJson(conn.baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ prompt, source: 'omniagent', connection: conn.label, sent_at: now() })
  });
  return {
    output: data.output || data.text || data.message || data.result || data.answer || JSON.stringify(data),
    usage: normalizeOpenAIUsage(data.usage),
    externalUrl: data.url || data.session_url || null,
    rawId: data.id || data.run_id || data.session_id || null
  };
}

async function runDevin(conn, prompt) {
  const key = decryptSecret(conn.secret);
  if (!key) throw new Error('Missing Devin API key');
  const base = (conn.baseUrl || 'https://api.devin.ai').replace(/\/+$/, '');
  const data = await fetchJson(`${base}/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      prompt,
      title: `OmniAgent delegation ${new Date().toLocaleString()}`,
      tags: ['omniagent'],
      max_acu_limit: conn.maxAcuLimit || undefined
    })
  });
  return {
    output: `Devin session started: ${data.url || data.session_id}`,
    usage: null,
    externalUrl: data.url || null,
    rawId: data.session_id || null
  };
}

function stopCli(child) {
  if (IS_WINDOWS && child.pid) {
    try {
      execFileSync(path.join(WINDOWS_SYSTEM_DIR, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore', timeout: 5000, windowsHide: true
      });
      return;
    } catch {}
  }
  child.kill('SIGTERM');
}

function runCli(conn, prompt, context = {}) {
  return new Promise((resolve, reject) => {
    if (!conn.commandTemplate) return reject(new Error('Missing command template'));
    if (!CLI_SHELL) return reject(new Error('Install Git for Windows and add git.exe to PATH to run CLI agents.'));
    const started = Date.now();
    const outputDir = path.join(DATA_DIR, 'cli-output');
    fs.mkdirSync(outputDir, { recursive: true });
    const outputFile = path.join(outputDir, `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.txt`);
    const childEnv = { ...process.env, OMNI_PROMPT: prompt, OMNI_OUTPUT_FILE: outputFile };
    if (IS_WINDOWS) {
      // Git Bash can rewrite POSIX-looking arguments before launching native programs.
      childEnv.MSYS2_ARG_CONV_EXCL = '*';
      if (childEnv.MSYS2_ENV_CONV_EXCL !== '*') {
        childEnv.MSYS2_ENV_CONV_EXCL = [childEnv.MSYS2_ENV_CONV_EXCL, 'OMNI_PROMPT', 'OMNI_OUTPUT_FILE'].filter(Boolean).join(';');
      }
    }
    const connectionSecret = decryptSecret(conn.secret);
    const credentialEnv = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY', xai: 'XAI_API_KEY', kimi: 'MOONSHOT_API_KEY' };
    if (connectionSecret && credentialEnv[conn.providerId]) childEnv[credentialEnv[conn.providerId]] = connectionSecret;
    if (context.githubToken) {
      childEnv.OMNIAGENT_GITHUB_TOKEN = context.githubToken;
      childEnv.GH_TOKEN = context.githubToken;
      childEnv.GITHUB_TOKEN = context.githubToken;
    }
    if (context.gitconfig) childEnv.GIT_CONFIG_GLOBAL = context.gitconfig;
    const child = spawn(CLI_SHELL, ['-lc', conn.commandTemplate], {
      env: childEnv,
      cwd: context.workspace || ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      stopCli(child);
    };
    const timeoutMs = Number(process.env.OMNIAGENT_CLI_TIMEOUT_MS || 10 * 60 * 1000);
    const timeout = setTimeout(() => {
      stop();
      reject(new Error(`CLI timed out after ${Math.round(timeoutMs / 60000)} minutes`));
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; if (stdout.length > 500000) stop(); });
    child.stderr.on('data', d => { stderr += d; if (stderr.length > 100000) stderr = stderr.slice(-100000); });
    child.on('error', err => { clearTimeout(timeout); reject(err); });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code === 0) {
        let fileOutput = '';
        try { fileOutput = fs.readFileSync(outputFile, 'utf8').trim(); } catch {}
        try { fs.rmSync(outputFile, { force: true }); } catch {}
        resolve({ output: fileOutput || stdout.trim() || '(command completed with no stdout)', usage: null, durationMs: Date.now() - started });
      } else {
        reject(new Error(`CLI exited ${code}: ${(stderr || stdout).trim().slice(0, 1000)}`));
      }
    });
  });
}

async function executeConnection(conn, prompt, context = {}) {
  if (conn.enabled === false) throw new Error('Connection disabled');
  if (conn.budgetUsd && monthCost(conn.id) >= conn.budgetUsd) throw new Error('Monthly budget cap reached');
  if (conn.kind === 'openai') return runOpenAICompatible(conn, prompt);
  if (conn.kind === 'anthropic') return runAnthropic(conn, prompt);
  if (conn.kind === 'gemini') return runGemini(conn, prompt);
  if (conn.kind === 'devin') return runDevin(conn, prompt);
  if (conn.kind === 'cli') return runCli(conn, prompt, context);
  if (conn.kind === 'webhook') return runWebhook(conn, prompt);
  if (conn.kind === 'manual') return { output: 'Manual handoff recorded. Copy the prompt into this agent, then paste the result back into OmniAgent.', usage: null };
  throw new Error(`Unsupported connection kind: ${conn.kind}`);
}

function updateRun(run) {
  const index = state.runs.findIndex(r => r.id === run.id);
  if (index >= 0) state.runs[index] = run;
  saveState();
}

async function executeRun(run) {
  run.status = 'running';
  updateRun(run);
  logActivity('run-started', `Run started in ${run.mode} mode`, { runId: run.id });
  const selected = state.connections.filter(c => run.connectionIds.includes(c.id));
  const executionContext = await prepareAutopilotWorkspace(run) || {};
  const executeOne = async (conn, prompt) => {
    const started = Date.now();
    const result = { connectionId: conn.id, label: conn.label, kind: conn.kind, status: 'running', startedAt: now() };
    run.results.push(result);
    updateRun(run);
    try {
      let connectionContext = executionContext;
      if (executionContext.workspace && conn.kind === 'cli') {
        const isolatedWorkspace = `${executionContext.workspace}-${conn.id}`;
        fs.rmSync(isolatedWorkspace, { recursive: true, force: true });
        fs.cpSync(executionContext.workspace, isolatedWorkspace, { recursive: true });
        connectionContext = { ...executionContext, workspace: isolatedWorkspace };
      }
      const branchHint = executionContext.workspace ? `\n\nIf you create a pull request, use a unique branch named omniagent/${run.id.replace(/^run_/, '')}-${conn.id.replace(/^conn_/, '')} and do not force-push.` : '';
      const response = await executeConnection(conn, prompt + branchHint, connectionContext);
      result.status = 'completed';
      result.output = response.output;
      result.usage = response.usage || null;
      result.costUsd = estimateCost(conn, response.usage);
      const pullRequestUrl = typeof response.output === 'string' ? response.output.match(/https:\/\/github\.com\/[^\s)]+\/pull\/\d+/)?.[0] : null;
      result.externalUrl = response.externalUrl || pullRequestUrl || null;
      result.durationMs = Date.now() - started;
      result.completedAt = now();
    } catch (error) {
      result.status = 'failed';
      result.error = String(error.message || error);
      result.durationMs = Date.now() - started;
      result.completedAt = now();
    }
    updateRun(run);
    return result;
  };

  if (run.mode === 'pipeline') {
    let carry = run.prompt;
    for (const conn of selected) {
      const result = await executeOne(conn, carry);
      if (result.status === 'completed' && result.output) {
        carry = `Previous agent output from ${conn.label}:\n${result.output}\n\nOriginal task:\n${run.prompt}\n\nImprove, verify, or continue the work.`;
      }
    }
  } else {
    await Promise.all(selected.map(conn => executeOne(conn, run.prompt)));
  }

  if (run.mode === 'consensus' && run.judgeConnectionId) {
    const judge = state.connections.find(c => c.id === run.judgeConnectionId);
    if (judge) {
      const answers = run.results.filter(r => r.output).map(r => `Agent: ${r.label}\n${r.output}`).join('\n\n---\n\n');
      const synthesisPrompt = `You are the coordinator for a multi-agent team. Compare these independent answers, identify agreement/disagreement, and produce the best final answer with action items.\n\nOriginal task:\n${run.prompt}\n\nAnswers:\n${answers}`;
      const started = Date.now();
      try {
        const response = await executeConnection(judge, synthesisPrompt, executionContext);
        run.synthesis = {
          connectionId: judge.id,
          label: judge.label,
          output: response.output,
          usage: response.usage || null,
          costUsd: estimateCost(judge, response.usage),
          durationMs: Date.now() - started,
          completedAt: now()
        };
      } catch (error) {
        run.synthesis = { connectionId: judge.id, label: judge.label, error: String(error.message || error), completedAt: now() };
      }
    }
  }

  const failures = run.results.filter(r => r.status === 'failed').length;
  run.status = failures === run.results.length && run.results.length ? 'failed' : 'completed';
  run.completedAt = now();
  updateRun(run);
  if (run.missionId) {
    const mission = (state.missions || []).find(m => m.id === run.missionId);
    if (mission) {
      const missionRuns = (mission.runIds || []).map(id => state.runs.find(r => r.id === id)).filter(Boolean);
      mission.status = missionRuns.every(r => ['completed', 'failed'].includes(r.status)) ? (missionRuns.some(r => r.status === 'completed') ? 'completed' : 'failed') : 'running';
      mission.updatedAt = now();
      saveState();
    }
  }
  logActivity(run.status === 'failed' ? 'run-failed' : 'run-completed', `Run ${run.status} with ${run.results.length} agent result(s)`, { runId: run.id });
}

async function testConnection(conn) {
  if (conn.kind === 'manual') return { ok: true, message: 'Manual connection saved; no remote test applies.' };
  if (conn.kind === 'cli') {
    const binary = (conn.commandTemplate || '').trim().split(/\s+/)[0];
    const path = detectCli(binary);
    if (!path) throw new Error(`CLI not installed or not on PATH: ${binary}`);
    return { ok: true, message: `${binary} found at ${path}. Authentication is inherited when a run executes.` };
  }
  if (conn.kind === 'devin') {
    const key = decryptSecret(conn.secret);
    if (!key) throw new Error('Missing Devin API key');
    const base = (conn.baseUrl || 'https://api.devin.ai').replace(/\/+$/, '');
    await fetchJson(`${base}/v1/sessions?limit=1`, { headers: { authorization: `Bearer ${key}` } });
    return { ok: true, message: 'Devin API key validated without creating a session.' };
  }
  const response = await executeConnection(conn, 'Reply with exactly: OK');
  return { ok: true, message: 'Provider responded successfully.', output: response.output.slice(0, 500), usage: response.usage || null };
}

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, pathname) {
  let file = pathname === '/' ? '/index.html' : pathname;
  file = path.normalize(file).replace(/^([.][.][/\\])+/, '');
  const abs = path.join(DIST, file);
  if (!abs.startsWith(DIST) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'content-type': mime[path.extname(abs)] || 'application/octet-stream',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin'
  });
  fs.createReadStream(abs).pipe(res);
}

async function handleApi(req, res, pathname) {
  if (req.method === 'POST' && pathname === '/api/commands') {
    const body = await readBody(req);
    const result = commands.dispatch(body);
    const { status = 200, ...response } = result;
    return jsonResponse(res, status, response);
  }
  if (req.method === 'GET' && pathname === '/api/state') {
    const recentRuns = state.runs.slice(0, 50);
    const githubAuth = await resolveGithubAuth();
    return jsonResponse(res, 200, {
      ok: true,
      now: now(),
      providers,
      cliStatus: cliStatus(),
      connections: state.connections.map(publicConnection),
      runs: recentRuns,
      activity: state.activity.slice(0, 100),
      repoScans: (state.repoScans || []).slice(0, 10),
      missions: (state.missions || []).slice(0, 20).map(mission => ({
        ...mission,
        runs: (mission.runIds || []).map(runId => {
          const run = state.runs.find(r => r.id === runId);
          return run ? { id: run.id, repo: run.repo, status: run.status, createdAt: run.createdAt, completedAt: run.completedAt } : { id: runId, status: 'missing' };
        })
      })),
      github: { connected: githubAuth.connected, source: githubAuth.source },
      githubOauth: {
        configured: Boolean(state.integrations?.githubOauth?.clientId),
        authorizationPending: Boolean(state.integrations?.githubOauth?.device?.deviceSecret),
        userCode: state.integrations?.githubOauth?.device?.userCode || '',
        verificationUri: state.integrations?.githubOauth?.device?.verificationUri || ''
      },
      autopilot: state.settings?.autopilot || { enabled: false, intervalMinutes: 360, cooldownHours: 24, connectionIds: [] },
      capabilities: {
        apiAgents: providers.filter(p => ['openai', 'anthropic', 'gemini', 'devin'].includes(p.kind)).length,
        cliAgents: providers.filter(p => p.kind === 'cli').length,
        realtime: 'API and local CLI execution; browser-only agents are tracked as manual handoffs',
        repositoryAutopilot: 'GitHub issue and workflow-failure discovery with delegated fix missions'
      }
    });
  }

  if (req.method === 'POST' && pathname === '/api/github/connect') {
    const body = await readBody(req);
    const token = String(body.apiKey || '').trim();
    if (!token) return jsonResponse(res, 400, { ok: false, error: 'GitHub token is required' });
    state.integrations = state.integrations || {};
    state.integrations.github = { secret: encryptSecret(token), updatedAt: now() };
    githubAuthCache = { at: 0, value: null };
    logActivity('github-connected', 'GitHub token saved encrypted for repository autopilot');
    saveState();
    return jsonResponse(res, 200, { ok: true, github: { connected: true, source: 'saved token' } });
  }

  if (req.method === 'DELETE' && pathname === '/api/github/connect') {
    if (state.integrations) delete state.integrations.github;
    githubAuthCache = { at: 0, value: null };
    logActivity('github-disconnected', 'Saved GitHub token removed');
    saveState();
    return jsonResponse(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/github/oauth/config') {
    const body = await readBody(req);
    const clientId = String(body.clientId || '').trim();
    const clientSecret = String(body.clientSecret || '').trim();
    if (!clientId) return jsonResponse(res, 400, { ok: false, error: 'OAuth client ID is required' });
    state.integrations = state.integrations || {};
    state.integrations.githubOauth = {
      ...(state.integrations.githubOauth || {}),
      clientId,
      updatedAt: now()
    };
    if (clientSecret) state.integrations.githubOauth.clientSecret = encryptSecret(clientSecret);
    logActivity('github-oauth-configured', 'GitHub OAuth app credentials saved encrypted');
    saveState();
    return jsonResponse(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/github/oauth/device/start') {
    const oauth = state.integrations?.githubOauth;
    if (!oauth?.clientId) return jsonResponse(res, 400, { ok: false, error: 'Save GitHub OAuth app credentials first' });
    try {
      const data = await fetchJson('https://github.com/login/device/code', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: oauth.clientId, scope: 'repo workflow offline_access' }).toString()
      }, 15000);
      if (!data.device_code) throw new Error(data.error_description || data.error || 'GitHub did not return a device code');
      oauth.device = {
        deviceSecret: encryptSecret(data.device_code),
        userCode: data.user_code,
        verificationUri: data.verification_uri || 'https://github.com/login/device',
        expiresAt: new Date(Date.now() + Number(data.expires_in || 900) * 1000).toISOString(),
        interval: Number(data.interval || 5)
      };
      logActivity('github-device-started', 'GitHub OAuth device authorization started');
      saveState();
      return jsonResponse(res, 200, { ok: true, userCode: data.user_code, verificationUri: oauth.device.verificationUri, expiresAt: oauth.device.expiresAt, interval: oauth.device.interval });
    } catch (error) {
      return jsonResponse(res, 400, { ok: false, error: String(error.message || error) });
    }
  }

  if (req.method === 'POST' && pathname === '/api/github/oauth/device/poll') {
    const oauth = state.integrations?.githubOauth;
    const deviceCode = decryptSecret(oauth?.device?.deviceSecret);
    if (!oauth?.clientId || !deviceCode) return jsonResponse(res, 400, { ok: false, error: 'Start GitHub device authorization first' });
    if (Date.now() > Date.parse(oauth.device.expiresAt || 0)) return jsonResponse(res, 400, { ok: false, error: 'Device authorization expired; start it again' });
    const params = {
      client_id: oauth.clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    };
    const data = await githubOauthTokenRequest(params).catch(error => ({ error: 'network_error', error_description: error.message }));
    if (!data.access_token) {
      if (['authorization_pending', 'slow_down'].includes(data.error)) {
        return jsonResponse(res, 202, { ok: true, pending: true, error: data.error_description || data.error });
      }
      return jsonResponse(res, 400, { ok: false, error: data.error_description || data.error || 'Authorization not complete' });
    }
    state.integrations.github = {
      secret: encryptSecret(data.access_token),
      updatedAt: now(),
      expiresAt: data.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString() : '',
      scope: data.scope || ''
    };
    if (data.refresh_token) oauth.refreshSecret = encryptSecret(data.refresh_token);
    delete oauth.device;
    githubAuthCache = { at: 0, value: null };
    logActivity('github-connected', 'GitHub OAuth user access token saved encrypted');
    saveState();
    return jsonResponse(res, 200, { ok: true, github: { connected: true, source: 'GitHub OAuth user token' }, scope: data.scope || '' });
  }

  if (req.method === 'POST' && pathname === '/api/repos/scan') {
    const body = await readBody(req);
    try {
      const scan = await performRepositoryScan(body);
      return jsonResponse(res, 200, { ok: true, scan });
    } catch (error) {
      return jsonResponse(res, 200, { ok: false, error: String(error.message || error) });
    }
  }

  if (req.method === 'POST' && pathname === '/api/autopilot/settings') {
    const body = await readBody(req);
    state.settings = state.settings || {};
    state.settings.autopilot = {
      ...(state.settings.autopilot || {}),
      enabled: Boolean(body.enabled),
      intervalMinutes: Math.max(15, Number(body.intervalMinutes || state.settings.autopilot?.intervalMinutes || 360)),
      cooldownHours: Math.max(1, Number(body.cooldownHours || state.settings.autopilot?.cooldownHours || 24)),
      connectionIds: Array.isArray(body.connectionIds) ? body.connectionIds.filter(Boolean) : (state.settings.autopilot?.connectionIds || []),
      mode: ['parallel', 'pipeline', 'consensus'].includes(body.mode) ? body.mode : (state.settings.autopilot?.mode || 'parallel')
    };
    logActivity('autopilot-settings', `Repository autopilot ${state.settings.autopilot.enabled ? 'enabled' : 'disabled'}`, { intervalMinutes: state.settings.autopilot.intervalMinutes });
    saveState();
    return jsonResponse(res, 200, { ok: true, autopilot: state.settings.autopilot });
  }

  if (req.method === 'POST' && pathname === '/api/autopilot/run') {
    const body = await readBody(req);
    const scan = (state.repoScans || []).find(s => s.id === body.scanId) || (state.repoScans || [])[0];
    if (!scan) return jsonResponse(res, 400, { ok: false, error: 'Scan repositories before starting autopilot' });
    const result = startAutopilotMission(scan, {
      ...body,
      respectCooldown: body.force === true ? false : true
    });
    if (result.error) return jsonResponse(res, 400, { ok: false, error: result.error, errors: result.errors || [] });
    return jsonResponse(res, 202, { ok: true, mission: result.mission, errors: result.errors || [] });
  }

  if (req.method === 'POST' && pathname === '/api/connections') {
    const body = await readBody(req);
    const provider = providers.find(p => p.id === body.providerId);
    if (!provider) return jsonResponse(res, 400, { ok: false, error: 'Unknown provider' });
    const conn = {
      id: id('conn'),
      providerId: provider.id,
      label: String(body.label || provider.name).slice(0, 120),
      kind: resolveConnectionKind(provider, body.transport),
      baseUrl: String(body.baseUrl || provider.endpoint || '').trim(),
      model: String(body.model || provider.defaultModel || '').trim(),
      commandTemplate: String(body.commandTemplate || provider.commandTemplate || '').trim(),
      budgetUsd: Number(body.budgetUsd || 0),
      inputCostPerMillion: Number(body.inputCostPerMillion || 0),
      outputCostPerMillion: Number(body.outputCostPerMillion || 0),
      maxTokens: Number(body.maxTokens || 1200),
      maxAcuLimit: Number(body.maxAcuLimit || 0),
      enabled: body.enabled !== false,
      secret: encryptSecret(body.apiKey || ''),
      createdAt: now(),
      updatedAt: now()
    };
    state.connections.unshift(conn);
    logActivity('connection-added', `${conn.label} connection added`, { providerId: provider.id });
    saveState();
    return jsonResponse(res, 201, { ok: true, connection: publicConnection(conn) });
  }

  const connMatch = pathname.match(/^\/api\/connections\/([^/]+)(\/test)?$/);
  if (connMatch) {
    const conn = state.connections.find(c => c.id === connMatch[1]);
    if (!conn) return jsonResponse(res, 404, { ok: false, error: 'Connection not found' });
    if (req.method === 'DELETE' && !connMatch[2]) {
      state.connections = state.connections.filter(c => c.id !== conn.id);
      logActivity('connection-removed', `${conn.label} connection removed`, { providerId: conn.providerId });
      saveState();
      return jsonResponse(res, 200, { ok: true });
    }
    if (req.method === 'PATCH' && !connMatch[2]) {
      const body = await readBody(req);
      const provider = providers.find(p => p.id === conn.providerId) || {};
      if (body.transport !== undefined) conn.kind = resolveConnectionKind(provider, body.transport);
      ['label', 'baseUrl', 'model', 'commandTemplate'].forEach(field => {
        if (body[field] !== undefined) conn[field] = String(body[field]).trim();
      });
      ['budgetUsd', 'inputCostPerMillion', 'outputCostPerMillion', 'maxTokens', 'maxAcuLimit'].forEach(field => {
        if (body[field] !== undefined) conn[field] = Number(body[field] || 0);
      });
      if (body.enabled !== undefined) conn.enabled = Boolean(body.enabled);
      if (body.apiKey) conn.secret = encryptSecret(body.apiKey);
      conn.updatedAt = now();
      logActivity('connection-updated', `${conn.label} connection updated`, { providerId: conn.providerId });
      saveState();
      return jsonResponse(res, 200, { ok: true, connection: publicConnection(conn) });
    }
    if (req.method === 'POST' && connMatch[2] === '/test') {
      try {
        const result = await testConnection(conn);
        logActivity('connection-test', `${conn.label} test passed`, { providerId: conn.providerId });
        return jsonResponse(res, 200, { ok: true, ...result });
      } catch (error) {
        logActivity('connection-test-failed', `${conn.label} test failed: ${error.message}`, { providerId: conn.providerId });
        return jsonResponse(res, 200, { ok: false, error: String(error.message || error) });
      }
    }
  }

  if (req.method === 'POST' && pathname === '/api/orchestrate') {
    const body = await readBody(req);
    const prompt = String(body.prompt || '').trim();
    if (/^\/(?:goal|flush|memory|mem|dream)(?:\s|$)/.test(prompt)) return jsonResponse(res, 400, { ok: false, error: 'Use /api/commands for local control commands' });
    const mode = ['parallel', 'pipeline', 'consensus'].includes(body.mode) ? body.mode : 'parallel';
    const connectionIds = Array.isArray(body.connectionIds) ? body.connectionIds.filter(Boolean) : [];
    const started = startOrchestration({
      prompt,
      mode,
      connectionIds,
      judgeConnectionId: body.judgeConnectionId || null,
      origin: 'manual'
    });
    if (started.error) return jsonResponse(res, 400, { ok: false, error: started.error });
    return jsonResponse(res, 202, { ok: true, run: started.run });
  }

  const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (req.method === 'GET' && runMatch) {
    const run = state.runs.find(r => r.id === runMatch[1]);
    if (!run) return jsonResponse(res, 404, { ok: false, error: 'Run not found' });
    return jsonResponse(res, 200, { ok: true, run });
  }

  if (req.method === 'POST' && pathname === '/api/manual-result') {
    const body = await readBody(req);
    const run = state.runs.find(r => r.id === body.runId);
    const result = run?.results.find(r => r.connectionId === body.connectionId);
    if (!run || !result) return jsonResponse(res, 404, { ok: false, error: 'Manual result target not found' });
    // New goal results have immutable execution provenance. For historical ordinary
    // manual runs only, permit the legacy connection's manual kind.
    const manual = result.kind === 'manual' || (!run.goalId && !result.kind && state.connections.find(c => c.id === result.connectionId)?.kind === 'manual');
    const linkedGoal = run.goalId && state.goals.find(g => g.id === run.goalId);
    if (linkedGoal?.verifiedAt || linkedGoal?.cancelledAt) return jsonResponse(res, 409, { ok: false, error: 'Closed goal evidence cannot be changed' });
    if (!manual || run.status !== 'completed' || result.status !== 'completed') return jsonResponse(res, 409, { ok: false, error: 'Only a completed manual handoff accepts a manual result' });
    if (typeof body.output !== 'string' || !body.output.trim() || body.output.length > 100000) return jsonResponse(res, 400, { ok: false, error: 'A nonempty manual result is required (up to 100,000 characters)' });
    result.output = body.output;
    result.manualResultRecordedAt = now();
    result.status = 'completed';
    result.completedAt = now();
    updateRun(run);
    logActivity('manual-result', `Manual result recorded for ${result.label}`, { runId: run.id });
    return jsonResponse(res, 200, { ok: true });
  }

  return jsonResponse(res, 404, { ok: false, error: 'API route not found' });
}

function isLoopbackRequest(req) {
  const hosts = req.headersDistinct.host;
  if (hosts?.length !== 1) return false;
  const host = hosts[0].toLowerCase();
  const port = req.socket.localPort;
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (port === 80) allowedHosts.push('127.0.0.1', 'localhost');
  if (!allowedHosts.includes(host)) return false;

  const origins = req.headersDistinct.origin;
  return !origins || (origins.length === 1 && origins[0] === new URL(`http://${host}`).origin);
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isLoopbackRequest(req)) {
      return jsonResponse(res, 403, { ok: false, error: 'Requests must use the local dashboard origin' });
    }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return res.end();
      return await handleApi(req, res, url.pathname);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain' });
      return res.end('Method not allowed');
    }
    serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (error) {
    jsonResponse(res, 500, { ok: false, error: String(error.message || error) });
  }
});

setInterval(() => autopilotSchedulerTick().catch(() => {}), 60000);

server.listen(PORT, LISTEN_HOST, () => {
  console.log(`OmniAgent listening on http://${LISTEN_HOST}:${server.address().port}`);
});
