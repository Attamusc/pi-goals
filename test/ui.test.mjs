import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, inspector, widgetLines } from '../ui.mjs';

const goal = { status: 'active', objective: 'Fix the parser', used: 0, reason: 'Starting' };
const theme = { fg: (_, text) => text };
const columns = {
  visibleWidth: (line) => line.length,
  matchesKey: (data, key) => data === key,
  truncateToWidth: (text, width) => text.slice(0, width),
  wrapTextWithAnsi: (text, width) => text.match(new RegExp('.{1,' + width + '}', 'g')),
};

function panel(current) {
  const screen = { terminal: { rows: 30 }, requestRender() {} };
  const keys = { matches: (data, key) => key === 'tui.select.' + data };
  const ui = { custom: (create) => create(screen, theme, keys, (action) => action) };
  return inspector({ ui }, current, () => describe(current, {}), 12, columns);
}

test('inspector adapts, keeps criteria separate from proof and gates action keys', () => {
  const current = { ...goal, objective: 'Fix the parser\n- [ ] Keep API', check: 'test parser' };
  const component = panel(current);
  const wide = component.render(90).join('\n');
  assert.match(wide, /Criteria · as supplied/);
  assert.match(wide, /Keep API/);
  assert.match(wide, /Last check · not verified/);
  assert.match(wide, /│/);
  assert.ok(component.render(28).every((line) => line.length <= 28 && !line.includes('│')));
  assert.equal(component.handleInput('r'), undefined);
  assert.equal(component.handleInput('p'), 'pause');
  const complete = panel({ ...current, status: 'complete' });
  assert.equal(complete.handleInput('r'), 'resume');
  assert.equal(complete.handleInput('e'), 'edit');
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
