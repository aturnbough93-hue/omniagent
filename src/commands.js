'use strict';

// Local control commands never use a shell or send memory to a provider.
const MAX_GOALS = 100;
const MAX_MEMORIES = 200;
const MAX_ROUNDS = 8;
const MAX_TEXT = 4000;
const SECRET_HINT = /(?:\b(?:api[_ -]?key|access[_ -]?token|password|private[_ -]?key|client[_ -]?secret)\s*[:=]|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{15,}|xai-[A-Za-z0-9_-]{12,}))/i;

function createCommands({ state, save, start, id, now, encrypt, decrypt }) {
  state.goals ||= [];
  state.memories ||= [];
  const fail = (error, status = 400) => ({ ok: false, error, status });
  const ok = (message, extra = {}) => ({ ok: true, message, ...extra });
  const clean = value => typeof value === 'string' ? value.trim() : '';
  const validText = value => value && value.length <= MAX_TEXT && !SECRET_HINT.test(value);
  const split = value => {
    const match = value.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    return match ? [match[1], clean(match[2])] : ['', ''];
  };
  const goalFor = value => state.goals.find(g => g.id === value);
  const memoryFor = value => state.memories.find(m => m.id === value);
  const runFor = goal => state.runs.find(r => r.id === goal.rounds.at(-1)?.runId);
  const goalStatus = goal => {
    if (goal.verifiedAt) return 'verified';
    if (goal.cancelledAt) return 'cancelled';
    if (!goal.rounds.length) return 'pending';
    const run = runFor(goal);
    if (!run) return 'evidence_missing';
    if (['queued', 'running'].includes(run.status)) return 'running';
    if (run.status === 'completed') return 'awaiting_verification';
    return 'blocked';
  };
  const goalView = goal => ({ id: goal.id, objective: goal.objective, status: goalStatus(goal), createdAt: goal.createdAt, updatedAt: goal.updatedAt, rounds: goal.rounds.map(round => ({ ...round, status: state.runs.find(r => r.id === round.runId)?.status || 'missing' })), verifiedAt: goal.verifiedAt || null, verificationEvidence: goal.verificationEvidence || null, verificationRunId: goal.verificationRunId || null });
  const memoryView = note => ({ id: note.id, createdAt: note.createdAt, updatedAt: note.updatedAt });
  function runGoal(goal, next, body) {
    if (['verified', 'cancelled', 'running'].includes(goalStatus(goal))) return fail('Goal cannot run in its current state.', 409);
    if (goal.rounds.length >= MAX_ROUNDS) return fail('Goal round limit reached. Review the evidence before creating a new goal.', 409);
    if (!validText(next)) return fail('Provide a useful next step (up to 4,000 characters; no credentials).');
    if (goal.rounds.some(r => r.step === next)) return fail('That step has already been dispatched. Provide a new evidence-backed next step.', 409);
    const selected = Array.isArray(body.connectionIds) ? [...new Set(body.connectionIds)] : [];
    if (!selected.length || selected.some(cid => typeof cid !== 'string' || !state.connections.some(c => c.id === cid && c.enabled !== false))) return fail('Select enabled agents for this round.');
    if (body.confirmRun !== true) return fail('Explicitly confirm dispatch; agents may consume their own provider credits.');
    const mode = ['parallel', 'pipeline', 'consensus'].includes(body.mode) ? body.mode : 'parallel';
    const judge = body.judgeConnectionId || null;
    if (mode === 'consensus' && (!judge || selected.includes(judge) || !state.connections.some(c => c.id === judge && c.enabled !== false))) return fail('Consensus requires a different enabled judge.');
    const prompt = `Objective:\n${goal.objective}\n\nThis round only:\n${next}\n\nPerform the bounded authorized step. Report actual test/artifact evidence, uncertainty, and the next actionable gap. Do not claim the objective verified or repeat unchanged work. Do not merge, deploy, spend, change permissions, or send private data without separate authorization.`;
    const started = start({ prompt, mode, connectionIds: selected, judgeConnectionId: mode === 'consensus' ? judge : null, origin: 'goal', goalId: goal.id, goalStep: next });
    if (started.error) return fail(started.error);
    return ok('Goal round started. The goal stays open until evidence is verified.', { goal: goalView(goal), runId: started.run.id });
  }
  function goalCommand(args, body) {
    const [sub, rest] = split(args);
    if (!sub || (sub === 'list' && !rest)) return ok('Goals', { goals: state.goals.map(goalView) });
    if (sub === 'show' || sub === 'resume' || sub === 'verify' || sub === 'cancel') {
      const [goalId, detail] = split(rest);
      const goal = goalFor(goalId);
      if (!goal) return fail('Goal not found.', 404);
      if (sub === 'show') return detail ? fail('Usage: /goal show <id>') : ok('Goal', { goal: goalView(goal) });
      if (sub === 'resume') return runGoal(goal, detail, body);
      if (['verified', 'cancelled', 'running'].includes(goalStatus(goal))) return fail('Goal cannot change in its current state.', 409);
      if (sub === 'cancel') {
        if (detail) return fail('Usage: /goal cancel <id>');
        goal.cancelledAt = goal.updatedAt = now(); save();
        return ok('Goal cancelled; evidence retained.', { goal: goalView(goal) });
      }
      const run = runFor(goal);
      if (!run || run.status !== 'completed' || !run.results.some(r => r.status === 'completed' && (r.output || r.externalUrl) && (['openai', 'anthropic', 'gemini', 'devin', 'cli', 'webhook'].includes(r.kind) || (r.kind === 'manual' && r.manualResultRecordedAt)))) return fail('A completed round and actual external or local verification evidence are required.', 409);
      if (!validText(detail)) return fail('Supply the concrete verification evidence, not credentials.');
      if (body.confirmVerification !== true) return fail('Explicit operator verification is required; agent output alone is not proof.');
      goal.verifiedAt = goal.updatedAt = now();
      goal.verificationEvidence = detail; goal.verificationRunId = run.id; save();
      return ok('Goal marked verified by the operator.', { goal: goalView(goal) });
    }
    if (!validText(args)) return fail('Enter an objective up to 4,000 characters; no credentials.');
    const existing = state.goals.find(g => g.objective === args && !g.cancelledAt && !g.verifiedAt);
    if (existing) return ok('Existing goal retained. Use /goal resume with its ID and a new step.', { goal: goalView(existing) });
    if (state.goals.length >= MAX_GOALS) return fail('Goal storage limit reached. Existing records retained.', 409);
    const goal = { id: id('goal'), objective: args, createdAt: now(), updatedAt: now(), rounds: [] };
    state.goals.unshift(goal); save();
    if (body.confirmRun === true && Array.isArray(body.connectionIds) && body.connectionIds.length) {
      const result = runGoal(goal, 'Make initial progress toward the objective; report actual evidence and the next actionable gap.', body);
      if (result.ok) return result;
      return { ...result, goal: goalView(goal) };
    }
    return ok('Goal saved. Select agents and use /goal resume <id> <next step> to dispatch a bounded round.', { goal: goalView(goal) });
  }
  function memoryCommand(args) {
    const [sub, rest] = split(args);
    if (!sub || (sub === 'list' && !rest)) return ok('Saved memories', { memories: state.memories.map(memoryView) });
    if (sub === 'add') {
      if (!validText(rest)) return fail('Enter a memory up to 4,000 characters; do not include credentials.');
      if (state.memories.length >= MAX_MEMORIES) return fail('Memory storage limit reached.', 409);
      const note = { id: id('mem'), payload: encrypt(rest), createdAt: now(), updatedAt: now() };
      state.memories.unshift(note); save();
      return ok('Memory saved encrypted locally.', { memory: memoryView(note) });
    }
    if (!['view', 'edit', 'delete'].includes(sub)) return fail('Usage: /memory [list|add <text>|view <id>|edit <id> <text>|delete <id>]');
    const [noteId, detail] = split(rest);
    const note = memoryFor(noteId);
    if (!note) return fail('Memory not found.', 404);
    if (sub === 'view') {
      if (detail) return fail('Usage: /memory view <id>');
      const value = decrypt(note.payload);
      if (!value) return fail('Memory cannot be decrypted; it has not been removed.', 409);
      return ok('Memory', { memory: { ...memoryView(note), text: value } });
    }
    if (sub === 'edit') {
      if (!validText(detail)) return fail('Enter replacement text up to 4,000 characters; no credentials.');
      note.payload = encrypt(detail); note.updatedAt = now(); save();
      return ok('Memory updated.', { memory: memoryView(note) });
    }
    if (detail) return fail('Usage: /memory delete <id>');
    state.memories = state.memories.filter(m => m.id !== noteId); save();
    return ok('Memory deleted.');
  }
  function dream() {
    // Only byte-equivalent explicit memories are consolidated. Unreadable records
    // are preserved. No inference or automatic harvesting of prompts/results.
    const seen = new Set(), retained = [];
    let duplicates = 0, unreadable = 0;
    for (const note of state.memories) {
      const value = decrypt(note.payload);
      if (!value) { unreadable++; retained.push(note); continue; }
      if (seen.has(value)) { duplicates++; continue; }
      seen.add(value); retained.push(note);
    }
    if (duplicates) { state.memories = retained; save(); }
    return ok(`Consolidated ${duplicates} exact duplicate(s); retained ${retained.length} memories. ${unreadable} unreadable record(s) preserved.`, { duplicates, retained: retained.length, unreadable });
  }
  function dispatch(body) {
    if (!body || typeof body.command !== 'string' || body.command.length > 10000) return fail('A valid slash command is required.');
    const [verb, args] = split(body.command.trim());
    if (verb === '/goal') return goalCommand(args, body);
    if (verb === '/memory' || verb === '/mem') return memoryCommand(args);
    if (verb === '/flush' && !args) { save(); return ok('Local conversation and memory state flushed to disk.'); }
    if (verb === '/dream' && !args) return dream();
    return fail('Unknown command or arguments. Use /goal, /flush, /memory (or /mem), or /dream.');
  }
  return { dispatch, goalView };
}
module.exports = { createCommands };
