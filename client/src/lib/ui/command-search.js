/**
 * Ranking for the command palette. Pure, so it is unit-tested (test/command-search.test.js).
 *
 * @typedef {{ id: string, label: string, group: string, hint?: string, keywords?: string }} Command
 */

const fold = text => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether every character of `query` appears in `text` in order (a loose, typo-tolerant match). */
function isSubsequence(query, text) {
  let at = 0;
  for (const char of text) if (char === query[at]) at += 1;
  return at === query.length;
}

/** 0 when `command` does not match; higher is better. */
export function scoreCommand(command, query) {
  const label = fold(command.label);
  const extra = fold(`${command.hint ?? ""} ${command.keywords ?? ""}`);
  if (label === query) return 5;
  if (label.startsWith(query)) return 4;
  if (label.split(/[\s@._-]+/).some(word => word.startsWith(query))) return 3;
  if (label.includes(query) || extra.includes(query)) return 2;
  return isSubsequence(query, label) ? 1 : 0;
}

/**
 * Filters and orders commands for `query`. Group order follows the first appearance of each group in
 * `commands`; within a group, better matches come first and ties keep their given order.
 * @param {Command[]} commands
 * @param {string} query
 * @param {{ perGroup?: number }} [options] most results kept per group
 * @returns {Command[]}
 */
export function searchCommands(commands, query, { perGroup = 8 } = {}) {
  const term = fold(query.trim());
  const groups = new Map();
  commands.forEach((command, index) => {
    const score = term ? scoreCommand(command, term) : 1;
    if (!score) return;
    if (!groups.has(command.group)) groups.set(command.group, []);
    groups.get(command.group).push({ command, score, index });
  });
  return [...groups.values()].flatMap(entries => entries
    .toSorted((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, perGroup)
    .map(entry => entry.command));
}
