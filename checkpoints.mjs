export const STATE = 'pi-goals.state.v1';

export function latest(branch) {
  return branch.findLast((entry) => entry.type === 'custom' && entry.customType === STATE)?.data;
}

// A resume gets a fresh version. Compare the spec across adjacent attempts, never across clear.
export function checkpoints(branch, goal) {
  const rows = [];
  for (let i = branch.length - 1; i >= 0 && rows.length < 32; i--) {
    const { type, customType, data, timestamp } = branch[i];
    if (type !== 'custom' || customType !== STATE) continue;
    if (!data || data.check !== goal.check || data.objective !== goal.objective) break;
    const last = rows.at(-1);
    if (
      last?.version === data.version &&
      last.status === data.status &&
      last.reason === data.reason
    )
      continue;
    const { version, status, reason } = data;
    rows.push({ timestamp, version, status, reason });
  }
  return rows;
}
