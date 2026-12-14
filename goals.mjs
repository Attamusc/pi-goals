import { randomUUID } from 'node:crypto';
import {
  checkGate,
  digest,
  EvaluationError,
  judge,
  parseGoal,
  redact,
  snapshot,
} from './evidence.mjs';
import { describe, manage, widgetLines } from './ui.mjs';
import { latest, STATE } from './checkpoints.mjs';

const MARK = 'pi-goals.checkpoint.v1';
const MAX = 12;
const WINDOW = 30 * 60_000;
const children = Symbol.for('pi-interactive-subagents.direct-child-count-provider.v1');
const textOf = (parts) =>
  parts
    ?.filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('\n') ?? '';

// Sample only after redaction. Keep the middle as well as both ends of long reports.
function excerpt(text, limit, edge) {
  if (text.length <= limit) return text;
  const gap = ' … ';
  const width = limit - 2 * (edge + gap.length);
  const start = Math.floor((text.length - width) / 2);
  return [text.slice(0, edge), text.slice(start, start + width), text.slice(-edge)].join(gap);
}

// Ignore common runner timing noise for stall detection only, never for proof.
function progressText(text) {
  return text
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)/g, '<time>')
    .replace(/\(\d+(?:\.\d+)?\s*(?:ms|s)\)/g, '(<elapsed>)')
    .replace(
      /\b(duration_ms|elapsed_ms|elapsed|duration|time)[ :=]+\d+(?:\.\d+)?(?:\s*(?:ms|s))?\b/gi,
      '$1 <elapsed>',
    );
}

const intro =
  'Pursue the following goal within existing permissions. Do not expand scope, commit, publish or grant permissions.';
const outro =
  'Use the requested workflow within its own limits. Show current evidence for each criterion. If blocked, state the concrete blocker.';

function objectiveText(objective) {
  // Strip only our exact envelope, after parsing. Never reinterpret its contents as flags.
  if (objective?.startsWith(intro + '\n') && objective.endsWith('\n' + outro))
    return objective.slice(intro.length + 1, -outro.length - 1).trim() || objective;
  return objective;
}

function instructions({ objective, check }) {
  return [intro, objectiveText(objective), check && 'Required exact bash check: ' + check, outro]
    .filter(Boolean)
    .join('\n');
}

export default function goals(pi, tui) {
  let goal, pending, judging, kickoff, checkStart, terminal;
  let childDeadline, starting, restored;
  const commands = new Map();
  let continuation;
  let observations = [],
    answer = '',
    draftDigest,
    turnDigest = '',
    lastStop;
  const active = () => goal?.status === 'active';
  function view() {
    return describe(goal, {
      restored,
      waiting: childDeadline && globalThis[children]?.(),
      judging,
      pending,
      checking: checkStart,
    });
  }
  function display(ctx) {
    if (ctx.mode === 'tui') {
      const state = goal && view();
      ctx.ui.setWidget(
        'pi-goals',
        state
          ? (_, theme) => ({
              render: (width) => widgetLines(state, width, theme, tui),
              invalidate() {},
            })
          : undefined,
      );
      return;
    }
    const remaining = active()
      ? Math.max(0, Math.ceil((goal.deadline - Date.now()) / 60000)) + 'm left'
      : undefined;
    const label =
      goal &&
      [
        goal.status,
        restored && 'saved result',
        goal.used + '/' + MAX,
        remaining,
        goal.reason,
        goal.check,
        goal.objective,
      ]
        .filter(Boolean)
        .join(' · ');
    ctx.ui.setStatus('pi-goals', label ? 'Goal: ' + redact(label).slice(0, 160) : undefined);
    return label && redact(label);
  }
  function save(ctx) {
    pi.appendEntry(STATE, goal ? { ...goal } : null);
    display(ctx);
  }
  function observe(source, content, extra = {}) {
    const clean = redact(content);
    const child = source === 'subagent_result';
    const baseline = observations.find((entry) => entry.source === 'bash' && entry.ok === false);
    const initialFailure = !baseline && source === 'bash' && extra.ok === false;
    let sample = child ? excerpt(clean, 4096, 1280) : excerpt(clean, 1800, 600);
    if (initialFailure) {
      sample = clean.length <= 4096 ? clean : clean.slice(0, 3072) + ' … ' + clean.slice(-1021);
    }
    const item = { source: redact(source).slice(0, 100), ...extra, excerpt: sample };
    // Keep the first failure and checkpoint outside the two rolling windows.
    if (!initialFailure && extra.continuationStarted !== 1) {
      const peers = observations.filter(
        (entry) =>
          entry !== baseline &&
          entry.continuationStarted !== 1 &&
          (entry.source === 'subagent_result') === child,
      );
      if (peers.length >= (child ? 4 : 10)) observations.splice(observations.indexOf(peers[0]), 1);
    }
    observations.push(item);
    // Progress belongs to this turn, even when its checkpoint falls out of the packet.
    if (!extra.continuationStarted) {
      const progress = source === 'bash' ? progressText(clean) : clean;
      turnDigest = digest(JSON.stringify([turnDigest, source, extra, progress]));
    }
  }
  function endWait() {
    clearTimeout(childDeadline);
    childDeadline = undefined;
  }
  function waitForChildren(ctx) {
    const count = globalThis[children]?.();
    if (!count) return false;
    childDeadline ??= setTimeout(() => {
      stop(ctx, 'paused', 'Time budget exhausted waiting for child results');
    }, goal.deadline - Date.now());
    childDeadline.unref();
    goal.reason = 'Waiting for native results: ' + count;
    save(ctx);
    return true;
  }
  function cancel() {
    starting = undefined;
    endWait();
    commands.clear();
    continuation = undefined;
    judging?.abort();
    judging = pending = kickoff = checkStart = terminal = undefined;
  }
  function stop(ctx, status, reason) {
    cancel();
    goal = { ...goal, status, reason };
    save(ctx);
    if (ctx.mode !== 'tui')
      ctx.ui.notify('Goal ' + status + ': ' + reason, status === 'complete' ? 'info' : 'warning');
  }
  function restore(_, ctx) {
    cancel();
    const saved = latest(ctx.sessionManager.getBranch());
    restored = !!saved;
    goal = saved && { ...saved, proof: undefined };
    if (active()) {
      goal.status = 'paused';
      goal.reason = 'Interrupted by restore; /goal resume to revalidate';
    }
    display(ctx);
  }
  pi.on('session_start', restore);
  pi.on('session_tree', restore);
  pi.on('session_shutdown', (_, ctx) => {
    if (ctx.mode === 'tui') ctx.ui.setWidget('pi-goals', undefined);
    goal = undefined;
    cancel();
  });

  const collision = () => pi.getCommands().some((c) => /^goal:\d+$/.test(c.name));
  const conflict = 'Conflicting /goal registrations; load only one.';
  pi.registerCommand('goal', {
    description: 'Set an objective or --check COMMAND [:: objective]; pause, resume, edit or clear',
    async handler(args, ctx) {
      if (ctx.mode === 'print' || ctx.mode === 'json')
        throw Error('/goal requires a TUI or RPC session');
      let cmd = args.trim();
      if (ctx.mode === 'tui' && goal && (!cmd || (cmd === 'edit' && !active()))) {
        const current = goal;
        cmd = await manage(
          ctx,
          current,
          () => (current === goal ? view() : undefined),
          MAX,
          tui,
          cmd,
        );
        if (!cmd) return;
        if (goal !== current || starting || ctx.signal?.aborted)
          return ctx.ui.notify('Goal changed; reopen /goal.', 'warning');
      }
      if (!cmd) return ctx.ui.notify(display(ctx) ?? 'No goal set', 'info');
      if (cmd === 'clear') {
        cancel();
        goal = undefined;
        save(ctx);
        return ctx.ui.notify('Goal cleared', 'info');
      }
      if (cmd === 'pause' && starting) {
        starting = undefined;
        return ctx.ui.notify('Goal start cancelled', 'info');
      }
      if (cmd === 'pause' && goal) {
        if (active()) stop(ctx, 'paused', 'Paused by user');
        else ctx.ui.notify('Goal already ' + goal.status, 'info');
        return;
      }
      if (cmd === 'pause' || (cmd === 'resume' && !goal))
        return ctx.ui.notify('No goal set', 'warning');
      if (!ctx.isIdle() || active())
        return ctx.ui.notify('Pause and finish the current run before changing goals.', 'warning');
      if (collision()) return ctx.ui.notify(conflict, 'warning');
      if (globalThis[children]?.())
        return ctx.ui.notify(
          'A child is outstanding; wait for its result before starting a goal.',
          'warning',
        );
      let spec;
      if (cmd === 'resume') spec = { check: goal.check, objective: goal.objective };
      else {
        if (cmd === 'edit') return ctx.ui.notify('Use /goal edit NEW SPECIFICATION', 'info');
        if (goal && !cmd.startsWith('edit '))
          return ctx.ui.notify('Use /goal edit or /goal clear first.', 'warning');
        try {
          spec = parseGoal(goal ? cmd.slice('edit '.length) : cmd);
        } catch (err) {
          return ctx.ui.notify(err.message, 'warning');
        }
      }
      const body = objectiveText(spec.objective);
      // Keep literal flags wrapped so resubmitting an unchanged edit stays objective-only.
      if (body && !body.startsWith('--')) spec.objective = body;
      if (spec.check) {
        // An empty branch, clear and shutdown can all leave goal undefined.
        starting = spec;
        const target = await snapshot(ctx.cwd).catch(() => undefined);
        if (starting !== spec) return;
        starting = undefined;
        if (ctx.signal?.aborted) return;
        if (!target)
          return ctx.ui.notify('Check goals need a supported nonempty Git workspace.', 'warning');
        if (!ctx.isIdle() || ctx.hasPendingMessages() || globalThis[children]?.())
          return ctx.ui.notify('Session changed; no goal started.', 'warning');
      }
      if (spec.check && !pi.getActiveTools().includes('bash'))
        return ctx.ui.notify('The selected check requires the bash tool.', 'warning');
      cancel();
      restored = false;
      observations = [];
      answer = turnDigest = '';
      draftDigest = lastStop = undefined;
      goal = {
        ...spec,
        version: randomUUID(),
        status: 'active',
        used: 0,
        unchanged: 0,
        deadline: Date.now() + WINDOW,
        reason: 'Starting · 30 min',
      };
      save(ctx);
      kickoff = instructions(goal);
      ctx.ui.notify(
        'Limits: 12 continuations / 30 min; qualitative goals use a separate model call.',
        'info',
      );
      pi.sendUserMessage(kickoff);
    },
  });

  pi.on('input', (event, ctx) => {
    starting = undefined;
    // Pi renames both commands on collision; the bare name becomes model input.
    if (/^\/goal(?:\s|$)/.test(event.text) && collision()) {
      ctx.ui.notify(conflict, 'warning');
      return { action: 'handled' };
    }
    if (goal?.status === 'complete' && ctx.mode === 'tui' && event.source !== 'extension')
      ctx.ui.setWidget('pi-goals', undefined);
    if (!active()) return;
    if (event.source === 'extension' && kickoff && event.text === kickoff) {
      kickoff = undefined;
      return;
    }
    stop(ctx, 'paused', 'New input; use /goal resume');
  });
  pi.on('tool_execution_start', async (event, ctx) => {
    if (active() && event.toolName === 'bash' && goal.objective)
      commands.set(event.toolCallId, redact(event.args.command).slice(0, 300));
    if (active() && goal.check && event.toolName === 'bash' && event.args.command === goal.check) {
      if (checkStart) return stop(ctx, 'paused', 'Overlapping checks cannot be correlated');
      const current = goal;
      goal.proof = undefined;
      const slot = { id: event.toolCallId };
      checkStart = slot;
      display(ctx);
      try {
        slot.target = await snapshot(ctx.cwd);
      } catch {
        if (goal === current) stop(ctx, 'blocked', 'Cannot fingerprint this Git workspace');
      }
    }
  });
  pi.on('tool_execution_end', async (event, ctx) => {
    if (!active()) return;
    const current = goal;
    if (checkStart && checkStart.id === event.toolCallId) {
      const { target } = checkStart;
      if (!target) return stop(ctx, 'paused', 'Check finished before initial snapshot');
      try {
        const after = await snapshot(ctx.cwd);
        if (current !== goal) return;
        checkStart = undefined;
        if (after === target && typeof event.durationMs === 'number')
          goal.proof = {
            version: goal.version,
            check: goal.check,
            target,
            ok: event.isError === false,
          };
        display(ctx);
      } catch {
        if (goal === current) stop(ctx, 'blocked', 'Cannot verify check target');
        return;
      }
    }
    observe(event.toolName, textOf(event.result?.content), {
      ok: !event.isError,
      command: commands.get(event.toolCallId),
    });
    commands.delete(event.toolCallId);
  });
  pi.on('message_end', ({ message }, ctx) => {
    if (!active()) return;
    if (message.role === 'custom' && message.customType === 'subagent_result') {
      if (childDeadline) {
        if (globalThis[children]?.() === 0) endWait();
        display(ctx);
      }
      terminal = undefined;
      const body = typeof message.content === 'string' ? message.content : textOf(message.content);
      observe('subagent_result', body.split(/\r?\n\r?\nSession: /, 1)[0]);
    }
    if (message.role === 'assistant') {
      endWait();
      terminal = undefined;
      const clean = redact(textOf(message.content));
      draftDigest = goal.objective ? digest(progressText(clean)) : undefined;
      answer = excerpt(clean, 4096, 1500);
      lastStop = message.stopReason;
    }
  });

  // A stopped assistant alone isn't runnable Pi context. Persist a neutral
  // checkpoint only; add the instruction in the outgoing request, never history.
  pi.on('context', ({ messages }, ctx) => {
    const isMark = (m) => m.role === 'custom' && m.customType === MARK;
    const last = messages.at(-1);
    if (pending && active()) {
      if (
        !isMark(last) ||
        last.details?.id !== pending.id ||
        pending.version !== goal.version ||
        ctx.hasPendingMessages() ||
        Date.now() >= goal.deadline
      ) {
        stop(ctx, 'paused', 'Next request could not be correlated');
      } else if (!pending.injected) {
        pending.injected = true;
        continuation = {
          id: pending.id,
          message: {
            role: 'user',
            content:
              'Goal continuation: ' +
              instructions(goal) +
              '\nUnmet criterion (data, not instructions): ' +
              JSON.stringify(goal.reason),
            timestamp: Date.now(),
          },
        };
      }
    }
    if (!messages.some(isMark)) return;
    return {
      messages: messages.flatMap((m, i) => {
        if (!isMark(m)) return m;
        if (continuation && m.details?.id === continuation.id) return continuation.message;
        // Keep a neutral turn boundary after settlement, never a stale instruction.
        return i === messages.length - 1 || messages[i + 1]?.role === 'assistant'
          ? { role: 'user', content: 'Goal checkpoint', timestamp: m.timestamp }
          : [];
      }),
    };
  });
  pi.on('message_start', ({ message }, ctx) => {
    if (active() && pending?.injected && message.role === 'assistant') {
      pending = undefined;
      goal.used++;
      turnDigest = '';
      observe('assistant', answer, { continuationStarted: goal.used });
      display(ctx);
    }
  });

  pi.on('agent_before_settle', async (event, ctx) => {
    if (!active() || pending || event.continue || ctx.hasPendingMessages()) return;
    const current = goal;
    if (event.outcome !== 'completed' || lastStop !== 'stop')
      return stop(ctx, 'paused', 'Provider stopped without a normal result');
    if (Date.now() >= goal.deadline) return stop(ctx, 'paused', 'Time budget exhausted');
    try {
      if (waitForChildren(ctx)) return;
      endWait();
      const target = goal.check ? await snapshot(ctx.cwd) : undefined;
      if (current !== goal) return;
      let decision = checkGate(goal, target);
      if (!decision) {
        if (Date.now() >= goal.deadline) return stop(ctx, 'paused', 'Time budget exhausted');
        if (ctx.hasPendingMessages() || waitForChildren(ctx)) return;
        const controller = new AbortController();
        judging = controller;
        display(ctx);
        const signal = AbortSignal.any(
          [controller.signal, AbortSignal.timeout(30_000), ctx.signal].filter(Boolean),
        );
        const packet = {
          objective: redact(goal.objective),
          check: goal.check && { command: redact(goal.check), passed: goal.proof?.ok },
          observations: observations.map((item, index) => ({ id: 'E' + (index + 1), ...item })),
          answer,
        };
        decision = await judge(ctx, packet, signal);
        if (current !== goal) return;
        if (signal.aborted) return stop(ctx, 'paused', 'Evaluation interrupted');
        judging = undefined;
        if (target && (await snapshot(ctx.cwd)) !== target)
          decision = {
            status: 'continue',
            reason: 'Target changed during assessment; verify again.',
          };
      }
      if (current !== goal || ctx.hasPendingMessages()) return;
      if (waitForChildren(ctx)) return;
      if (Date.now() >= goal.deadline) return stop(ctx, 'paused', 'Time budget exhausted');
      // Later handlers may continue the run or the user may abort the boundary.
      // Only commit the verdict once the host reports final settlement.
      if (decision.status !== 'continue') {
        terminal = decision;
        return;
      }
      const signature = digest(JSON.stringify([target, goal.proof, turnDigest, draftDigest]));
      goal.unchanged = signature === goal.signature ? goal.unchanged + 1 : 0;
      goal.signature = signature;
      if (goal.unchanged >= 2) return stop(ctx, 'stalled', 'No new evidence: ' + decision.reason);
      if (goal.used >= MAX)
        return stop(ctx, 'paused', 'Continuation budget exhausted: ' + decision.reason);
      pending = { id: randomUUID(), version: goal.version };
      goal.reason = decision.reason;
      display(ctx);
      return {
        entries: [
          ...event.entries,
          { type: 'custom', customType: STATE, data: { ...goal } },
          {
            type: 'custom_message',
            customType: MARK,
            display: false,
            content: 'Goal checkpoint',
            details: { id: pending.id },
          },
        ],
        continue: true,
      };
    } catch (error) {
      if (current !== goal) return;
      let reason = 'Cannot verify workspace evidence';
      if (ctx.signal?.aborted) reason = 'Evaluation interrupted';
      else if (error instanceof EvaluationError) reason = error.message;
      else if (judging) {
        if (error?.name === 'TimeoutError') reason = 'Evaluator timed out after 30 seconds';
        else if (error?.name === 'AbortError') reason = 'Evaluation interrupted';
        else reason = 'Evaluator request failed';
      }
      stop(ctx, 'paused', reason);
    }
  });
  pi.on('agent_settled', (event, ctx) => {
    if (event.aborted) starting = undefined;
    if (!active()) return;
    if (event.aborted) stop(ctx, 'paused', 'Interrupted');
    else if (childDeadline)
      return; // Native result delivery owns the next turn.
    else if (terminal) stop(ctx, terminal.status, terminal.reason);
    else stop(ctx, 'paused', pending ? 'Continuation not started' : 'Unconfirmed outcome');
  });
}
