// @ts-check
import { tokenize } from './lexer.js';

/** @typedef {import('./lexer.js').Token} Token */
/** @typedef {{ text: string, ownLine: boolean }} Comment */
/** @typedef {{ indent: number, block: boolean, clause: string, between: boolean, cases: number }} Frame */

const INDENT = '    ';

const JOIN_START = new Set(['LEFT', 'RIGHT', 'INNER', 'CROSS', 'NATURAL', 'JOIN', 'STRAIGHT_JOIN']);
const JOIN_MIDDLE = new Set(['LEFT', 'RIGHT', 'INNER', 'CROSS', 'NATURAL', 'OUTER']);
// Statements where words like SELECT or SET are not clauses, e.g. GRANT SELECT ON ...
const NO_CLAUSES = new Set(['GRANT', 'REVOKE', 'SHOW', 'ALTER']);
// Clauses whose commas start a new, indented line.
const LIST_CLAUSES = new Set(['SELECT', 'SET', 'VALUES', 'DUPLICATE', 'ALTER']);
const CONDITION_CLAUSES = new Set(['FROM', 'JOIN', 'WHERE', 'HAVING']);

// Types and functions that are reserved words: no space before their "(".
const CALLABLE = new Set(
  `BIGINT BINARY BLOB CHAR CHARACTER CONVERT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DECIMAL DEFAULT
  DOUBLE FLOAT IF INSERT INT INTEGER LEFT MEDIUMINT MOD NUMERIC REAL REPLACE RIGHT SCHEMA SMALLINT TINYINT
  VARBINARY VARCHAR`.split(/\s+/),
);
// A name straight after one of these is a table or index, so its "(" opens a column list, not a call.
const BEFORE_NAME = new Set(['INTO', 'TABLE', 'EXISTS', 'REFERENCES', 'KEY', 'INDEX']);
// Keywords that are values: a minus after them subtracts.
const VALUE_WORDS = new Set(['NULL', 'TRUE', 'FALSE', 'END', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP']);

/** @param {Token | undefined} token */
const wordOf = (token) => (token?.type === 'keyword' ? token.text.toUpperCase() : '');

/** @param {number} indent @param {boolean} block @param {string} [clause] @returns {Frame} */
const newFrame = (indent, block, clause = '') => ({ indent, block, clause, between: false, cases: 0 });

/**
 * The clause a keyword opens, or '' when it opens none here.
 * @param {string} word @param {string} prev @param {Token | undefined} next @param {Frame} frame
 */
function clauseOf(word, prev, next, frame) {
  switch (word) {
    case 'FROM':
    case 'WHERE':
    case 'HAVING':
    case 'LIMIT':
    case 'UNION':
    case 'EXCEPT':
    case 'INTERSECT':
    case 'WINDOW':
    case 'SELECT':
      return word;
    case 'SET':
      return prev === 'CHARACTER' || prev === 'CHAR' ? '' : word;
    case 'VALUES':
      return frame.clause === 'DUPLICATE' ? '' : word;
    case 'GROUP':
    case 'ORDER':
      return wordOf(next) === 'BY' ? word : '';
    case 'ON':
      return wordOf(next) === 'DUPLICATE' ? 'DUPLICATE' : '';
    case 'UPDATE':
    case 'DELETE':
    case 'INSERT':
      return frame.clause === 'WITH' ? word : '';
  }
  if (!JOIN_START.has(word) || JOIN_MIDDLE.has(prev) || prev === 'SELECT' || next?.text === '(') return '';
  return 'JOIN';
}

/**
 * Re-indents SQL. Changes only whitespace and keyword casing.
 * @param {string} sql
 * @returns {string}
 */
export function format(sql) {
  const all = tokenize(sql);
  const tokens = all.filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  let position = 0; // in all
  let out = '';
  let lineIndent = 0;
  let blankLine = false; // the next line break separates two statements
  /** @type {number | undefined} indent of a line break owed before the next token */
  let owed;
  let frames = [newFrame(0, true)];
  let verb = ''; // first keyword of the statement
  let isTable = false; // CREATE TABLE whose definitions have not started yet
  let afterName = false; // prev is a table or index name
  let prevUnary = false;
  /** @type {Token | undefined} */
  let prev;

  /** @param {number} indent */
  const newline = (indent) => {
    if (out) out += (blankLine ? '\n\n' : '\n') + INDENT.repeat(indent);
    blankLine = false;
    lineIndent = indent;
  };

  /**
   * Writes the comments and any line break that come before the next token.
   * @param {number | undefined} breakAt
   * @returns {{ gap: boolean, hasComment: boolean, broke: boolean }} gap: the input had something here; broke: wrote a line break
   */
  const writeGap = (breakAt) => {
    const from = position;
    const fallback = frames[frames.length - 1].indent + (verb ? 1 : 0);
    let sawNewline = false;
    let hasComment = false;
    for (; all[position]?.type === 'whitespace' || all[position]?.type === 'comment'; position++) {
      const { type, text } = all[position];
      if (type === 'whitespace') {
        sawNewline ||= text.includes('\n');
        continue;
      }
      if (text.startsWith('/*!') && breakAt !== undefined) {
        newline(breakAt); // the code inside belongs to the line that starts here
        breakAt = undefined;
      } else if (sawNewline) {
        newline(breakAt ?? fallback);
      } else if (out && !out.endsWith('(')) {
        out += ' ';
      }
      out += text;
      hasComment = true;
      sawNewline = false;
    }
    // Keeping the input's line break after a comment also stops "--" from swallowing the next token.
    const broke = position < all.length && (breakAt !== undefined || (hasComment && sawNewline));
    if (broke) newline(breakAt ?? fallback);
    return { gap: position > from, hasComment, broke };
  };

  /** @param {Token} token @param {boolean} gap whether the input had whitespace here */
  const needsSpace = (token, gap) => {
    if (!prev || prev.text === '(' || [',', ';', ')'].includes(token.text)) return false;
    for (const t of [prev, token]) {
      if (t.text === '@' || (t.type === 'punctuation' && !'(),;'.includes(t.text))) return gap;
    }
    if (prevUnary && token.type !== 'operator') return false;
    if (prev.text.startsWith('->') && token.type !== 'operator') return false;
    if (token.text.startsWith('->') && prev.type !== 'operator') return false;
    if (token.text === '(') {
      if (prev.type === 'keyword') {
        const word = wordOf(prev);
        return !CALLABLE.has(word) && !(word === 'VALUES' && frames[frames.length - 1].clause === 'DUPLICATE');
      }
      if (prev.type !== 'operator' && prev.type !== 'punctuation') return afterName || gap;
    }
    const isGlued = prev.type === 'template' || token.type === 'template' || (prev.type === 'identifier' && token.type === 'string');
    if (isGlued && prev.type !== 'operator' && token.type !== 'operator' && prev.text !== ',') return gap;
    return true;
  };

  tokens.forEach((token, i) => {
    const next = tokens[i + 1];
    const word = wordOf(token);
    const prevWord = wordOf(prev);
    const { text, type } = token;

    let breakAt = owed;
    owed = undefined;
    let frame = frames[frames.length - 1];
    const isFirstWord = !verb && word !== '';

    if (text === ')' && frames.length > 1) {
      frames.pop();
      if (frame.block) breakAt = frame.indent - 1;
      frame = frames[frames.length - 1];
    } else if (word && frame.block && frame.clause !== 'DEFINITIONS' && !NO_CLAUSES.has(verb || word)) {
      const clause = clauseOf(word, prevWord, next, frame);
      if (clause) {
        const staysOnLine = (word === 'FROM' && prevWord === 'DELETE') || (word === 'SELECT' && prevWord === 'EXPLAIN');
        if (!staysOnLine) breakAt = frame.indent;
        frame.clause = clause;
        frame.between = false;
      } else if (word === 'AND' && frame.between) {
        frame.between = false;
      } else if ((word === 'AND' || word === 'OR') && !frame.cases && CONDITION_CLAUSES.has(frame.clause)) {
        breakAt = frame.indent + 1;
      }
    }

    const { gap, hasComment, broke } = writeGap(breakAt);
    const isTight = [',', ';', ')'].includes(text);
    if (!broke && (hasComment ? !isTight : needsSpace(token, gap))) out += ' ';
    out += word || text;
    position++;

    if (isFirstWord) verb = word;
    if (word === 'BETWEEN') frame.between = true;
    if (word === 'CASE') frame.cases++;
    if (word === 'END') frame.cases--;
    if (word === 'WITH' && !frame.clause) frame.clause = 'WITH';
    if (word === 'ALTER' && verb === word) frame.clause = word;
    if (word === 'TABLE' && verb === 'CREATE') isTable = true;

    if (text === '(' && type === 'punctuation') {
      const isQuery = ['SELECT', 'WITH'].includes(wordOf(next));
      const isDefinitions = isTable && frames.length === 1 && !isQuery;
      if (isQuery || isDefinitions) owed = lineIndent + 1;
      if (isDefinitions) isTable = false;
      frames.push(newFrame(owed ?? frame.indent, owed !== undefined, isDefinitions ? 'DEFINITIONS' : ''));
    } else if (text === ',') {
      if (LIST_CLAUSES.has(frame.clause)) owed = frame.indent + 1;
      if (frame.clause === 'WITH' || frame.clause === 'DEFINITIONS') owed = frame.indent;
    } else if (text === ';') {
      frames = [newFrame(0, true)];
      verb = '';
      isTable = false;
      owed = 0;
      blankLine = true;
    }

    prevUnary =
      text === '!' ||
      text === '~' ||
      ((text === '-' || text === '+') &&
        (!prev || prev.type === 'operator' || (prevWord !== '' && !VALUE_WORDS.has(prevWord)) || ['(', ',', ';'].includes(prev.text)));
    if (BEFORE_NAME.has(word)) afterName = true;
    else if (!['identifier', 'quoted', 'template'].includes(type) && text !== '.') afterName = false;
    prev = token;
  });
  writeGap(owed);
  return out;
}
