import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, widgetLines } from '../ui.mjs';

const goal = { status: 'active', objective: 'Fix the parser', used: 0, reason: 'Starting' };
const theme = { fg: (_, text) => text };
const columns = {
  truncateToWidth: (text, width) => text.slice(0, width),
  wrapTextWithAnsi: (text, width) => text.match(new RegExp('.{1,' + width + '}', 'g')),
};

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
