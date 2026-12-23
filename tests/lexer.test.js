import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../js/lexer.js';

/** [type, text] pairs, without whitespace, so expectations stay readable. */
const pairs = (sql) =>
  tokenize(sql)
    .filter((t) => t.type !== 'whitespace')
    .map((t) => [t.type, t.text]);

test('splits a query into typed tokens', () => {
  assert.deepEqual(pairs('select id, 2.5 from t where a>=1;'), [
    ['keyword', 'select'],
    ['identifier', 'id'],
    ['punctuation', ','],
    ['number', '2.5'],
    ['keyword', 'from'],
    ['identifier', 't'],
    ['keyword', 'where'],
    ['identifier', 'a'],
    ['operator', '>='],
    ['number', '1'],
    ['punctuation', ';'],
  ]);
});

test('records where each token sits in the input', () => {
  const [, , id] = tokenize('SELECT\r\n  id');
  assert.equal(id.text, 'id');
  assert.equal(id.start, 10);
  assert.equal(id.end, 12);
  assert.equal(id.line, 2);
});

test('keeps strings whole, including escaped quotes and SQL-looking text', () => {
  assert.deepEqual(pairs(`'it''s' 'a\\'b' "say ""hi""" 'DROP TABLE x; -- no' ''`), [
    ['string', `'it''s'`],
    ['string', `'a\\'b'`],
    ['string', `"say ""hi"""`],
    ['string', `'DROP TABLE x; -- no'`],
    ['string', `''`],
  ]);
});

test('keeps hex, bit and national string prefixes attached', () => {
  assert.deepEqual(pairs(`x'4D' N'abc'`), [
    ['string', `x'4D'`],
    ['string', `N'abc'`],
  ]);
});

test('treats backticked keywords as names', () => {
  assert.deepEqual(pairs('`order` `a``b`'), [
    ['quoted', '`order`'],
    ['quoted', '`a``b`'],
  ]);
});

test('recognises all three comment styles', () => {
  assert.deepEqual(pairs('-- drop table x\n# note\r\n/* a\n b */ 1 --'), [
    ['comment', '-- drop table x'],
    ['comment', '# note'],
    ['comment', '/* a\n b */'],
    ['number', '1'],
    ['comment', '--'],
  ]);
});

test('two dashes without a following space are minus signs, as in MySQL', () => {
  assert.deepEqual(pairs('5--3'), [
    ['number', '5'],
    ['operator', '-'],
    ['operator', '-'],
    ['number', '3'],
  ]);
});

test('exposes the code inside /*! ... */ because MySQL runs it', () => {
  assert.deepEqual(pairs('/*!50000 DROP TABLE x */ 2*/* c */3'), [
    ['comment', '/*!50000'],
    ['keyword', 'DROP'],
    ['keyword', 'TABLE'],
    ['identifier', 'x'],
    ['comment', '*/'],
    ['number', '2'],
    ['operator', '*'],
    ['comment', '/* c */'],
    ['number', '3'],
  ]);
});

test('reads names and numbers the way MySQL does', () => {
  assert.deepEqual(pairs('naïve 2fa_codes a$b @total @@session.sql_mode 0xFF 1.5e-3 .5'), [
    ['identifier', 'naïve'],
    ['identifier', '2fa_codes'],
    ['identifier', 'a$b'],
    ['identifier', '@total'],
    ['identifier', '@@session.sql_mode'],
    ['number', '0xFF'],
    ['number', '1.5e-3'],
    ['number', '.5'],
  ]);
});

test('non-breaking spaces from web pages count as whitespace', () => {
  assert.deepEqual(pairs('select\u00a0id'), [
    ['keyword', 'select'],
    ['identifier', 'id'],
  ]);
});

test('recognises pasted JavaScript templates and query placeholders', () => {
  assert.deepEqual(pairs('a = ${f({ id: 1 })} and t_${n} = ? or b = :name'), [
    ['identifier', 'a'],
    ['operator', '='],
    ['template', '${f({ id: 1 })}'],
    ['keyword', 'and'],
    ['identifier', 't_'],
    ['template', '${n}'],
    ['operator', '='],
    ['placeholder', '?'],
    ['keyword', 'or'],
    ['identifier', 'b'],
    ['operator', '='],
    ['placeholder', ':name'],
  ]);
});

const keywords = (sql) => pairs(sql).filter(([type]) => type === 'keyword').map(([, text]) => text);

test('a reserved word after a dot is a column name', () => {
  assert.deepEqual(keywords('select t.key, t . order from t'), ['select', 'from']);
});

test('unreserved words are keywords only where MySQL uses them as such', () => {
  assert.deepEqual(keywords('start transaction; truncate t; commit'), ['start', 'transaction', 'truncate', 'commit']);
  assert.deepEqual(keywords('select 1 limit 5 offset 10'), ['select', 'limit', 'offset']);
  assert.deepEqual(keywords('select case when a then 1 end'), ['select', 'case', 'when', 'then', 'end']);
  assert.deepEqual(keywords('create or replace view v'), ['create', 'or', 'replace', 'view']);
  assert.deepEqual(keywords('select start, end, offset from transaction'), ['select', 'from']);
});

const unclosed = (sql) => tokenize(sql).filter((t) => t.unclosed).map((t) => t.text);

test('marks quotes, comments and templates that never close', () => {
  assert.deepEqual(unclosed("where name = 'Ana; DROP TABLE users;"), ["'Ana; DROP TABLE users;"]);
  assert.deepEqual(unclosed("select 'a\\'"), ["'a\\'"]);
  assert.deepEqual(unclosed("select '''"), ["'''"]);
  assert.deepEqual(unclosed('select "a'), ['"a']);
  assert.deepEqual(unclosed('select `a'), ['`a']);
  assert.deepEqual(unclosed('select 1 /* a'), ['/* a']);
  assert.deepEqual(unclosed('/*!50000 drop table x'), ['/*!50000']);
  assert.deepEqual(unclosed('select ${a'), ['${a']);
  assert.deepEqual(unclosed("select '', 'a''', `a```, /**/ \"\" /*! 1 */ ${a}"), []);
});

test('never loses or changes text, even in broken input', () => {
  for (const sql of ['', ' \n', "select * from t where a!=NULL;", "'\\", '`', '${', '${a{b', '/*', '*/', '/*!', '[{:\\}] 😀 \u0000 @ $', '1.5.2 1e 0x']) {
    const tokens = tokenize(sql);
    assert.equal(tokens.map((t) => t.text).join(''), sql);
    assert.ok(tokens.every((t) => t.text === sql.slice(t.start, t.end)));
  }
});
