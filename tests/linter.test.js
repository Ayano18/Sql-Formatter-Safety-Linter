import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lint } from '../js/linter.js';

/** The exact text each finding of a rule points at. */
const flagged = (rule, sql) =>
  lint(sql).filter((f) => f.rule === rule).map((f) => sql.slice(f.start, f.end));

/** Declares one test per rule: queries it must flag (with the text it selects) and queries it must leave alone. */
const rule = (id, level, { flags, ignores }) =>
  test(id, () => {
    for (const [sql, ...expected] of flags) {
      assert.deepEqual(flagged(id, sql), expected, sql);
      assert.ok(lint(sql).filter((f) => f.rule === id).every((f) => f.level === level && f.message && f.fix));
    }
    for (const sql of ignores) assert.deepEqual(flagged(id, sql), [], sql);
  });

test('reports what is wrong with the README example', () => {
  const sql = "select * from invoices where tenant_id=4 and status='unpaid' or status='overdue' and deleted_at!=NULL order by created_at desc;";
  assert.deepEqual(lint(sql).map((f) => f.rule), ['select-star', 'mixed-and-or', 'null-comparison', 'no-limit']);
});

test('lists the most serious findings first, then in reading order', () => {
  const found = lint('select * from t; insert into t values (1); delete from t; truncate t');
  assert.deepEqual(found.map((f) => f.rule), ['missing-where', 'drop-or-truncate', 'select-star', 'no-limit', 'insert-columns']);
});

test('stays fast on a huge INSERT', () => {
  const sql = `insert into t (a, b) values ${"(1, 'x'), ".repeat(50_000)}(1, 'x')`;
  const start = performance.now();
  assert.deepEqual(lint(sql), []);
  assert.ok(performance.now() - start < 5000);
});

test('reports nothing for safe queries', () => {
  assert.deepEqual(lint(''), []);
  assert.deepEqual(lint("SELECT id, name FROM users WHERE tenant_id = ? AND (status = 'a' OR status = 'b') LIMIT 20;"), []);
  assert.deepEqual(lint('INSERT INTO users (id, name) VALUES (?, ?); UPDATE users SET name = ? WHERE id = ?'), []);
});

test('ignores SQL-looking text inside strings, names and comments', () => {
  const text = 'DROP TABLE x; DELETE FROM y; a = NULL';
  assert.deepEqual(lint(`SELECT '${text}', "${text}", \`${text}\` /* ${text} */ -- ${text}`), []);
});

test('checks each statement on its own and gives its line', () => {
  const found = lint('DELETE FROM a WHERE id = 1;\n\nDELETE FROM b;\nTRUNCATE c;');
  assert.deepEqual(found.map((f) => [f.rule, f.line]), [['missing-where', 3], ['drop-or-truncate', 4]]);
});

rule('missing-where', 'critical', {
  flags: [
    ['delete from users;', 'delete from users'],
    ['UPDATE users SET a = 1', 'UPDATE users SET a = 1'],
    ['update t set a = (select max(x) from b where b.id = 1)', 'update t set a = (select max(x) from b where b.id = 1)'],
    ['with x as (select 1 from y where z = 1) delete from t', 'delete from t'],
    ['/*!50000 delete from t */', 'delete from t'],
  ],
  ignores: [
    'delete from users where id = 1',
    'explain delete from users',
    'insert into t (a) values (1) on duplicate key update a = 2',
    'select a from t limit 1 for update',
    'create table t (a int references b (id) on delete cascade on update cascade)',
  ],
});

rule('always-true', 'critical', {
  flags: [
    ['delete from t where 1 = 1', '1 = 1'],
    ['delete from t where 1', '1'],
    ['update t set a = 1 where true order by id limit 5', 'true'],
    ["delete from t where id = 5 or 'a' = 'a'", "id = 5 or 'a' = 'a'"],
    ['delete from t where (1=1) and ((2 > 1))', '(1=1) and ((2 > 1))'],
    ['delete from t where id = id', 'id = id'],
  ],
  ignores: [
    'delete from t where 1 = 1 and id = 5',
    'delete from t where 1 = 0',
    'delete from t where a between 0 and 1',
    'delete from t where a = b',
    'select a from t where 1 = 1 limit 1',
  ],
});

rule('drop-or-truncate', 'critical', {
  flags: [
    ['drop table if exists users', 'drop table'],
    ['DROP DATABASE shop', 'DROP DATABASE'],
    ['drop schema shop', 'drop schema'],
    ['truncate table logs; truncate logs', 'truncate table', 'truncate logs'],
    ['/*!40000 DROP DATABASE IF EXISTS shop */;', 'DROP DATABASE'],
  ],
  ignores: ['drop temporary table tmp', 'drop index i on t', 'alter table t drop column a', 'select truncate(1.5, 1)'],
});

rule('null-comparison', 'warning', {
  flags: [
    ['select 1 from t where t.deleted_at != NULL', 't.deleted_at != NULL'],
    ['select 1 from t where a=null and null<>b', 'a=null', 'null<>b'],
    ['update t set a = 1 where b = null', 'b = null'],
    ['update t set a = (b = null) where id = 1', 'b = null'],
    ['update t set a = b = null where id = 1', 'b = null'],
  ],
  ignores: [
    'update t set deleted_at = null, b = null where id = 1',
    'insert into t (a) values (1) on duplicate key update a = null',
    'insert into t set a = null',
    'set @a = null, @b = null',
    'select 1 from t where a is null and b <=> null',
  ],
});

rule('mixed-and-or', 'warning', {
  flags: [
    ['select 1 from t where a = 1 and b = 2 or c = 3 order by d', 'a = 1 and b = 2 or c = 3'],
    ['select 1 from t where x = 1 and (a = 1 or b = 2 and c = 3)', 'a = 1 or b = 2 and c = 3'],
    ['select 1 from t join u on a = 1 or b = 2 && c = 3 where d = 1', 'a = 1 or b = 2 && c = 3'],
  ],
  ignores: [
    'select 1 from t where age between 1 and 5 or vip = 1',
    'select 1 from t where a = 1 and (b = 2 or c = 3)',
    'select 1 from t join u on a = 1 or b = 2 where c = 3 and d = 4',
    'select case when a or b then 1 end from t where c and d',
    'create or replace view v as select 1 from t where a and b',
  ],
});

rule('select-star', 'warning', {
  flags: [
    ['select * from t', '*'],
    ['select u.*, o.id from u join o', 'u.*'],
    ['select a, * from t', '*'],
    ['insert into t (a) select * from b', '*'],
  ],
  ignores: [
    'select count(*) from t',
    'select a * b from t',
    'select 1 from t where exists (select * from b where b.id = t.id)',
    'grant select on *.* to u',
  ],
});

rule('float-money', 'warning', {
  flags: [
    ['create table t (price float, `total_amount` double, unitPrice FLOAT(8,2))', 'price float', '`total_amount` double', 'unitPrice FLOAT'],
    ['alter table t add column late_fees double', 'late_fees double'],
  ],
  ignores: ['create table t (price decimal(10,2), coffee float, feedback double, total int)'],
});

rule('string-building', 'warning', {
  flags: [
    ['select 1 from t where id = ${id}', '${id}'],
    ["select 1 from t where name = '${name}'", "'${name}'"],
    ["select 1 from t where name = 'a' + name", "'a' + name"],
    [`select 1 from t where name = '" + name + "'`, `'" + name + "'`],
    ['select 1 from t where id = " + id + " and a = 1', '" + id + "'],
  ],
  ignores: ["select 1 from t where a = ? and b = :b and c = '$5' and d = '1 + 1'", 'select a + b, 1 + 2', "select concat('a', b)"],
});

rule('insert-columns', 'info', {
  flags: [
    ["insert into users values (1, 'a')", 'insert into users'],
    ['insert ignore into db.users select 1', 'insert ignore into db.users'],
    ['replace into t (select 1)', 'replace into t'],
    ['insert t values (1)', 'insert t'],
    ['with into x insert t values (1)', 'insert t'], // broken SQL must still point at the right text
  ],
  ignores: ['insert into t (a) values (1)', 'insert into t set a = 1', "select replace(a, 'x', 'y'), insert(a, 1, 1, 'b') from t limit 1"],
});

rule('leading-wildcard', 'info', {
  flags: [
    ["select 1 from t where a like '%x'", "like '%x'"],
    ["select 1 from t where a not like concat('%', ?)", "like concat('%'"],
  ],
  ignores: ["select 1 from t where a like 'x%' and b = '%x'"],
});

rule('no-limit', 'info', {
  flags: [
    ['select a from t', 'select'],
    ['select a from t where b in (select c from d limit 1)', 'select'],
    ['select count(*) from t group by a', 'select'],
    ['with x as (select 1) select a from x', 'select'],
    ['select sum(a) over () from t', 'select'],
  ],
  ignores: [
    'select a from t limit 10',
    'select count(*) from users',
    'select coalesce(sum(a), 0) from t where b = 1',
    'select now()',
    'select a from users where id = 5',
    'select a from users u where u.id = ? and b = 1',
    'insert into t (a) select a from b',
  ],
});

rule('unclosed', 'warning', {
  flags: [
    ["select id from users where name = 'Ana; DROP TABLE users;", "'Ana; DROP TABLE users;"],
    ['select 1 /* note', '/* note'],
    ['/*!50000 select 1', '/*!50000'],
  ],
  ignores: ["select 'a', `b`, /* c */ 1"],
});
