// @ts-check

/**
 * @typedef {'keyword' | 'identifier' | 'quoted' | 'string' | 'comment' | 'number' | 'template' | 'placeholder' | 'operator' | 'punctuation' | 'whitespace'} TokenType
 * @typedef {{ type: TokenType, text: string, start: number, end: number, line: number, unclosed: boolean }} Token
 */

// Words MySQL reserves can never be unquoted table names, so changing their case is always safe.
// AUTO_INCREMENT is the one exception: not reserved, but never seen as a name.
const KEYWORDS = new Set(
  `ADD ALL ALTER ANALYZE AND AS ASC AUTO_INCREMENT BETWEEN BIGINT BINARY BLOB BY CASCADE CASE CHANGE CHAR CHARACTER CHECK
  COLLATE COLUMN CONSTRAINT CONVERT CREATE CROSS CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DATABASES
  DECIMAL DEFAULT DELETE DESC DESCRIBE DISTINCT DIV DOUBLE DROP DUAL ELSE EXCEPT EXISTS EXPLAIN FALSE FLOAT FOR
  FORCE FOREIGN FROM FULLTEXT GENERATED GRANT GROUP HAVING IF IGNORE IN INDEX INNER INSERT INT INTEGER INTERSECT
  INTERVAL INTO IS JOIN KEY KEYS LATERAL LEFT LIKE LIMIT LOAD LOCK LONGBLOB LONGTEXT MATCH MEDIUMBLOB MEDIUMINT
  MEDIUMTEXT MOD NATURAL NOT NULL NUMERIC ON OPTIMIZE OR ORDER OUTER OVER PARTITION PRECISION PRIMARY PROCEDURE
  RANGE REAL RECURSIVE REFERENCES REGEXP RENAME REPLACE RESTRICT REVOKE RIGHT RLIKE ROWS SCHEMA SELECT SEPARATOR
  SET SHOW SMALLINT SPATIAL STORED STRAIGHT_JOIN TABLE THEN TINYBLOB TINYINT TINYTEXT TO TRIGGER TRUE UNION UNIQUE
  UNLOCK UNSIGNED UPDATE USE USING VALUES VARBINARY VARCHAR VIRTUAL WHEN WHERE WINDOW WITH XOR ZEROFILL`.split(/\s+/),
);

const STATEMENT_STARTERS = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'START', 'TRUNCATE']);

/** Unreserved words that are keywords only straight after one of these. @type {Record<string, string[]>} */
const KEYWORD_AFTER = {
  TRANSACTION: ['START'],
  DUPLICATE: ['ON'],
  VIEW: ['CREATE', 'REPLACE', 'ALTER', 'DROP'],
  TEMPORARY: ['CREATE', 'DROP'],
};

// A name character: letters, digits, _, any non-ASCII letter, and $ unless it opens a ${...} template.
const WORD = String.raw`(?:\w|[^\s\x00-\x7f]|\$(?!\{))`;

/**
 * First match at the current position wins, so order matters.
 * Where a pattern has a capture group it is the closing mark, empty when the token never closes.
 * @type {[TokenType, RegExp][]}
 */
const PATTERNS = [
  ['whitespace', /\s+/y],
  ['comment', /(?:#|--(?=[\s\x00-\x1f]|$))[^\r\n]*/y],
  ['comment', /\/\*!(?:\d{5,6})?/y],
  ['comment', /\/\*[\s\S]*?(\*\/|$)/y],
  ['string', /[nxb]?'(?:[^'\\]+|\\[\s\S]?|'')*('?)/iy],
  ['string', /"(?:[^"\\]+|\\[\s\S]?|"")*("?)/y],
  ['quoted', /`(?:[^`]+|``)*(`?)/y],
  // shortcut: one level of nested braces, use a counter if deeper templates turn up
  ['template', /\$\{(?:[^{}]+|\{[^{}]*\})*(\}?)/y],
  ['placeholder', /\?|:[a-z_]\w*/iy],
  ['number', new RegExp(String.raw`(?:0x[\da-f]+|0b[01]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?!${WORD})`, 'iy')],
  ['identifier', new RegExp(String.raw`@@?(?:${WORD}|\.)+|${WORD}+`, 'y')],
  ['operator', /<=>|->>|->|:=|<<|>>|<=|>=|<>|!=|&&|\|\||[-+*/%=<>!&|^~@]/y],
  ['punctuation', /[\s\S]/y],
];

/**
 * MySQL allows unreserved words as names, and table names can be case-sensitive, so those need context.
 * @param {string} word upper-cased
 * @param {Token | undefined} prev last token that is not whitespace or a comment
 * @param {number} openCases CASE expressions still waiting for END
 */
function isKeyword(word, prev, openCases) {
  if (prev?.text === '.') return false;
  if (KEYWORDS.has(word)) return true;
  if (STATEMENT_STARTERS.has(word)) return !prev || prev.text === ';';
  if (word === 'END') return openCases > 0;
  if (word === 'OFFSET') return prev !== undefined && ['number', 'placeholder', 'template'].includes(prev.type);
  return prev !== undefined && Object.hasOwn(KEYWORD_AFTER, word) && KEYWORD_AFTER[word].includes(prev.text.toUpperCase());
}

/**
 * Splits SQL into tokens. Never throws, and joining every token's text gives back the input.
 * @param {string} sql
 * @returns {Token[]}
 */
export function tokenize(sql) {
  /** @type {Token[]} */
  const tokens = [];
  let pos = 0;
  let line = 1;
  /** @type {Token | undefined} */
  let executable; // the open /*! whose content MySQL runs
  let openCases = 0;
  /** @type {Token | undefined} */
  let prev;

  /** @param {TokenType} type @param {string} text @param {boolean} [unclosed] */
  const push = (type, text, unclosed = false) => {
    const token = { type, text, start: pos, end: pos + text.length, line, unclosed };
    tokens.push(token);
    if (type !== 'whitespace' && type !== 'comment') prev = token;
    pos += text.length;
    if (text.includes('\n')) line += text.split('\n').length - 1;
    return token;
  };

  while (pos < sql.length) {
    if (executable && sql.startsWith('*/', pos)) {
      push('comment', '*/');
      executable.unclosed = false;
      executable = undefined;
      continue;
    }
    for (const [type, pattern] of PATTERNS) {
      pattern.lastIndex = pos;
      const match = pattern.exec(sql);
      if (!match) continue;
      const text = match[0];
      const word = text.toUpperCase();
      if (type === 'identifier' && isKeyword(word, prev, openCases)) {
        if (word === 'CASE') openCases++;
        if (word === 'END') openCases--;
        push('keyword', text);
      } else if (text.startsWith('/*!')) {
        executable = push(type, text, true); // until its */ turns up
      } else {
        push(type, text, match[1] === '');
      }
      break;
    }
  }
  return tokens;
}
