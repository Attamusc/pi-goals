import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

async function run(t, mode, prompt = '/goal Write a one-paragraph explanation of why rain falls') {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-goals-host-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(join(cwd, '.gitignore'), 'trace.jsonl\nagent/\n.cache/\n.config/\n.local/\n');
  const args = [
    '--agent-dir',
    join(cwd, 'agent'),
    '--offline',
    '--no-approve',
    '--no-session',
    '--no-mcp',
    '--no-skills',
    '--no-context-files',
    '--no-extensions',
    '--tools',
    'bash',
    '--mode',
    'rpc',
    '-e',
    fileURLToPath(new URL('../index.mjs', import.meta.url)),
    '-e',
    fileURLToPath(new URL('provider.ts', import.meta.url)),
    '--model',
    'fixture/offline',
  ];
  const proc = spawn('pi', args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd, FIXTURE_MODE: mode },
    timeout: 12000,
  });
  const exit = once(proc, 'exit');
  let errors = '';
  proc.stderr.on('data', (data) => (errors += data));
  const send = (obj) => proc.stdin.write(JSON.stringify(obj) + '\n');
  const collision = mode === 'collision';
  if (collision) send({ type: 'get_commands', id: 'discovery' });
  else send({ type: 'prompt', message: prompt });
  const events = [];
  let commands;
  let queued = false;
  for await (const line of createInterface({ input: proc.stdout })) {
    const e = JSON.parse(line);
    events.push(e.type);
    if (e.type === 'extension_error' || e.success === false) errors += line;
    if (e.id === 'discovery') {
      commands = e.data?.commands.filter(({ name }) => /^goal(?::|$)/.test(name));
      send({ type: 'prompt', id: 'qualified', message: prompt.replace('/goal ', '/goal:1 ') });
    }
    if (e.id === 'qualified') send({ type: 'prompt', id: 'collision', message: prompt });
    if (e.id === 'collision')
      send({ type: 'prompt', message: 'Unrelated user question', streamingBehavior: 'followUp' });
    if (mode === 'queued' && !queued && e.type === 'message_start' && e.message?.role === 'assistant') {
      queued = true;
      send({ type: 'prompt', message: 'Take a different direction', streamingBehavior: 'followUp' });
    }
    if (
      mode === 'abort' &&
      e.type === 'message_start' &&
      e.message?.role === 'assistant' &&
      !events.includes('agent_settled')
    )
      send({ type: 'abort' });
    if (mode === 'delay' && e.type === 'agent_end' && !events.includes('agent_settled'))
      send({ type: 'abort' });
    if (e.type === 'agent_settled') {
      if (mode === 'child' && events.filter((v) => v === 'agent_settled').length === 1) continue;
      if (
        ['abort', 'delay', 'override', 'ui'].includes(mode) &&
        events.filter((v) => v === 'agent_settled').length === 1
      )
        send({ type: 'prompt', message: 'Unrelated user question' });
      else proc.stdin.end();
    }
  }
  const [code] = await exit;
  assert.equal(code, 0, JSON.stringify({ events, errors }));
  assert.equal(errors, '');
  const trace = readFileSync(join(cwd, 'trace.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  return collision ? { trace, commands } : trace;
}

test('Pi: premature final answer gets one continuation and a separate tool-free verdict', async (t) => {
  const trace = await run(t, 'normal');
  const calls = trace.filter((e) => e.event === 'provider');
  assert.equal(calls.length, 2, JSON.stringify(trace));
  assert.match(calls[1].last, /Goal continuation/);
  assert.doesNotMatch(calls[1].last, /Goal checkpoint/);
  assert.equal(calls[1].last.match(/Pursue the following goal/g)?.length, 1);
  assert.equal(trace.filter((e) => e.event === 'judge' && !e.tools).length, 2);
  assert.equal(trace.at(-1).state.status, 'complete');
  assert.match(trace.at(-1).state.reason, /\bANSWER\b/);
  assert.equal(trace.at(-1).state.used, 1);
});

test('Pi RPC: duplicate /goal aliases are discoverable and invoking Goals does not reach the model', async (t) => {
  const { commands, trace } = await run(t, 'collision');
  assert.deepEqual(
    commands?.map(({ name, source }) => [name, source]),
    [
      ['goal:1', 'extension'],
      ['goal:2', 'extension'],
    ],
  );
  assert.match(commands[1].description, /Duplicate fixture command/);
  assert.equal(
    trace.some(({ event }) => event === 'duplicate-command'),
    false,
  );
  const calls = trace.filter(({ event }) => event === 'provider' || event === 'judge');
  assert.equal(calls.length, 1, JSON.stringify(trace));
  assert.match(calls[0].last, /Unrelated user question/);
  assert.equal(calls[0].hasNudge, false);
  assert.equal(
    trace.some(({ state }) => state !== undefined),
    false,
  );
});

test('Pi: a completion verdict without an evidence citation cannot complete the goal', async (t) => {
  const trace = await run(t, 'missing-citation');
  assert.ok(trace.some(({ event, index }) => event === 'judge' && index === 2));
  const { status, reason } = trace.at(-1).state;
  assert.equal(status, 'paused');
  assert.match(reason, /evidence citations/);
});

for (const mode of ['abort', 'delay', 'override'])
  test('Pi: no orphaned instruction after ' + mode, async (t) => {
    const trace = await run(t, mode);
    const calls = trace.filter((e) => e.event === 'provider');
    assert.equal(calls.length, 2, JSON.stringify(trace));
    assert.match(calls[1].last, /Unrelated user question/);
    assert.equal(calls[1].hasNudge, false);
    if (mode === 'delay') assert.ok(trace.some((e) => e.event === 'judge'));
    assert.equal(trace.at(-1).state.status, 'paused', JSON.stringify(trace));
    assert.equal(trace.at(-1).state.used, 0);
  });

test('Pi: a workflow name is just goal text; native child delivery precedes evaluation', async (t) => {
  const trace = await run(t, 'child', '/goal Fix until every Council score reaches 9.5');
  assert.deepEqual(
    trace.slice(0, 4).map((e) => e.event),
    ['provider', 'settled', 'provider', 'judge'],
  );
  assert.match(trace[1].state.reason, /Waiting/);
  assert.equal(trace[2].hasNudge, false);
  assert.match(trace[3].last, /Council score reaches 9.5/);
  assert.match(trace[3].last, /Reviewer: 9.2/);
  assert.equal(trace[4].hasNudge, true);
  assert.equal(trace.at(-1).state.status, 'stalled');
});

test('Pi: custom runner output can require another step even when the process succeeded', async (t) => {
  const trace = await run(t, 'ui', '/goal Verify the fixture after save and reload');
  const judges = trace.filter((e) => e.event === 'judge');
  assert.equal(judges.length, 2);
  assert.match(judges[0].last, /saved/);
  assert.doesNotMatch(judges[0].last, /reloaded-ok/);
  const packet = JSON.parse(JSON.parse(judges[1].last)[0].text.split('\n').at(-1));
  assert.deepEqual(
    packet.observations.map(({ id, excerpt }) => [id, excerpt]),
    [
      ['E1', 'saved'],
      ['E2', 'Second reply'],
      ['E3', 'reloaded-ok'],
    ],
  );
  assert.equal(packet.observations[1].continuationStarted, 1);
  const calls = trace.filter(({ event }) => event === 'provider');
  assert.equal(calls.length, 5, JSON.stringify(trace));
  assert.match(calls[2].last, /Goal continuation:/);
  assert.equal(calls[2].hasNudge, true);
  assert.match(calls[3].last, /reloaded-ok/);
  assert.equal(calls[3].hasNudge, true, JSON.stringify(calls[3]));
  for (const { roles } of calls) assert.doesNotMatch(roles.join(' '), /assistant assistant/);
  assert.match(calls[4].last, /Unrelated user question/);
  assert.equal(calls[4].hasNudge, false);
  assert.equal(trace.at(-1).state.status, 'complete');
  assert.match(trace.at(-1).state.reason, /\bE3\b/);
  assert.equal(trace.at(-1).state.used, 1);
});

test('Pi: queued human input takes precedence over automatic work', async (t) => {
  const trace = await run(t, 'queued');
  const calls = trace.filter((e) => e.event === 'provider');
  assert.equal(calls.length, 2, JSON.stringify(trace));
  assert.match(calls[1].last, /Take a different direction/);
  assert.equal(calls[1].hasNudge, false);
  assert.equal(trace.at(-1).state.status, 'paused');
});

test('Pi: a blocked verdict preserves the decision without a follow-up', async (t) => {
  const trace = await run(t, 'blocked');
  assert.equal(trace.at(-1).state.status, 'blocked');
  assert.equal(trace.at(-1).state.reason, 'Reviewer access required');
  assert.equal(trace.filter((e) => e.event === 'provider').length, 1);
  assert.equal(trace.filter((e) => e.event === 'judge').length, 1);
});

test('Pi: stall after two unchanged assessments', async (t) => {
  const trace = await run(t, 'stall');
  assert.deepEqual(trace.filter((e) => e.event === 'provider').map((e) => e.nudges), [0, 1, 1]);
  assert.equal(trace.at(-1).state.status, 'stalled', JSON.stringify(trace));
  assert.equal(trace.at(-1).state.used, 2);
});

test('Pi: native bash result satisfies the exact check, not a claim', async (t) => {
  const trace = await run(t, 'check', '/goal --check printf verified');
  assert.equal(trace.at(-1).state.status, 'complete', JSON.stringify(trace));
  assert.equal(trace.at(-1).state.proof.ok, true);
  assert.equal(
    trace.some((e) => e.event === 'judge'),
    false,
  );
});

test('Pi: failed native check cannot pass on a later assistant claim', async (t) => {
  const trace = await run(t, 'fail', '/goal --check exit 1');
  assert.equal(trace.at(-1).state.status, 'stalled', JSON.stringify(trace));
  assert.equal(trace.at(-1).state.proof.ok, false);
});

test('Pi: provider errors pause without an automatic retry by Goals', async (t) => {
  const trace = await run(t, 'error');
  assert.equal(trace.at(-1).state.status, 'paused', JSON.stringify(trace));
  assert.equal(trace.filter((e) => e.event === 'provider').length, 1);
});
