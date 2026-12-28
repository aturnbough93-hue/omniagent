const els = {
  metrics: document.getElementById('metrics'),
  serverStatus: document.getElementById('serverStatus'),
  agentPicker: document.getElementById('agentPicker'),
  runsList: document.getElementById('runsList'),
  connectionsList: document.getElementById('connectionsList'),
  catalogList: document.getElementById('catalogList'),
  activityList: document.getElementById('activityList'),
  promptInput: document.getElementById('promptInput'),
  modeInput: document.getElementById('modeInput'),
  judgeInput: document.getElementById('judgeInput'),
  runBtn: document.getElementById('runBtn'),
  commandResult: document.getElementById('commandResult'),
  refreshBtn: document.getElementById('refreshBtn'),
  newConnectionBtn: document.getElementById('newConnectionBtn'),
  newConnectionBtn2: document.getElementById('newConnectionBtn2'),
  dialog: document.getElementById('connectionDialog'),
  form: document.getElementById('connectionForm'),
  closeDialog: document.getElementById('closeDialog'),
  cancelDialog: document.getElementById('cancelDialog'),
  connectionId: document.getElementById('connectionId'),
  providerInput: document.getElementById('providerInput'),
  transportInput: document.getElementById('transportInput'),
  labelInput: document.getElementById('labelInput'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  modelInput: document.getElementById('modelInput'),
  commandInput: document.getElementById('commandInput'),
  budgetInput: document.getElementById('budgetInput'),
  maxTokensInput: document.getElementById('maxTokensInput'),
  inputCostInput: document.getElementById('inputCostInput'),
  outputCostInput: document.getElementById('outputCostInput'),
  maxAcuInput: document.getElementById('maxAcuInput'),
  providerHelp: document.getElementById('providerHelp'),
  toast: document.getElementById('toast'),
  githubStatus: document.getElementById('githubStatus'),
  githubTokenInput: document.getElementById('githubTokenInput'),
  connectGithubBtn: document.getElementById('connectGithubBtn'),
  oauthClientIdInput: document.getElementById('oauthClientIdInput'),
  oauthClientSecretInput: document.getElementById('oauthClientSecretInput'),
  saveOauthBtn: document.getElementById('saveOauthBtn'),
  deviceGithubBtn: document.getElementById('deviceGithubBtn'),
  deviceAuthStatus: document.getElementById('deviceAuthStatus'),
  scanReposBtn: document.getElementById('scanReposBtn'),
  autopilotBtn: document.getElementById('autopilotBtn'),
  autopilotIntervalInput: document.getElementById('autopilotIntervalInput'),
  autopilotSettingsBtn: document.getElementById('autopilotSettingsBtn'),
  repoScanSummary: document.getElementById('repoScanSummary'),
  reposList: document.getElementById('reposList'),
  missionsList: document.getElementById('missionsList')
};

let state = null;
let refreshing = false;
let devicePollTimer = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>'"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
}
function fmtTime(iso) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}
function money(value) {
  const n = Number(value || 0);
  return n ? `$${n.toFixed(n < 1 ? 4 : 2)}` : '$0';
}
function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { els.toast.hidden = true; }, 4200);
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.error || `${response.status} ${response.statusText}`);
  return data;
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    state = await api('/api/state');
    render();
    els.serverStatus.textContent = 'live';
  } catch (error) {
    els.serverStatus.textContent = 'server error';
    toast(error.message);
  } finally {
    refreshing = false;
  }
}

function providerById(id) {
  return state?.providers.find(p => p.id === id) || {};
}
function connectionById(id) {
  return state?.connections.find(c => c.id === id) || {};
}
function cliInstalled(provider) {
  const names = provider.cliNames || [];
  if (!names.length) return false;
  return names.some(name => state.cliStatus.find(c => c.name === name)?.installed);
}
function cliLabel(provider) {
  const names = provider.cliNames || [];
  if (!names.length) return 'no CLI path';
  return names.map(name => {
    const item = state.cliStatus.find(c => c.name === name);
    return `${name}: ${item?.installed ? 'installed' : 'missing'}`;
  }).join(' · ');
}

function renderMetrics() {
  const connections = state.connections || [];
  const runs = state.runs || [];
  const results = runs.flatMap(r => r.results || []);
  const tokens = runs.reduce((sum, run) => sum + (run.results || []).reduce((inner, r) => inner + (r.usage?.total_tokens || 0), 0) + (run.synthesis?.usage?.total_tokens || 0), 0);
  const cost = runs.reduce((sum, run) => sum + (run.results || []).reduce((inner, r) => inner + (Number(r.costUsd) || 0), 0) + (Number(run.synthesis?.costUsd) || 0), 0);
  const success = results.length ? Math.round((results.filter(r => r.status === 'completed').length / results.length) * 100) : 0;
  const installed = (state.cliStatus || []).filter(c => c.installed).length;
  els.metrics.innerHTML = [
    [connections.length, 'connected agents'],
    [installed, 'local agent CLIs detected'],
    [runs.length, 'orchestration runs'],
    [tokens.toLocaleString(), 'tracked tokens'],
    [`${success}%`, 'agent success rate']
  ].map(([value, label]) => `<div class="metric"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join('') +
  `<div class="metric"><strong>${esc(money(cost))}</strong><span>estimated API cost</span></div>`;
}

function renderPicker() {
  const connections = state.connections || [];
  if (!connections.length) {
    els.agentPicker.className = 'agent-picker empty';
    els.agentPicker.textContent = 'No agents connected yet.';
    els.judgeInput.innerHTML = '<option value="">Connect agents first</option>';
    return;
  }
  els.agentPicker.className = 'agent-picker';
  els.agentPicker.innerHTML = connections.map(conn => `
    <label class="agent-choice">
      <input type="checkbox" value="${esc(conn.id)}" ${conn.enabled ? '' : 'disabled'}>
      <span>
        <strong>${esc(conn.label)}</strong>
        <small>${esc(conn.provider?.name || conn.providerId)} · ${esc(conn.kind)}${conn.hasSecret ? ' · key saved' : ''}</small>
      </span>
    </label>`).join('');
  els.judgeInput.innerHTML = '<option value="">No judge selected</option>' + connections
    .filter(c => c.enabled)
    .map(c => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('');
}

function statusBadge(status) {
  return `<span class="badge ${esc(status || 'queued')}">${esc(status || 'queued')}</span>`;
}

function renderRuns() {
  const runs = state.runs || [];
  if (!runs.length) {
    els.runsList.className = 'runs-list empty';
    els.runsList.textContent = 'No runs yet.';
    return;
  }
  els.runsList.className = 'runs-list';
  els.runsList.innerHTML = runs.map(run => {
    const results = (run.results || []).map(result => {
      const conn = connectionById(result.connectionId);
      const usage = result.usage ? `${result.usage.total_tokens || 0} tokens` : 'usage unavailable';
      const manualEditor = conn.kind === 'manual' ? `
        <textarea rows="4" class="manual-output" placeholder="Paste the manual agent result here"></textarea>
        <button class="ghost save-manual" data-run="${esc(run.id)}" data-connection="${esc(result.connectionId)}">Save manual result</button>` : '';
      return `<article class="result-card">
        <h4>${esc(result.label || conn.label || 'Agent')}</h4>
        <div class="result-meta">
          ${statusBadge(result.status)}
          <span>${esc(usage)}</span>
          <span>${esc(money(result.costUsd))}</span>
          <span>${result.durationMs ? `${Math.round(result.durationMs / 1000)}s` : ''}</span>
        </div>
        ${result.externalUrl ? `<a class="external-link" href="${esc(result.externalUrl)}" target="_blank" rel="noreferrer">Open delegated session</a>` : ''}
        ${result.error ? `<pre class="result-output error">${esc(result.error)}</pre>` : `<pre class="result-output">${esc(result.output || 'Waiting for result…')}</pre>`}
        ${manualEditor}
      </article>`;
    }).join('');
    const synthesis = run.synthesis ? `<article class="result-card synthesis">
      <h4>Consensus synthesis · ${esc(run.synthesis.label || '')}</h4>
      ${run.synthesis.error ? `<pre class="result-output error">${esc(run.synthesis.error)}</pre>` : `<pre class="result-output">${esc(run.synthesis.output || '')}</pre>`}
    </article>` : '';
    return `<article class="run-card">
      <div class="run-top">
        <div>
          <div class="run-title">${esc(run.mode)} run · ${esc((run.connectionIds || []).length)} agent(s)</div>
          <p class="run-prompt">${esc(run.prompt)}</p>
        </div>
        <div>${statusBadge(run.status)}<br><small class="muted">${esc(fmtTime(run.createdAt))}</small></div>
      </div>
      <div class="result-grid">${results}${synthesis}</div>
    </article>`;
  }).join('');
}

function renderAutopilot() {
  if (!els.githubStatus) return;
  const github = state.github || {};
  const autopilot = state.autopilot || {};
  els.githubStatus.textContent = github.connected ? `GitHub: ${github.source}` : 'GitHub: token needed';
  const oauth = state.githubOauth || {};
  if (oauth.authorizationPending) {
    els.deviceAuthStatus.className = 'device-auth';
    els.deviceAuthStatus.innerHTML = `Enter code <strong>${esc(oauth.userCode)}</strong> at <a href="${esc(oauth.verificationUri)}" target="_blank" rel="noreferrer">${esc(oauth.verificationUri)}</a>, then approve OmniAgent.`;
  } else {
    els.deviceAuthStatus.className = 'device-auth empty';
    els.deviceAuthStatus.textContent = oauth.configured ? 'GitHub OAuth app is saved. Use device authorization when reconnecting.' : 'OAuth device authorization is not configured.';
  }
  els.autopilotIntervalInput.value = autopilot.intervalMinutes || 360;
  els.autopilotSettingsBtn.textContent = autopilot.enabled ? 'Disable automatic autopilot' : 'Enable automatic autopilot';
  const scan = (state.repoScans || [])[0];
  if (!scan) {
    els.repoScanSummary.className = 'repo-summary empty';
    els.repoScanSummary.textContent = 'No repository scan yet.';
    els.reposList.innerHTML = '';
  } else {
    const totals = scan.totals || {};
    els.repoScanSummary.className = 'repo-summary';
    els.repoScanSummary.innerHTML = `
      <div class="metric"><strong>${esc(totals.repositories || 0)}</strong><span>repositories scanned</span></div>
      <div class="metric"><strong>${esc(totals.openIssues || 0)}</strong><span>open issues found</span></div>
      <div class="metric"><strong>${esc(totals.failingRuns || 0)}</strong><span>failing workflow runs</span></div>
      <div class="metric"><strong>${esc(totals.openPrs || 0)}</strong><span>open pull requests</span></div>
      <div class="scan-time">Scanned ${esc(fmtTime(scan.createdAt))} using ${esc(scan.authSource || 'GitHub')}</div>`;
    els.reposList.innerHTML = (scan.repos || []).map(repo => {
      const needsWork = (repo.openIssueCount || 0) > 0 || (repo.failingRunCount || 0) > 0;
      const issuePreview = (repo.openIssues || []).slice(0, 3).map(issue => `<a href="${esc(issue.url)}" target="_blank" rel="noreferrer">#${esc(issue.number)} ${esc(issue.title)}</a>`).join('');
      const failurePreview = (repo.failingRuns || []).slice(0, 3).map(run => `<a href="${esc(run.url)}" target="_blank" rel="noreferrer">${esc(run.name || 'workflow')} · ${esc(run.branch || '')}</a>`).join('');
      return `<article class="repo-card ${needsWork ? 'needs-work' : ''}">
        <div class="repo-top">
          <div><strong>${esc(repo.fullName)}</strong><p>${esc(repo.description || '')}</p></div>
          ${repo.error ? '<span class="badge failed">unreachable</span>' : needsWork ? '<span class="badge running">needs fixes</span>' : '<span class="badge completed">clear</span>'}
        </div>
        <div class="connection-details">
          <span class="chip">${esc(repo.openIssueCount || 0)} open issues</span>
          <span class="chip">${esc(repo.failingRunCount || 0)} failing runs</span>
          <span class="chip">${esc(repo.openPrCount || 0)} open PRs</span>
          ${repo.private ? '<span class="chip">private</span>' : ''}
        </div>
        ${repo.error ? `<pre class="result-output error">${esc(repo.error)}</pre>` : ''}
        <div class="repo-links">${issuePreview}${failurePreview}</div>
      </article>`;
    }).join('');
  }
  const missions = state.missions || [];
  els.missionsList.innerHTML = missions.length ? `<h4 class="subsection-title">Autopilot missions</h4>` + missions.map(mission => {
    const runs = mission.runs || [];
    const running = runs.filter(run => ['queued', 'running'].includes(run.status)).length;
    const failed = runs.filter(run => run.status === 'failed').length;
    const done = runs.filter(run => run.status === 'completed').length;
    return `<article class="mission-card">
      <div class="repo-top"><strong>Mission ${esc(mission.id.slice(-6))}</strong>${statusBadge(running ? 'running' : failed ? 'failed' : 'completed')}</div>
      <div class="connection-details">
        <span class="chip">${esc((mission.repos || []).length)} repositories</span>
        <span class="chip">${esc(done)} completed</span>
        <span class="chip">${esc(running)} running</span>
        <span class="chip">${esc(failed)} failed</span>
      </div>
      <p class="muted">${esc((mission.repos || []).join(', '))} · started ${esc(fmtTime(mission.createdAt))}</p>
    </article>`;
  }).join('') : '';
}

function renderConnections() {
  const connections = state.connections || [];
  if (!connections.length) {
    els.connectionsList.className = 'connections-list empty';
    els.connectionsList.textContent = 'No connections yet. Connect an API key, local CLI, Devin API, or manual agent.';
    return;
  }
  els.connectionsList.className = 'connections-list';
  els.connectionsList.innerHTML = connections.map(conn => `
    <article class="connection-card">
      <div class="connection-top">
        <div class="connection-title">
          <strong>${esc(conn.label)}</strong>
          <span>${esc(conn.provider?.name || conn.providerId)} · ${esc(conn.provider?.maker || '')}</span>
        </div>
        <span class="badge ${conn.enabled ? 'completed' : 'failed'}">${conn.enabled ? 'enabled' : 'disabled'}</span>
      </div>
      <div class="connection-details">
        <span class="chip">${esc(conn.kind)}</span>
        ${conn.model ? `<span class="chip">model: ${esc(conn.model)}</span>` : ''}
        ${conn.baseUrl ? `<span class="chip">${esc(conn.baseUrl)}</span>` : ''}
        ${conn.commandTemplate ? `<span class="chip">CLI configured</span>` : ''}
        <span class="chip">${conn.hasSecret ? 'secret stored encrypted' : 'no API secret'}</span>
        <span class="chip">cap: ${conn.budgetUsd ? esc(money(conn.budgetUsd)) : 'none'}</span>
      </div>
      <div class="provider-help">${esc(conn.provider?.creditRoute || '')}</div>
      <div class="connection-actions">
        <button class="ghost test-connection" data-id="${esc(conn.id)}">Test</button>
        <button class="ghost edit-connection" data-id="${esc(conn.id)}">Edit</button>
        <button class="ghost toggle-connection" data-id="${esc(conn.id)}">${conn.enabled ? 'Disable' : 'Enable'}</button>
        <button class="danger delete-connection" data-id="${esc(conn.id)}">Delete</button>
      </div>
    </article>`).join('');
}

function renderCatalog() {
  els.catalogList.innerHTML = (state.providers || []).map(provider => {
    const installed = cliInstalled(provider);
    const cli = cliLabel(provider);
    return `<article class="catalog-card">
      <div>
        <h4>${esc(provider.name)}</h4>
        <p>${esc(provider.maker)} · ${esc(provider.access)}</p>
      </div>
      <div class="catalog-meta">
        <span>${esc(provider.kind)}</span>
        ${provider.cliNames?.length ? `<span class="${installed ? 'installed' : ''}">${esc(cli)}</span>` : ''}
      </div>
      <p><strong>Credit route:</strong> ${esc(provider.creditRoute)}</p>
      <p>${esc(provider.notes)}</p>
      <div class="catalog-actions">
        <button class="ghost connect-provider" data-provider="${esc(provider.id)}">Connect</button>
        ${provider.docs ? `<a href="${esc(provider.docs)}" target="_blank" rel="noreferrer">Docs</a>` : ''}
        ${provider.source ? `<a href="${esc(provider.source)}" target="_blank" rel="noreferrer">Source</a>` : ''}
      </div>
    </article>`;
  }).join('');
}

function renderActivity() {
  const activity = state.activity || [];
  if (!activity.length) {
    els.activityList.className = 'activity-list empty';
    els.activityList.textContent = 'No activity yet.';
    return;
  }
  els.activityList.className = 'activity-list';
  els.activityList.innerHTML = activity.map(item => `
    <div class="activity-item"><span><strong>${esc(item.type)}</strong> · ${esc(item.message)}</span><time>${esc(fmtTime(item.at))}</time></div>
  `).join('');
}

function render() {
  if (!state) return;
  renderMetrics();
  renderPicker();
  renderRuns();
  renderAutopilot();
  renderConnections();
  renderCatalog();
  renderActivity();
}

function fillProviderOptions() {
  if (!state) return;
  els.providerInput.innerHTML = state.providers.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
}

function providerTransports(provider) {
  const transports = [];
  if (['openai', 'anthropic', 'gemini', 'devin', 'webhook'].includes(provider.kind)) {
    transports.push({ value: 'api', label: provider.kind === 'webhook' ? 'HTTP webhook' : 'Direct API' });
  }
  if (provider.kind === 'cli' || (provider.cliNames || []).length) {
    transports.push({ value: 'cli', label: 'Local CLI — signed-in subscription' });
  }
  if (provider.kind === 'manual') transports.push({ value: 'manual', label: 'Manual handoff' });
  return transports;
}

function updateFieldVisibility() {
  const provider = providerById(els.providerInput.value);
  const transport = els.transportInput.value;
  const isCli = transport === 'cli';
  const isManual = transport === 'manual';
  const remote = ['openai', 'anthropic', 'gemini', 'devin', 'webhook'].includes(provider.kind) && !isCli && !isManual;
  document.getElementById('apiKeyRow').style.display = remote ? '' : 'none';
  document.getElementById('baseUrlRow').style.display = remote ? '' : 'none';
  document.getElementById('modelRow').style.display = remote && ['openai', 'anthropic', 'gemini'].includes(provider.kind) ? '' : 'none';
  document.getElementById('commandRow').style.display = isCli ? '' : 'none';
  document.getElementById('acuRow').style.display = remote && provider.kind === 'devin' ? '' : 'none';
}

function updateProviderFields(preferredTransport = null) {
  const provider = providerById(els.providerInput.value);
  const transports = providerTransports(provider);
  const prior = preferredTransport || els.transportInput.value;
  els.transportInput.innerHTML = transports.map(t => `<option value="${esc(t.value)}">${esc(t.label)}</option>`).join('');
  els.transportInput.value = transports.some(t => t.value === prior) ? prior : transports[0]?.value || 'api';
  document.getElementById('transportRow').style.display = transports.length > 1 ? '' : 'none';
  els.baseUrlInput.value = els.baseUrlInput.value || provider.endpoint || '';
  els.commandInput.value = els.commandInput.value || provider.commandTemplate || '';
  els.providerHelp.textContent = `${provider.creditRoute || ''} ${provider.notes || ''}`.trim();
  updateFieldVisibility();
}

function openDialog(conn = null, providerId = null) {
  fillProviderOptions();
  els.form.reset();
  els.connectionId.value = conn?.id || '';
  els.providerInput.value = conn?.providerId || providerId || state.providers[0]?.id || '';
  els.providerInput.disabled = Boolean(conn);
  els.labelInput.value = conn?.label || '';
  els.apiKeyInput.value = '';
  els.baseUrlInput.value = conn?.baseUrl || '';
  els.modelInput.value = conn?.model || '';
  els.commandInput.value = conn?.commandTemplate || '';
  els.budgetInput.value = conn?.budgetUsd || '';
  els.maxTokensInput.value = conn?.maxTokens || 1200;
  els.inputCostInput.value = conn?.inputCostPerMillion || '';
  els.outputCostInput.value = conn?.outputCostPerMillion || '';
  els.maxAcuInput.value = conn?.maxAcuLimit || '';
  const preferredTransport = conn ? (conn.kind === 'cli' ? 'cli' : conn.kind === 'manual' ? 'manual' : 'api') : null;
  updateProviderFields(preferredTransport);
  els.dialog.showModal();
}

async function saveConnection(event) {
  event.preventDefault();
  const id = els.connectionId.value;
  const body = {
    providerId: els.providerInput.value,
    label: els.labelInput.value,
    apiKey: els.apiKeyInput.value,
    baseUrl: els.baseUrlInput.value,
    model: els.modelInput.value,
    commandTemplate: els.commandInput.value,
    budgetUsd: els.budgetInput.value,
    maxTokens: els.maxTokensInput.value,
    inputCostPerMillion: els.inputCostInput.value,
    outputCostPerMillion: els.outputCostInput.value,
    maxAcuLimit: els.maxAcuInput.value,
    transport: els.transportInput.value
  };
  try {
    if (id) await api(`/api/connections/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
    else await api('/api/connections', { method: 'POST', body: JSON.stringify(body) });
    els.dialog.close();
    toast('Connection saved');
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

async function connectGithub() {
  const apiKey = els.githubTokenInput.value.trim();
  if (!apiKey) return toast('Paste a GitHub token first, or sign in to gh locally.');
  els.connectGithubBtn.disabled = true;
  try {
    await api('/api/github/connect', { method: 'POST', body: JSON.stringify({ apiKey }) });
    els.githubTokenInput.value = '';
    toast('GitHub token saved encrypted');
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    els.connectGithubBtn.disabled = false;
  }
}


async function saveGithubOauth() {
  const clientId = els.oauthClientIdInput.value.trim();
  const clientSecret = els.oauthClientSecretInput.value.trim();
  if (!clientId || !clientSecret) return toast('Enter the OAuth client ID and client secret');
  els.saveOauthBtn.disabled = true;
  try {
    await api('/api/github/oauth/config', { method: 'POST', body: JSON.stringify({ clientId, clientSecret }) });
    els.oauthClientIdInput.value = '';
    els.oauthClientSecretInput.value = '';
    toast('GitHub OAuth app saved encrypted');
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    els.saveOauthBtn.disabled = false;
  }
}

async function pollGithubDevice() {
  try {
    const result = await api('/api/github/oauth/device/poll', { method: 'POST', body: '{}' });
    if (!result.pending) {
      clearInterval(devicePollTimer);
      devicePollTimer = null;
      toast('GitHub connected through OAuth');
      await refresh();
    }
  } catch (error) {
    clearInterval(devicePollTimer);
    devicePollTimer = null;
    toast(error.message);
    await refresh();
  }
}

async function startGithubDeviceAuth() {
  els.deviceGithubBtn.disabled = true;
  try {
    const result = await api('/api/github/oauth/device/start', { method: 'POST', body: '{}' });
    toast(`Enter ${result.userCode} at github.com/login/device`);
    await refresh();
    clearInterval(devicePollTimer);
    devicePollTimer = setInterval(pollGithubDevice, Math.max(5, Number(result.interval || 5)) * 1000);
  } catch (error) {
    toast(error.message);
  } finally {
    els.deviceGithubBtn.disabled = false;
  }
}

async function scanRepositories() {
  els.scanReposBtn.disabled = true;
  els.scanReposBtn.textContent = 'Scanning…';
  try {
    const result = await api('/api/repos/scan', { method: 'POST', body: '{}' });
    toast(`Scan complete: ${result.scan.totals.openIssues} open issues, ${result.scan.totals.failingRuns} failing runs`);
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    els.scanReposBtn.disabled = false;
    els.scanReposBtn.textContent = 'Scan repositories';
  }
}

async function toggleAutomaticAutopilot() {
  const enabled = !(state.autopilot || {}).enabled;
  const connectionIds = [...els.agentPicker.querySelectorAll('input[type=checkbox]:checked')].map(input => input.value);
  try {
    await api('/api/autopilot/settings', {
      method: 'POST',
      body: JSON.stringify({
        enabled,
        intervalMinutes: Number(els.autopilotIntervalInput.value || 360),
        connectionIds,
        mode: els.modeInput.value
      })
    });
    toast(enabled ? 'Automatic autopilot enabled' : 'Automatic autopilot disabled');
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

async function startAutopilot() {
  const connectionIds = [...els.agentPicker.querySelectorAll('input[type=checkbox]:checked')].map(input => input.value);
  els.autopilotBtn.disabled = true;
  els.autopilotBtn.textContent = 'Starting…';
  try {
    const result = await api('/api/autopilot/run', {
      method: 'POST',
      body: JSON.stringify({ connectionIds, mode: els.modeInput.value, judgeConnectionId: els.judgeInput.value || null })
    });
    toast(`Autopilot started ${result.mission.runIds.length} repository fix run(s)`);
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    els.autopilotBtn.disabled = false;
    els.autopilotBtn.textContent = 'Start autopilot';
  }
}

async function runSelected() {
  const prompt = els.promptInput.value.trim();
  const connectionIds = [...els.agentPicker.querySelectorAll('input[type=checkbox]:checked')].map(input => input.value);
  if (!prompt) return toast('Enter a task prompt first.');
  if (prompt.startsWith('/')) {
    els.runBtn.disabled = true;
    els.commandResult.hidden = false;
    els.commandResult.textContent = 'Running local command…';
    try {
      const startsObjective = /^\/goal\s+(?!list(?:\s|$)|show(?:\s|$)|resume(?:\s|$)|verify(?:\s|$)|cancel(?:\s|$))\S/.test(prompt);
      const dispatching = /^\/goal\s+resume(?:\s|$)/.test(prompt) || (startsObjective && connectionIds.length > 0);
      const verifying = /^\/goal\s+verify(?:\s|$)/.test(prompt);
      if (dispatching && !window.confirm('Dispatch this bounded round to the selected agents? Provider credits may be used.')) {
        els.commandResult.textContent = 'Dispatch cancelled.'; return;
      }
      if (verifying && !window.confirm('Confirm that you independently verified the objective with the evidence provided, not just agent output.')) {
        els.commandResult.textContent = 'Verification cancelled.'; return;
      }
      const result = await api('/api/commands', { method: 'POST', body: JSON.stringify({
        command: prompt, connectionIds, mode: els.modeInput.value, judgeConnectionId: els.judgeInput.value || null,
        confirmRun: dispatching, confirmVerification: verifying
      }) });
      els.commandResult.textContent = JSON.stringify(result, null, 2);
      els.promptInput.value = '';
      await refresh();
    } catch (error) { els.commandResult.textContent = error.message; }
    finally { els.runBtn.disabled = false; }
    return;
  }
  if (!connectionIds.length) return toast('Select at least one connected agent.');
  els.runBtn.disabled = true;
  try {
    await api('/api/orchestrate', {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        mode: els.modeInput.value,
        connectionIds,
        judgeConnectionId: els.judgeInput.value || null
      })
    });
    toast('Run started');
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    els.runBtn.disabled = false;
  }
}

els.refreshBtn.addEventListener('click', refresh);
els.runBtn.addEventListener('click', runSelected);
els.connectGithubBtn.addEventListener('click', connectGithub);
els.saveOauthBtn.addEventListener('click', saveGithubOauth);
els.deviceGithubBtn.addEventListener('click', startGithubDeviceAuth);
els.scanReposBtn.addEventListener('click', scanRepositories);
els.autopilotBtn.addEventListener('click', startAutopilot);
els.autopilotSettingsBtn.addEventListener('click', toggleAutomaticAutopilot);
els.newConnectionBtn.addEventListener('click', () => openDialog());
els.newConnectionBtn2.addEventListener('click', () => openDialog());
els.closeDialog.addEventListener('click', () => els.dialog.close());
els.cancelDialog.addEventListener('click', () => els.dialog.close());
els.providerInput.addEventListener('change', () => {
  els.baseUrlInput.value = '';
  els.commandInput.value = '';
  updateProviderFields();
});
els.transportInput.addEventListener('change', updateFieldVisibility);
els.form.addEventListener('submit', saveConnection);

document.addEventListener('click', async event => {
  const target = event.target.closest('button');
  if (!target) return;
  try {
    if (target.classList.contains('connect-provider')) openDialog(null, target.dataset.provider);
    if (target.classList.contains('edit-connection')) openDialog(connectionById(target.dataset.id));
    if (target.classList.contains('delete-connection')) {
      if (!confirm('Delete this connection? Its stored secret will be removed.')) return;
      await api(`/api/connections/${encodeURIComponent(target.dataset.id)}`, { method: 'DELETE' });
      toast('Connection deleted');
      await refresh();
    }
    if (target.classList.contains('toggle-connection')) {
      const conn = connectionById(target.dataset.id);
      await api(`/api/connections/${encodeURIComponent(target.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: !conn.enabled }) });
      await refresh();
    }
    if (target.classList.contains('test-connection')) {
      target.disabled = true;
      target.textContent = 'Testing…';
      const result = await api(`/api/connections/${encodeURIComponent(target.dataset.id)}/test`, { method: 'POST', body: '{}' });
      toast(result.message || 'Connection test passed');
      await refresh();
    }
    if (target.classList.contains('save-manual')) {
      const card = target.closest('.result-card');
      const output = card.querySelector('.manual-output').value.trim();
      if (!output) return toast('Paste the manual result first.');
      await api('/api/manual-result', {
        method: 'POST',
        body: JSON.stringify({ runId: target.dataset.run, connectionId: target.dataset.connection, output })
      });
      toast('Manual result saved');
      await refresh();
    }
  } catch (error) {
    toast(error.message);
  } finally {
    if (target.classList?.contains('test-connection')) {
      target.disabled = false;
      target.textContent = 'Test';
    }
  }
});

refresh();
setInterval(() => {
  const hasActive = (state?.runs || []).some(r => ['queued', 'running'].includes(r.status) || (r.results || []).some(x => x.status === 'running'));
  if (hasActive) refresh();
}, 2500);
