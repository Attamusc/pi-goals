import test from 'node:test';
import assert from 'node:assert/strict';
import { checkpoints, STATE } from '../checkpoints.mjs';
import { describe, inspector, widgetLines } from '../ui.mjs';

const goal = { status: 'active', objective: 'Fix the parser', used: 0, reason: 'Starting' };
const theme = { fg: (_, text) => text, bg: (_, text) => text, bold: (text) => text };
const columns = {
  visibleWidth: (line) => line.length,
  matchesKey: (data, key) => data === key,
  truncateToWidth: (text, width) => text.slice(0, width),
  wrapTextWithAnsi: (text, width) => text.match(new RegExp('.{1,' + width + '}', 'g')),
};

function panel(current, branch = [], rows = 30, view = () => describe(current, {})) {
  const screen = { terminal: { rows }, requestRender() {} };
  const keys = { matches: (data, key) => key === 'tui.select.' + data };
  const ui = {
    custom(create, options) {
      assert.equal(options.overlay, true);
      assert.equal(options.overlayOptions.anchor, 'center');
      return create(screen, theme, keys, (action) => action ?? 'closed');
    },
  };
  return inspector({ ui, sessionManager: { getBranch: () => branch } }, current, view, 12, columns);
}

test('inspector adapts, keeps criteria separate from proof and gates action keys', () => {
  const current = { ...goal, objective: 'Fix the parser\n- [ ] Keep API', check: 'test parser' };
  const component = panel(current);
  const wide = component.render(90).join('\n');
  assert.match(wide, /Criteria · as supplied/);
  assert.match(wide, /\[ \] Keep API/);
  assert.match(wide, /Last check · not verified/);
  assert.match(wide, /│/);
  assert.ok(component.render(28).every((line) => line.length <= 28 && !line.includes('│')));
  assert.equal(component.handleInput('r'), undefined);
  assert.equal(component.handleInput('p'), 'pause');
  const complete = panel({ ...current, status: 'complete' });
  assert.equal(complete.handleInput('r'), 'resume');
  assert.equal(complete.handleInput('e'), 'edit');
});

test('a replaced goal retires stale inspector actions', () => {
  let state = describe(goal, {});
  const component = panel(goal, [], 30, () => state);
  assert.match(component.render(70).join(' '), /Pause/);
  state = undefined;
  assert.match(component.render(70).join(' '), /Goal changed/);
  assert.equal(component.handleInput('p'), 'closed');
});

test('short terminal keeps controls and the outstanding criterion visible', () => {
  const combined = { ...goal, check: 'true', used: 1, proof: { ok: true }, reason: 'Need review' };
  assert.equal(describe(combined, {}).reason, 'Need review');
  const lines = panel(combined, [], 8).render(40);
  assert.ok(lines.length <= 6);
  assert.match(lines.join(' '), /Pause/);
  assert.match(lines.join(' '), /Close/);
});

test('the overlay keeps actions visible while scrolling and resizing', () => {
  const component = panel({ ...goal, objective: 'line\n'.repeat(80) + 'final line' });
  for (const width of [96, 42, 28]) {
    const lines = component.render(width);
    assert.match(lines[0], /^┏.*goal/);
    assert.ok(lines.every((line) => line.length <= width));
    assert.ok(lines.length <= 24);
    assert.match(lines.join(' '), /Pause/);
    assert.match(lines.join(' '), /↑↓/);
  }
  for (let i = 0; i < 100; i++) component.handleInput('down');
  assert.match(component.render(42).join(' '), /final line/);
  component.handleInput('h');
  assert.match(component.render(42)[0], /History/);
  component.handleInput('q');
  assert.match(component.render(42).join(' '), /final line/);
  assert.equal(component.handleInput('q'), 'closed');
});

test('history shows adjacent attempts, not tools, cleared goals or unrelated objectives', () => {
  const entry = (reason, version = 'a') => ({
    type: 'custom',
    customType: STATE,
    timestamp: '2026-12-13T18:03:04Z',
    data: { ...goal, version, reason },
  });
  const branch = [
    entry('before clear'),
    { type: 'custom', customType: STATE, data: null },
    entry('blocked'),
    entry('waiting', 'b'),
    entry('waiting', 'b'),
    { type: 'message', content: 'private transcript' },
    entry('token=private', 'b'),
  ];
  const rows = checkpoints(branch, goal);
  assert.deepEqual(
    rows.map((r) => r.reason),
    ['token=private', 'waiting', 'blocked'],
  );
  assert.deepEqual(checkpoints(branch, { ...goal, objective: 'different' }), []);
  assert.equal(
    checkpoints(
      Array.from({ length: 48 }, (_, i) => entry(String(i))),
      goal,
    ).length,
    32,
  );
  const component = panel(goal, branch);
  component.handleInput('h');
  const lines = component.render(80).join('\n');
  assert.match(lines, /Earlier attempt/);
  assert.doesNotMatch(lines, /private|before clear/);
  assert.equal(component.handleInput('c'), undefined);
  component.handleInput('cancel');
  assert.match(component.render(80).join('\n'), /Objective/);
  assert.equal(component.handleInput('c'), 'clear');
});

test('the widget reports observed progress, not a budget fraction', () => {
  for (const [state, expected] of [
    [{}, 'Awaiting evidence'],
    [{ waiting: 2 }, '2 results outstanding'],
    [{ judging: true }, 'Checking the objective'],
    [{ pending: true }, 'Continuing'],
    [{ checking: true }, 'Verifying the exact check'],
  ]) {
    const lines = widgetLines(describe(goal, state), 80, theme, columns);
    assert.equal(lines.length, 2);
    assert.ok(lines.join(' ').includes(expected));
    assert.doesNotMatch(lines.join(' '), /0\/12/);
  }
});

test('blocked expands, completion collapses, and display text is sanitized', () => {
  const problem = {
    ...goal,
    status: 'blocked',
    reason: 'Missing approval\ntoken=private\n\x1b[31mSTOP',
  };
  const lines = widgetLines(describe(problem, {}), 60, theme, columns);
  assert.match(lines.at(-1), /resume/);
  assert.doesNotMatch(lines.join(''), /private|\x1b|\n/);
  const done = describe({ ...problem, status: 'complete' }, { restored: true });
  assert.deepEqual(widgetLines(done, 80, theme, columns), [
    '✓ Complete · saved result · Fix the parser',
  ]);
  assert.ok(widgetLines(describe(problem, {}), 14, theme, columns).every((l) => l.length <= 14));
});
