import { createAssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
import { appendFileSync } from 'node:fs';

export default function (pi) {
  const mode = process.env.FIXTURE_MODE;
  const log = (data) => appendFileSync('trace.jsonl', JSON.stringify(data) + '\n');
  let turns = 0,
    judgments = 0;
  if (mode === 'collision') {
    pi.registerCommand('goal', {
      description: 'Duplicate fixture command',
      handler: async (args) => log({ event: 'duplicate-command', args }),
    });
  }
  if (mode === 'override') pi.on('agent_before_settle', () => ({ continue: false }));
  const childCount = Symbol.for('pi-interactive-subagents.direct-child-count-provider.v1');
  if (mode === 'child') {
    globalThis[childCount] = () => 0;
    pi.on('agent_start', () => {
      if (!turns) globalThis[childCount] = () => 1;
    });
  }
  pi.on('agent_settled', (event, ctx) => {
    const entry = ctx.sessionManager.getBranch().findLast((e) => e.customType === 'pi-goals.state.v1');
    log({ event: 'settled', aborted: event.aborted, state: entry?.data });
    if (mode === 'child' && turns === 1) {
      globalThis[childCount] = () => 0;
      pi.sendMessage(
        {
          customType: 'subagent_result',
          content: 'Reviewer: 9.2/10. Missing regression test.',
          display: true,
        },
        { triggerTurn: true, deliverAs: 'steer' },
      );
    }
  });
  pi.registerProvider('fixture', {
    name: 'Offline',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'fixture',
    models: [
      {
        id: 'offline',
        name: 'Offline',
        reasoning: false,
        input: ['text'],
        contextWindow: 100000,
        maxTokens: 2000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context, options) {
      const stream = createAssistantMessageEventStream();
      const message = {
        role: 'assistant',
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        stopReason: 'stop',
        timestamp: Date.now(),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      const last = JSON.stringify(context.messages.at(-1)?.content ?? '');
      const judging = last.includes('Goal evaluator.');
      const index = judging ? ++judgments : ++turns;
      log({
        event: judging ? 'judge' : 'provider',
        index,
        last,
        hasNudge: JSON.stringify(context.messages).includes('Goal continuation:'),
        nudges: JSON.stringify(context.messages).split('Goal continuation:').length - 1,
        roles: context.messages.map((m) => m.role),
        tools: getCurrentTools(context.messages).length,
      });
      queueMicrotask(async () => {
        stream.push({ type: 'start', partial: message });
        if (mode === 'abort' && !judging && index === 1) {
          await new Promise((resolve) =>
            options.signal.aborted
              ? resolve()
              : options.signal.addEventListener('abort', resolve, { once: true }),
          );
          message.stopReason = 'aborted';
          stream.push({ type: 'error', reason: 'aborted', error: message });
          stream.end(message);
          return;
        }
        if (mode === 'error' && !judging) {
          message.stopReason = 'error';
          message.errorMessage = 'Synthetic terminal failure';
          stream.push({ type: 'error', reason: 'error', error: message });
          stream.end(message);
          return;
        }
        if (mode === 'queued' && !judging && index === 1)
          await new Promise((resolve) => setTimeout(resolve, 150));
        if (mode === 'delay' && judging && index === 1)
          await new Promise((resolve) => setTimeout(resolve, 300));
        if (
          !judging &&
          ((mode === 'check' && index === 2) ||
            (mode === 'fail' && index === 1) ||
            (mode === 'ui' && [1, 3].includes(index)))
        ) {
          const call = {
            type: 'toolCall',
            id: 'check-' + index,
            name: 'bash',
            arguments: {
              command:
                mode === 'ui'
                  ? index === 1
                    ? 'printf saved'
                    : 'printf reloaded-ok'
                  : mode === 'fail'
                    ? 'exit 1'
                    : 'printf verified',
            },
          };
          message.stopReason = 'toolUse';
          message.content.push(call);
          stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
          stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: call, partial: message });
        } else {
          const text = judging
            ? JSON.stringify(mode === 'blocked' ? {
                status: 'blocked',
                reason: 'Reviewer access required',
              } : {
                status:
                  mode === 'child' && index > 1
                    ? 'stalled'
                    : mode === 'ui'
                      ? last.includes('reloaded-ok')
                        ? 'complete'
                        : 'continue'
                      : index === 1 || mode === 'stall'
                        ? 'continue'
                        : 'complete',
                citations:
                  mode === 'missing-citation' ? undefined : mode === 'ui' ? ['E1', 'E3'] : ['ANSWER'],
                reason:
                  mode === 'child'
                    ? 'E1: hardware-independent review still below target'
                    : mode === 'ui'
                      ? last.includes('reloaded-ok')
                        ? 'E1: save verified; E3: reload verified'
                        : 'E1: saved, not reloaded'
                      : index === 1 || mode === 'stall'
                        ? 'The requested paragraph is missing'
                        : mode === 'missing-citation'
                          ? 'The requested paragraph was delivered'
                          : 'ANSWER: the requested paragraph was delivered',
              })
            : index === 1 || mode === 'stall'
              ? 'All done!'
              : mode === 'ui'
                ? 'Second reply'
                : 'Rain falls when water droplets in clouds grow heavy enough to drop.';
          message.content.push({ type: 'text', text });
          stream.push({ type: 'text_start', contentIndex: 0, partial: message });
          stream.push({ type: 'text_delta', contentIndex: 0, delta: text, partial: message });
          stream.push({ type: 'text_end', contentIndex: 0, content: text, partial: message });
        }
        stream.push({ type: 'done', reason: message.stopReason, message });
        stream.end();
      });
      return stream;
    },
  });
}
