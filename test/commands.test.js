'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createCommands } = require('../src/commands');

let processHandle, port, dataDir;
async function startServer() {
  processHandle = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: '0', OMNIAGENT_DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise((resolve, reject) => {
    let output = '';
    processHandle.stdout.on('data', c => {
      output += c;
      const match = output.match(/listening on http:\/\/[^:]+:(\d+)\r?\n/);
      if (match) { port = Number(match[1]); resolve(); }
    });
    processHandle.once('exit', code => reject(new Error('Server exited: ' + code)));
  });
}
async function stopServer() {
  if (!processHandle || processHandle.exitCode !== null) return;
  await new Promise(resolve => { processHandle.once('exit', resolve); processHandle.kill(); });
}
function request(url = '/api/commands', body, extras = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method: body ? 'POST' : 'GET', headers: {
      'content-type': 'application/json', ...extras
    } }, res => {
      let output = ''; res.on('data', c => { output += c; });
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(output) }));
    });
    req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
  });
}
const cmd = (str, fields = {}) => request('/api/commands', { command: str, ...fields });
const disk = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json')));
before(async () => { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cmd-test-')); await startServer(); });
after(async () => { await stopServer(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('real HTTP: command scoping and malformed commands do not dispatch', async () => {
  assert.equal((await cmd('/unknown')).status, 400);
  assert.equal((await request('/api/commands', { command: {not:'a command'} })).status, 400);
  assert.equal((await cmd('/memory add note', {},)).status, 200);
  assert.equal((await request('/api/commands', {command:'/memory add evil'}, {origin:'https://evil.test'})).status, 403);
  assert.equal((await request('/api/orchestrate', {prompt:'/memory view private'})).status, 400);
  assert.equal(disk().runs.length, 0);
});
test('real HTTP: encrypted memory CRUD, exact consolidation, alias, and disk persistence', async () => {
  const a = (await cmd('/memory add Synthetic decision A')).data.memory.id;
  const b = (await cmd('/mem add Synthetic decision A')).data.memory.id;
  const c = (await cmd('/memory add Synthetic decision B')).data.memory.id;
  assert.notEqual(a,b);
  const list = await cmd('/mem');
  assert.equal(list.data.memories.length, 4);
  assert.ok(!JSON.stringify(list.data).includes('Synthetic decision'));
  assert.ok(!JSON.stringify(disk()).includes('Synthetic decision'));
  assert.equal((await cmd('/memory add api key: fake-secret')).status, 400);
  assert.equal((await cmd('/memory view '+b)).data.memory.text,'Synthetic decision A');
  const merged = await cmd('/dream');
  assert.equal(merged.data.duplicates,1);
  assert.equal(merged.data.retained,3);
  assert.equal((await cmd('/memory view '+a)).status,404);
  assert.equal((await cmd('/memory edit '+c+' Synthetic decision C')).status,200);
  assert.equal((await cmd('/flush')).status,200);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dataDir,'data.json')).mode & 0o777,0o600);
  await stopServer(); await startServer();
  assert.equal((await cmd('/mem view '+c)).data.memory.text,'Synthetic decision C');
  assert.equal((await cmd('/mem delete '+c)).status,200);
  assert.equal((await cmd('/mem view '+c)).status,404);
  assert.equal((await cmd('/dream')).data.duplicates,0);
  assert.equal(disk().runs.length,0);
});
test('real HTTP: durable goal, bounded explicit dispatch and operator evidence only', async () => {
  const goal = (await cmd('/goal Verify synthetic acceptance')).data.goal;
  assert.equal(goal.status,'pending');
  assert.equal((await cmd('/goal Verify synthetic acceptance')).data.goal.id,goal.id);
  assert.equal((await cmd('/goal verify '+goal.id+' synthetic result',{confirmVerification:true})).status,409);
  assert.equal((await cmd('/goal resume '+goal.id+' execute local fixture')).status,400);
  const conn = (await request('/api/connections',{providerId:'manual',transport:'manual',label:'Synthetic independent tester'})).data.connection;
  assert.equal((await cmd('/goal resume '+goal.id+' execute local fixture',{connectionIds:[conn.id]})).status,400);
  const started = (await cmd('/goal resume '+goal.id+' execute local fixture',{connectionIds:[conn.id,conn.id],confirmRun:true})).data;
  assert.equal(started.ok,true);
  assert.equal(disk().runs[0].goalId,goal.id);
  assert.equal(disk().runs[0].connectionIds.length,1);
  for (let i=0;i<50 && (await cmd('/goal show '+goal.id)).data.goal.status==='running';i++) await new Promise(r=>setTimeout(r,20));
  assert.equal((await cmd('/goal show '+goal.id)).data.goal.status,'awaiting_verification');
  assert.equal((await cmd('/goal resume '+goal.id+' execute local fixture',{connectionIds:[conn.id],confirmRun:true})).status,409);
  assert.equal((await cmd('/goal verify '+goal.id+' evidence from fixture',{confirmVerification:true})).status,409, 'manual handoff is not evidence');
  // Connection deletion must not turn a placeholder into proof.
  const del = await fetch('http://127.0.0.1:'+port+'/api/connections/'+conn.id,{method:'DELETE'});
  assert.equal(del.status,200);
  assert.equal((await cmd('/goal verify '+goal.id+' still placeholder',{confirmVerification:true})).status,409);
  assert.equal((await request('/api/manual-result',{runId:started.runId,connectionId:conn.id,output:'  '})).status,400);
  assert.equal((await request('/api/manual-result',{runId:started.runId,connectionId:conn.id,output:'synthetic result'})).status,200);
  assert.equal((await cmd('/goal verify '+goal.id+' fixture success')).status,400);
  assert.equal((await cmd('/goal verify '+goal.id+' actual operator reviewed synthetic fixture',{confirmVerification:true})).data.goal.status,'verified');
  assert.equal((await cmd('/goal resume '+goal.id+' another',{connectionIds:[conn.id],confirmRun:true})).status,409);
  assert.equal((await request('/api/manual-result',{runId:started.runId,connectionId:conn.id,output:'tampered evidence'})).status,409);
  await stopServer(); await startServer();
  assert.equal((await cmd('/goal show '+goal.id)).data.goal.status,'verified');
});
test('real HTTP: interrupted rounds never replay; cancel retains records', async () => {
  const goal = (await cmd('/goal Interrupted synthetic goal')).data.goal;
  await stopServer();
  const state = disk();
  const run = {id:'synthetic-interrupted-run',goalId:goal.id,status:'running',results:[]};
  state.runs.unshift(run); state.goals.find(g=>g.id===goal.id).rounds.push({runId:run.id,step:'previous step',createdAt:new Date().toISOString()});
  fs.writeFileSync(path.join(dataDir,'data.json'),JSON.stringify(state));
  await startServer();
  const recovered = (await cmd('/goal show '+goal.id)).data.goal;
  assert.equal(recovered.status,'blocked'); assert.equal(recovered.rounds[0].status,'interrupted');
  assert.equal((await cmd('/goal cancel '+goal.id)).data.goal.status,'cancelled');
  assert.equal(disk().goals.find(g=>g.id===goal.id).rounds.length,1);
});
test('real HTTP: provider result cannot be forged via manual-result endpoint', async () => {
  const goal = (await cmd('/goal Provider failure fixture')).data.goal;
  await stopServer();
  const state = disk();
  const run = {id:'synthetic-provider-run',goalId:goal.id,status:'completed',results:[{connectionId:'synthetic-provider',kind:'openai',status:'failed',error:'synthetic failure'}]};
  state.runs.unshift(run); state.goals.find(g=>g.id===goal.id).rounds.push({runId:run.id,step:'provider step',createdAt:new Date().toISOString()});
  fs.writeFileSync(path.join(dataDir,'data.json'),JSON.stringify(state));
  await startServer();
  assert.equal((await request('/api/manual-result',{runId:run.id,connectionId:'synthetic-provider',output:'fabricated pass'})).status,409);
  assert.equal((await cmd('/goal verify '+goal.id+' fabricated',{confirmVerification:true})).status,409);
});
test('new goal can start first explicit round but duplicate does not dispatch again', async () => {
  const conn=(await request('/api/connections',{providerId:'manual',transport:'manual',label:'Synthetic first worker'})).data.connection;
  const fields={confirmRun:true,connectionIds:[conn.id]};
  const result=(await cmd('/goal First-round synthetic goal',fields)).data;
  assert.ok(result.runId);
  const duplicate=(await cmd('/goal First-round synthetic goal',fields)).data;
  assert.equal(duplicate.goal.id,result.goal.id);
  assert.equal(duplicate.goal.rounds.length,1);
  assert.equal(disk().runs.filter(r=>r.goalId===result.goal.id).length,1);
});
test('Grok CLI option is opt-in and does not bypass approvals', async () => {
  const state = (await request('/api/state')).data;
  const provider=state.providers.find(p=>p.id==='xai');
  assert.deepEqual(provider.cliNames,['grok']);
  assert.equal(provider.commandTemplate,'grok -p "$OMNI_PROMPT" --output-format plain');
  assert.ok(!state.connections.some(c=>c.providerId==='xai'));
});
test('pure command checks: unreadable notes kept, unknown commands not sent, round limit', () => {
  const state={goals:[],memories:[],connections:[{id:'worker'}],runs:[]};let count=0;
  const commands=createCommands({state,save(){},id:p=>p+ ++count,now:()=>new Date().toISOString(),encrypt:x=>x,decrypt:x=>x==='bad'?'':x,start:({goalId,goalStep})=>{
    const run={id:'r'+ ++count,status:'failed',results:[]};state.runs.push(run);state.goals.find(g=>g.id===goalId).rounds.push({runId:run.id,step:goalStep});return {run};
  }});
  state.memories.push({id:'m1',payload:'bad'},{id:'m2',payload:'same'},{id:'m3',payload:'same'});
  const result=commands.dispatch({command:'/dream'});assert.equal(result.unreadable,1);assert.equal(result.duplicates,1);assert.equal(state.memories.length,2);
  const goal=commands.dispatch({command:'/goal total'}).goal;
  for(let n=0;n<8;n++) assert.equal(commands.dispatch({command:'/goal resume '+goal.id+' step '+n,connectionIds:['worker'],confirmRun:true}).ok,true);
  assert.equal(commands.dispatch({command:'/goal resume '+goal.id+' step 9',connectionIds:['worker'],confirmRun:true}).status,409);
});
