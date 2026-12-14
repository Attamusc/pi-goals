import { checkpoints } from './checkpoints.mjs';
import { redact } from './evidence.mjs';

function plain(value) {
  return redact(value)
    .replace(/[\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim();
}

const hints = {
  blocked: 'Resolve the blocker, then /goal resume',
  stalled: 'Review the evidence or edit the goal · /goal',
  paused: '/goal resume starts a fresh budget',
};

export function describe(goal, { restored, waiting, judging, pending, checking }) {
  const { status, check, proof, used } = goal;
  let phase = status;
  let reason = goal.reason;
  if (status === 'active') {
    phase = 'working';
    if (waiting) {
      phase = 'waiting';
      reason = waiting + (waiting === 1 ? ' result outstanding' : ' results outstanding');
    } else if (judging) {
      phase = 'evaluating';
      reason = 'Checking the objective against evidence';
    } else if (pending) {
      phase = 'continuing';
    } else if (checking) {
      reason = 'Verifying the exact check';
    } else if (proof && !(proof.ok && goal.objective && used)) {
      reason = proof.ok ? 'Last check passed' : 'Last check failed';
    } else if (!used || reason.startsWith('Waiting for native results:')) {
      reason = check ? 'Exact check pending' : 'Awaiting evidence';
    }
  }
  return {
    phase,
    reason: plain(reason),
    subject: plain(goal.objective || check),
    hint: hints[status],
    saved: restored ? ' · saved result' : '',
    color: status === 'complete' ? 'success' : status === 'active' ? 'accent' : 'warning',
  };
}

export function widgetLines(view, width, theme, { truncateToWidth, wrapTextWithAnsi }) {
  const { phase, saved, reason, subject, hint, color } = view;
  const fit = (line) => truncateToWidth(line, width);
  const label = phase[0].toUpperCase() + phase.slice(1) + saved;
  if (phase === 'complete') return [fit(theme.fg(color, '✓ ' + label) + ' · ' + subject)];
  const lines = [fit(theme.fg(color, (hint ? '! ' : '◆ ') + label) + ' · ' + subject)];
  if (hint) {
    lines.push(...wrapTextWithAnsi(reason, Math.max(width, 1)).slice(0, 2).map(fit));
    lines.push(fit(theme.fg('muted', hint)));
  } else {
    lines.push(fit(theme.fg('muted', reason)));
  }
  return lines;
}

function summary(goal, state, width, theme, { visibleWidth, wrapTextWithAnsi }) {
  const split = width >= 84;
  const left = split ? Math.floor(width / 2) : width;
  const right = split ? width - left - 3 : width;
  const heading = (label) => theme.fg('muted', label);
  const wrap = (value, size) => wrapTextWithAnsi(plain(value), Math.max(1, size));
  const objective = [];
  const criteria = [];
  for (const line of goal.objective?.split('\n') ?? []) {
    const item = /^\s*[-*] (\[[ xX]\]\s+.+)/.exec(line);
    if (item) criteria.push(...wrap(item[1], right));
    else if (line.trim()) objective.push(...wrap(line, left));
  }
  const details = [];
  if (objective.length) details.push(heading('Objective'), ...objective, '');
  if (goal.check) {
    const result = goal.proof ? (goal.proof.ok ? 'passed' : 'failed') : 'not verified';
    details.push(heading('Last check · ' + result), ...wrap(goal.check, left), '');
  }
  const evidence = [
    ...(criteria.length ? [heading('Criteria · as supplied'), ...criteria, ''] : []),
    heading('Assessment'),
    ...wrap(state.reason, right),
    ...(state.hint ? ['', ...wrap(state.hint, right)] : []),
  ];
  if (!split || !details.length) return [...details, ...evidence];
  return Array.from({ length: Math.max(details.length, evidence.length) }, (_, i) => {
    const line = details[i] ?? '';
    return (
      line +
      ' '.repeat(Math.max(0, left - visibleWidth(line))) +
      theme.fg('dim', ' │ ') +
      (evidence[i] ?? '')
    );
  });
}

const checkpointTime = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function historyLines(rows, width, theme, wrap) {
  if (!rows.length) return ['No saved checkpoints on this branch.'];
  const lines = [];
  for (const [i, row] of rows.entries()) {
    if (i && row.version !== rows[i - 1].version)
      lines.push(theme.fg('dim', '── Earlier attempt ──'));
    const when = checkpointTime.format(new Date(row.timestamp));
    lines.push(theme.fg('accent', plain(row.status) + ' · ' + when));
    lines.push(...wrap(plain(row.reason), Math.max(1, width)), '');
  }
  return lines;
}

function frame(title, body, footer, width, theme, { truncateToWidth, visibleWidth }) {
  const border = (text) => theme.fg('borderAccent', text);
  const shadow = theme.fg('dim', '░');
  const heading = truncateToWidth(title, width);
  const row = (text) => {
    const line = truncateToWidth(text, width);
    const padded = ' ' + line + ' '.repeat(width - visibleWidth(line) + 1);
    return border('┃') + theme.bg('customMessageBg', padded) + border('┃') + shadow;
  };
  const rule = '━'.repeat(width + 2);
  return [
    border('┏━') +
      theme.bold(heading) +
      border('━'.repeat(width - visibleWidth(heading) + 1) + '┓'),
    ...body.map(row),
    border('┣' + rule + '┫') + shadow,
    ...footer.map(row),
    border('┗' + rule + '┛') + shadow,
    theme.fg('dim', '  ' + '░'.repeat(width + 3)),
  ];
}

export function inspector(ctx, goal, view, max, kit) {
  const { matchesKey, wrapTextWithAnsi } = kit;
  const create = (screen, theme, keys, done) => {
    let history;
    const offsets = { summary: 0, history: 0 };
    const page = () => (history ? 'history' : 'summary');
    const active = goal.status === 'active';
    const primary = goal.status === 'complete' ? 'Revalidate' : 'Resume';
    return {
      invalidate() {},
      render(columns) {
        const width = Math.max(1, columns - 5);
        const state = view();
        if (!state)
          return [kit.truncateToWidth('Goal changed · Esc to close, /goal to reopen', columns)];
        const title = history
          ? theme.fg('accent', ' /goal · History · newest first ')
          : theme.fg(state.color, ' /goal · ' + state.phase + state.saved + ' ');
        const remaining = Math.max(0, Math.ceil((goal.deadline - Date.now()) / 60000));
        const budget =
          goal.used + '/' + max + ' follow-ups' + (active ? ' · ' + remaining + 'm left' : '');
        const actions = history
          ? '↑↓ Scroll · Esc/q Inspector'
          : (active ? 'P Pause' : 'R ' + primary + ' · E Edit') +
            ' · H History · C Clear · Esc/q Close';
        const footer = wrapTextWithAnsi(actions, Math.max(1, width)).map((line) =>
          theme.fg('accent', line),
        );
        const body = history
          ? historyLines(history, width, theme, wrapTextWithAnsi)
          : summary(goal, state, width, theme, kit);
        const limit = Math.max(1, Math.floor(screen.terminal.rows * 0.8));
        const compact = limit < footer.length + 6 || columns < 12;
        const height = Math.max(1, limit - footer.length - (compact ? 1 : 5));
        const position = Math.max(0, Math.min(offsets[page()], body.length - height));
        offsets[page()] = position;
        const scroll =
          body.length > height ? '↑↓ ' + (position + 1) + '/' + body.length + ' · ' : '';
        const status = scroll + (history ? history.length + ' saved checkpoints' : budget);
        if (compact) {
          return [title, ...body.slice(position, position + height), ...footer]
            .slice(-limit)
            .map((line) => kit.truncateToWidth(line, columns));
        }
        return frame(
          title,
          [...body.slice(position, position + height), theme.fg('muted', status)],
          footer,
          width,
          theme,
          kit,
        );
      },
      handleInput(data) {
        if (!view()) return done();
        if (keys.matches(data, 'tui.select.cancel') || matchesKey(data, 'q')) {
          if (!history) return done();
          history = undefined;
        } else if (matchesKey(data, 'h')) {
          history = history ? undefined : checkpoints(ctx.sessionManager.getBranch(), goal);
          offsets.history = 0;
        } else if (keys.matches(data, 'tui.select.up')) offsets[page()]--;
        else if (keys.matches(data, 'tui.select.down')) offsets[page()]++;
        else if (history) return;
        else if (active && matchesKey(data, 'p')) return done('pause');
        else if (!active && matchesKey(data, 'r')) return done('resume');
        else if (!active && matchesKey(data, 'e')) return done('edit');
        else if (matchesKey(data, 'c')) return done('clear');
        else return;
        screen.requestRender();
      },
    };
  };
  return ctx.ui.custom(create, {
    overlay: true,
    overlayOptions: { width: 96, maxHeight: '80%', anchor: 'center', margin: 1 },
  });
}

export async function manage(ctx, goal, view, max, kit, cmd) {
  if (!goal) return;
  if (!cmd) {
    cmd = await inspector(ctx, goal, view, max, kit);
    if (!cmd) return;
    if (
      cmd === 'clear' &&
      !(await ctx.ui.confirm('Clear this goal?', 'This does not stop running jobs.'))
    )
      return;
    if (
      cmd === 'resume' &&
      !(await ctx.ui.confirm('Start a fresh pursuit?', 'This can run tools and use model calls.'))
    )
      return;
  }
  if (cmd !== 'edit') return cmd;
  const spec = [goal.check && '--check ' + goal.check, goal.objective].filter(Boolean).join(' :: ');
  const edited = await ctx.ui.editor('Edit goal · submit to start a fresh pursuit', spec);
  if (edited?.trim()) return 'edit ' + edited.trim();
}
