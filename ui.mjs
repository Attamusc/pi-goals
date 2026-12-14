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
    } else if (proof) {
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
