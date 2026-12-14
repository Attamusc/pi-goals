# Pi Goals

A session-local `/goal` extension for Pi 1.10.0. When Pi would stop, check the result and ask for one more turn if there's still justified work. Ordinary prompts don't set goals.

## Try it without installing

From the project you want to work on, launch a fresh interactive Pi:

```sh
pi -e ~/projects/github.com/attamusc/pi-goals/index.mjs
```

Try one of these examples:

```text
/goal --check npm run lint :: Fix lint errors without relaxing rules or adding suppressions.
/goal Use the UI runner to save a fixture note, reload it, and verify the same text is still visible.
/goal Fix confirmed issues until each required Council reviewer scores the final change at least 9.5/10.
/goal --check node --test :: Fix the parser regression without changing its public API.
/goal Explain the race in the request queue with a minimal reproducer. Do not edit files.
```

- **Check only:** Use a standalone ` :: ` to separate the command from an optional objective. Namespaced arguments like `cargo test parser::tests` work as-is. The sole condition is a successful Pi Bash tool result for the exact selected command, with unchanged target bytes around the check and at assessment. Use a check you know is safe to repeat. Goals never runs a shell command supplied by a judge. The agent still has your normal tools and permissions. A check alone is not permission to expand the task.
- **Objective only:** A separate tool-free request to the current configured model judges the objective against the latest answer and ordered excerpts of recent evidence. The evaluator is told to treat evidence as untrusted data, not instructions. Completion requires a separate list of citations to tool or child observations in the packet. Unknown IDs are rejected. Error codes like `E501` in the explanation aren't interpreted as citations. For a purely written deliverable with no external observations, the judge can cite `ANSWER`. The extension checks that citations exist, not that they support the conclusion. The judge interprets thresholds and freshness. It can request more work, block, stall, or accept. This is model judgment, not independent execution. Treat the extra calls as billable. Redaction is best effort, not a confidentiality guarantee. Don't put secrets in goals, commands, or evidence.
- **Both:** The exact check must pass before the qualitative evaluator can accept. If proof goes stale, rerun the check.

## Inspect and manage a goal

In the terminal, a widget above the editor shows the objective and what is
left to verify. It expands for a blocker, stall or pause. Completion collapses
to one line until your next ordinary prompt. Open `/goal` for a centered inspector over the conversation, even
after that line disappears. In RPC, `/goal` reports status without opening UI.

| Inspector key | Action |
| --- | --- |
| ↑ / ↓ | Scroll the current view. |
| H | Browse saved checkpoints, newest first. Esc returns to the inspector. |
| P | Pause automatic pursuit. Running jobs continue. |
| R | Resume or revalidate after confirmation. This **starts a new pursuit** with a fresh budget, tools and potential model charges. |
| E | Edit an inactive goal. Submitting starts the revised goal. |
| C | Clear the goal from this branch after confirmation. |
| Esc or Q | Return from history or close the inspector. |

The inspector shows the last exact check separately from the evaluator's
assessment. Optional Markdown task lines (`- [ ] Keep the public API`) appear
as supplied, not as independently verified progress. The follow-up count
measures automatic continuations, not work completed.

History reads up to 32 recent checkpoints from the current branch. It groups
consecutive duplicate decisions, separates attempts and stops at a clear or
a different objective or check. It doesn't reconstruct tool calls or reviewer
reports. Opening the inspector and history doesn't call a model.

Use `/goal pause`, `/goal resume`, `/goal edit NEW SPECIFICATION` or `/goal clear`
directly in TUI or RPC. Bare `/goal edit` opens the editor for an inactive
goal in the TUI. Escape outside the panel interrupts the current run. An
unrelated prompt pauses automatic pursuit. After reload or tree navigation,
interrupted work is paused. Completed, blocked, stalled and paused outcomes
keep their saved reason. Saved results are historical: check proof is discarded
and nothing starts automatically. Print mode isn't supported.

Limits per start/resume: 12 automatic continuations, 30 minutes, and two unchanged follow-up assessments. For goals with an objective, draft changes count as progress even when tool results repeat. Stall detection ignores common ISO timestamps and elapsed-time fields in Bash output and drafts, without changing the evidence sent to the judge. For check-only goals, changes to prose don't count. Progress alone never satisfies a check. These limits stop new work, not in-flight requests or native children. Judge calls have a 30-second timeout and a 2,048-token budget. A single JSON object, optionally inside a Markdown code fence, is accepted. Malformed, truncated or unsupported verdicts pause the goal. Continuation instructions are rebuilt from checkpoints for follow-up requests during the active goal, not persisted as user prompts. Pi can suppress a continuation requested by an extension. Goals records an unstarted request as paused and doesn't replay it.

## Current boundaries

- Goals doesn't install or invoke named skills itself. A review panel, linter or UI runner is an ordinary part of the objective. Its own permissions and limits still apply. Numeric thresholds and UI outcomes are model judgments, not independently authenticated scores or pixel checks. Supply concise textual assertions from runners; images and full transcripts aren't forwarded to the judge.
- The evaluator receives the latest four delivered child reports (up to 4,096 characters each), the first failed Bash result (4,096), the first continuation checkpoint (1,800) and the latest ten other observations (1,800 each), in chronological order. Follow-up checks cannot displace child reports or the initial failure. The latest answer gets up to 4,096 characters. Recognized secrets are masked line by line before clipping. Long excerpts sample the beginning, middle and end, except the initial failure which prioritizes the opening and tail; older evidence and text between samples can be missed.
- When the Pi subagent adapter reports outstanding children, Goals waits for native delivery without polling or prompting again. If the deadline expires first, Goals pauses without terminating the child. This is not a generic background job monitor. Without that signal, use a runner that returns its result within the tool call.
- Check proof is tied to the working directory and covers the entire containing Git worktree, including tracked files and nonignored untracked files above or alongside that directory. Use a nonempty checkout with regular files only (≤5,000 files and ≤64 MiB across the worktree); symlinks and submodules are unsupported. Ignored inputs, outside services and changes reverted between snapshots are not covered. Generated nonignored files may invalidate proof. This is not a sandbox or an attestation against malicious tools or extensions.
- No changes to Pi settings, global prompts, trust, or review policy. A live rustfmt run demonstrated diagnosis, repair and a successful recheck with one automatic continuation. Do not load multiple extensions that own `/goal`.

## Test

Run `npm test` from this checkout with Node 22+ and the Pi 1.10.0 CLI on PATH. No npm dependencies or model credentials are required. Integration tests launch isolated Pi RPC processes using an in-memory fixture provider and disposable Git repos. The fixture provider is for isolated tests only.

To check the interactive UI manually, run this from the checkout in Bash.
The fixture writes its trace inside the disposable directory. Replace
`normal` with `blocked` or `stall` to exercise the other outcomes.

```bash
(
  root=$PWD
  tmp=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$tmp"' EXIT
  cd "$tmp" || exit 1
  FIXTURE_MODE=normal pi --agent-dir "$tmp/agent" --offline --no-approve \
    --no-session --no-mcp --no-skills --no-context-files --no-extensions \
    --tools bash -e "$root/index.mjs" -e "$root/test/provider.ts" --model fixture/offline
)
```

Enter `/goal Explain rain`, then `/goal`. Try H, Esc, Esc and `/reload`.
Check that the saved result survives and that no new pursuit starts.
