// @ts-check
import { tokenize } from './lexer.js';
import { RULES } from './rules.js';

/**
 * A token without whitespace or comments around it, plus what the rules need to know about its place.
 * @typedef {import('./lexer.js').Token & { word: string, depth: number, group: number }} SqlToken
 * word: upper-cased keyword, or ''. depth: open parentheses. group: which pair of parentheses it is in.
 *
 * @typedef {'critical' | 'warning' | 'info'} Level
 * @typedef {{ rule: string, level: Level, line: number, start: number, end: number, message: string, fix: string }} Finding
 */

const LEVELS = ['critical', 'warning', 'info'];

/** @param {import('./lexer.js').Token[]} tokens @returns {SqlToken[][]} */
function splitStatements(tokens) {
  /** @type {SqlToken[][]} */
  const statements = [[]];
  let groups = [0];
  let lastGroup = 0;
  for (const token of tokens) {
    if (token.type === 'whitespace' || token.type === 'comment') continue;
    if (token.text === ';') {
      statements.push([]);
      groups = [0];
      continue;
    }
    if (token.text === ')' && groups.length > 1) groups.pop();
    statements[statements.length - 1].push({
      ...token,
      word: token.type === 'keyword' ? token.text.toUpperCase() : '',
      depth: groups.length - 1,
      group: groups[groups.length - 1],
    });
    if (token.text === '(') groups.push(++lastGroup);
  }
  return statements.filter((s) => s.length > 0);
}

/**
 * Checks SQL text against every rule. The most serious findings come first, then in reading order.
 * @param {string} sql
 * @returns {Finding[]}
 */
export function lint(sql) {
  const tokens = tokenize(sql);
  /** @type {Finding[]} */
  const findings = tokens
    .filter((t) => t.unclosed)
    .map(({ line, start, end }) => ({
      rule: 'unclosed',
      level: 'warning',
      line,
      start,
      end,
      message: 'This quote, comment or ${ never closes, so the text after it was not checked properly.',
      fix: 'Add the missing closing mark, then read the findings again.',
    }));

  for (const statement of splitStatements(tokens)) {
    for (const { id, level, message, fix, check } of RULES) {
      for (const [first, last] of check(statement)) {
        findings.push({ rule: id, level, line: first.line, start: first.start, end: last.end, message, fix });
      }
    }
  }
  return findings.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || a.start - b.start);
}
