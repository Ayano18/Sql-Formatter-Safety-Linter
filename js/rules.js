// @ts-check

/** @typedef {import('./linter.js').SqlToken} SqlToken */
/** @typedef {[first: SqlToken, last: SqlToken]} Span the text a finding points at */
/**
 * @typedef {object} Rule
 * @property {string} id
 * @property {import('./linter.js').Level} level
 * @property {string} message
 * @property {string} fix
 * @property {(statement: SqlToken[]) => Span[]} check gets one statement, never empty
 */

const COMPARISONS = new Set(['=', '!=', '<>', '<', '>', '<=', '>=']);
const AGGREGATES = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'GROUP_CONCAT', 'JSON_ARRAYAGG', 'JSON_OBJECTAGG']);
const MONEY = /(?:^|_)(?:price|amount|balance|total|fee)s?(?:_|$)/;
// Words that end one condition and may start another.
const CONDITION_EDGES = new Set(
  `SELECT FROM WHERE HAVING GROUP ORDER LIMIT ON USING JOIN LEFT RIGHT INNER CROSS NATURAL STRAIGHT_JOIN UNION EXCEPT
  INTERSECT SET VALUES CASE WHEN THEN ELSE END AS`.split(/\s+/),
);

/** @param {SqlToken | undefined} t */
const isName = (t) => t?.type === 'identifier' || t?.type === 'quoted';
/** @param {SqlToken} t */
const isAnd = (t) => t.word === 'AND' || t.text === '&&';
/** @param {SqlToken} t */
const isOr = (t) => t.word === 'OR' || t.text === '||';
/** @param {SqlToken} t string without its quotes */
const inner = (t) => t.text.replace(/^\w?['"]|['"]$/g, '');

/** The index of the statement's own verb, looking past WITH. @param {SqlToken[]} s */
const verbIndex = (s) =>
  s[0].word === 'WITH'
    ? s.findIndex((t) => t.depth === 0 && ['SELECT', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE'].includes(t.word))
    : 0;

/** @param {SqlToken[]} s @param {string} word */
const hasClause = (s, word) => s.some((t) => t.depth === 0 && t.word === word);

/** The WHERE condition of the statement itself, not of its subqueries. @param {SqlToken[]} s */
function whereCondition(s) {
  const from = s.findIndex((t) => t.depth === 0 && t.word === 'WHERE') + 1;
  if (from === 0) return [];
  const rest = s.slice(from);
  const to = rest.findIndex((t) => t.depth === 0 && ['GROUP', 'HAVING', 'ORDER', 'LIMIT', 'UNION', 'FOR'].includes(t.word));
  return to === -1 ? rest : rest.slice(0, to);
}

/** @param {SqlToken[]} tokens @param {(t: SqlToken) => boolean} isSeparator @returns {SqlToken[][]} */
function splitAt(tokens, isSeparator) {
  /** @type {SqlToken[][]} */
  const parts = [[]];
  for (const t of tokens) {
    if (t.depth === tokens[0].depth && isSeparator(t)) parts.push([]);
    else parts[parts.length - 1].push(t);
  }
  return parts;
}

/** Whether a condition is true for every row. @param {SqlToken[]} c @returns {boolean} */
function isAlwaysTrue(c) {
  if (c.length === 0) return false;
  const ors = splitAt(c, isOr);
  if (ors.length > 1) return ors.some(isAlwaysTrue);
  const ands = splitAt(c, isAnd);
  if (ands.length > 1) return ands.every(isAlwaysTrue);
  const [a, op, b] = c;
  if (a.text === '(' && c.findIndex((t) => t.text === ')' && t.group === a.group) === c.length - 1) return isAlwaysTrue(c.slice(1, -1));
  if (c.length === 1) return a.word === 'TRUE' || (a.type === 'number' && Number(a.text) !== 0);
  if (c.length !== 3) return false;
  if (a.type === 'number' && b.type === 'number') {
    const [x, y] = [Number(a.text), Number(b.text)];
    return { '=': x === y, '<=>': x === y, '!=': x !== y, '<>': x !== y, '<': x < y, '>': x > y, '<=': x <= y, '>=': x >= y }[op.text] ?? false;
  }
  return ['=', '<=>', '<=', '>='].includes(op.text) && (isName(a) || a.type === 'string') && a.type === b.type && a.text === b.text;
}

/** The "=" signs that set a value instead of comparing. @param {SqlToken[]} s */
function assignments(s) {
  const found = new Set();
  let depth = -1; // of the SET or ON DUPLICATE KEY UPDATE list being read, or -1
  let expected = false;
  s.forEach((t, i) => {
    if (t.word === 'SET' || (t.word === 'UPDATE' && s[i - 1]?.word === 'KEY')) {
      depth = t.depth;
      expected = true;
    } else if (t.depth === depth) {
      if (t.word === 'WHERE') depth = -1;
      else if (t.text === ',') expected = true;
      else if (t.text === '=' && expected) {
        found.add(t);
        expected = false;
      }
    }
  });
  return found;
}

/** Runs of tokens in the same parentheses that form one condition. @param {SqlToken[]} s @returns {SqlToken[][]} */
function conditions(s) {
  /** @type {Map<number, SqlToken[] | undefined>} */
  const open = new Map();
  /** @type {SqlToken[][]} */
  const all = [];
  for (const t of s) {
    if (CONDITION_EDGES.has(t.word) || t.text === ',') {
      open.set(t.group, undefined); // deleting and re-adding one key over and over makes a Map very slow
      continue;
    }
    let run = open.get(t.group);
    if (!run) {
      run = [];
      open.set(t.group, run);
      all.push(run);
    }
    run.push(t);
  }
  return all;
}

/** @type {Rule[]} */
export const RULES = [
  {
    id: 'missing-where',
    level: 'critical',
    message: 'No WHERE clause: this changes or deletes every row in the table.',
    fix: 'Add a WHERE clause, and run a SELECT with the same WHERE first to see which rows match.',
    check(s) {
      const verb = s[verbIndex(s)];
      if (!verb || !['UPDATE', 'DELETE'].includes(verb.word) || hasClause(s, 'WHERE')) return [];
      return [[verb, s[s.length - 1]]];
    },
  },
  {
    id: 'always-true',
    level: 'critical',
    message: 'This filter is true for every row, so the whole table is affected.',
    fix: 'Replace it with a condition that matches only the rows you mean.',
    check(s) {
      const verb = s[verbIndex(s)];
      const where = whereCondition(s);
      if (!verb || !['UPDATE', 'DELETE'].includes(verb.word) || !isAlwaysTrue(where)) return [];
      return [[where[0], where[where.length - 1]]];
    },
  },
  {
    id: 'drop-or-truncate',
    level: 'critical',
    message: 'This permanently deletes data. MySQL commits it at once, so ROLLBACK cannot undo it.',
    fix: 'Take a backup, and check that you are connected to the right server and database.',
    check(s) {
      const isDrop = s[0].word === 'DROP' && ['TABLE', 'DATABASE', 'SCHEMA'].includes(s[1]?.word);
      return isDrop || s[0].word === 'TRUNCATE' ? [[s[0], s[1] ?? s[0]]] : [];
    },
  },
  {
    id: 'null-comparison',
    level: 'warning',
    message: 'Comparing with NULL gives UNKNOWN, never true, so this condition matches no rows.',
    fix: 'Use IS NULL or IS NOT NULL.',
    check(s) {
      const sets = assignments(s);
      /** @type {Span[]} */
      const spans = [];
      s.forEach((op, i) => {
        if (!COMPARISONS.has(op.text) || sets.has(op)) return;
        if (s[i + 1]?.word !== 'NULL' && s[i - 1]?.word !== 'NULL') return;
        let from = Math.max(i - 1, 0);
        while (s[from - 1]?.text === '.' && from >= 2) from -= 2;
        spans.push([s[from], s[i + 1] ?? op]);
      });
      return spans;
    },
  },
  {
    id: 'mixed-and-or',
    level: 'warning',
    message: 'AND binds tighter than OR, so without parentheses this may match rows you did not intend.',
    fix: 'Add parentheses to show what belongs together, e.g. a AND (b OR c).',
    check(s) {
      return conditions(s)
        .filter((c) => {
          let between = false;
          let hasAnd = false;
          for (const t of c) {
            if (t.word === 'BETWEEN') between = true;
            else if (isAnd(t) && between) between = false;
            else if (isAnd(t)) hasAnd = true;
          }
          return hasAnd && c.some(isOr);
        })
        .map((c) => [c[0], c[c.length - 1]]);
    },
  },
  {
    id: 'select-star',
    level: 'warning',
    message: 'SELECT * fetches every column, and its result changes whenever the table does.',
    fix: 'List only the columns you need.',
    check(s) {
      /** @type {Span[]} */
      const spans = [];
      let inSelect = false;
      s.forEach((t, i) => {
        // Whether EXISTS (SELECT ...) lists columns makes no difference.
        if (t.word === 'SELECT') inSelect = s[i - 2]?.word !== 'EXISTS';
        if (t.word === 'FROM') inSelect = false;
        const next = s[i + 1];
        const endsColumn = !next || next.word === 'FROM' || next.text === ',';
        if (t.text !== '*' || !inSelect || !endsColumn || s[i - 1].text === '(') return;
        spans.push([s[i - 1].text === '.' && i >= 2 ? s[i - 2] : t, t]);
      });
      return spans;
    },
  },
  {
    id: 'float-money',
    level: 'warning',
    message: 'FLOAT and DOUBLE are approximate, so money stored this way picks up rounding errors.',
    fix: 'Use DECIMAL, e.g. DECIMAL(10, 2).',
    check(s) {
      /** @type {Span[]} */
      const spans = [];
      s.forEach((t, i) => {
        const type = s[i + 1];
        const name = t.text.replace(/`/g, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
        if (isName(t) && ['FLOAT', 'DOUBLE'].includes(type?.word) && MONEY.test(name)) spans.push([t, type]);
      });
      return spans;
    },
  },
  {
    id: 'string-building',
    level: 'warning',
    message: 'This looks like code pasting a value into SQL, which can allow SQL injection.',
    fix: 'Use a ? placeholder and pass the value separately.',
    check(s) {
      /** @type {Span[]} */
      const spans = [];
      s.forEach((t, i) => {
        const [before, after] = [s[i - 1], s[i + 1]];
        if (t.type === 'template') spans.push([t, t]);
        // MySQL's + only adds numbers, so + next to a string is almost certainly another language's.
        else if (t.text === '+' && before && after && (before.type === 'string' || after.type === 'string')) spans.push([before, after]);
        else if (t.type === 'string' && (t.text.includes('${') || /^["']?\s*\+[^]*\+\s*["']?$/.test(inner(t)))) spans.push([t, t]);
      });
      return spans;
    },
  },
  {
    id: 'insert-columns',
    level: 'info',
    message: 'Without a column list, this breaks or fills the wrong columns when the table changes.',
    fix: 'Name the columns: INSERT INTO table (col1, col2) ...',
    check(s) {
      const start = verbIndex(s);
      if (!['INSERT', 'REPLACE'].includes(s[start]?.word)) return [];
      const into = s.findIndex((t, i) => i > start && t.depth === 0 && t.word === 'INTO');
      let i = (into === -1 ? start : into) + 1;
      while (s[i]?.word === 'IGNORE') i++;
      while (s[i + 1]?.text === '.') i += 2;
      const next = s[i + 1];
      const isValues = next?.word === 'VALUES' || next?.text.toUpperCase() === 'VALUE';
      const isQuery = [next, next?.text === '(' ? s[i + 2] : undefined].some((t) => t?.word === 'SELECT' || t?.word === 'WITH');
      return isValues || isQuery ? [[s[start], s[i]]] : [];
    },
  },
  {
    id: 'leading-wildcard',
    level: 'info',
    message: 'A pattern that starts with % usually cannot use an index, so MySQL reads the whole table.',
    fix: "If you can, anchor the start (LIKE 'abc%') or use a FULLTEXT index.",
    check(s) {
      /** @type {Span[]} */
      const spans = [];
      s.forEach((t, i) => {
        if (t.word !== 'LIKE') return;
        const pattern = s[i + 1]?.text.toUpperCase() === 'CONCAT' ? s[i + 3] : s[i + 1];
        if (pattern?.type === 'string' && inner(pattern).startsWith('%')) spans.push([t, pattern]);
      });
      return spans;
    },
  },
  {
    id: 'no-limit',
    level: 'info',
    message: 'No LIMIT: on a large table this can return far more rows than you want.',
    fix: 'Add a LIMIT while exploring, e.g. LIMIT 100.',
    check(s) {
      const start = verbIndex(s);
      if (s[start]?.word !== 'SELECT' || !hasClause(s, 'FROM') || hasClause(s, 'LIMIT')) return [];

      const columns = s.slice(start, s.findIndex((t, i) => i > start && t.depth === 0 && t.word === 'FROM'));
      const hasAggregate = columns.some((t, i) => {
        if (!AGGREGATES.has(t.text.toUpperCase()) || columns[i + 1]?.text !== '(') return false;
        const close = columns.findIndex((c, j) => j > i && c.text === ')' && c.group === t.group);
        return columns[close + 1]?.word !== 'OVER';
      });
      if (hasAggregate && !hasClause(s, 'GROUP')) return [];

      // id = value normally finds a single row.
      const where = whereCondition(s);
      const terms = splitAt(where, isAnd);
      const findsById = terms.some((c) => {
        const [name, op, value] = c.slice(-3);
        return name?.text.replace(/`/g, '').toLowerCase() === 'id' && op.text === '=' && !isName(value) && (c.length === 3 || c.length === 5);
      });
      return findsById && !where.some((t) => t.depth === 0 && isOr(t)) ? [] : [[s[start], s[start]]];
    },
  },
];
