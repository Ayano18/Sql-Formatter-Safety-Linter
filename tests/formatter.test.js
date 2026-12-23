import { test } from 'node:test';
import assert from 'node:assert/strict';
import { format } from '../js/formatter.js';
import { tokenize } from '../js/lexer.js';

/** Checks one layout. @param {string} input @param {string[]} lines */
const formats = (input, ...lines) => assert.equal(format(input), lines.join('\n'));

test('puts each clause on its own line and indents AND/OR', () => {
  formats(
    "select * from invoices where tenant_id=4 and status='unpaid' or status='overdue' and deleted_at!=NULL order by created_at desc;",
    'SELECT *',
    'FROM invoices',
    'WHERE tenant_id = 4',
    "    AND status = 'unpaid'",
    "    OR status = 'overdue'",
    '    AND deleted_at != NULL',
    'ORDER BY created_at DESC;',
  );
});

test('gives each selected column its own line and keeps function calls together', () => {
  formats(
    'select id,count( * ) as n,coalesce(a,b) from t group by id having count(*)>1 limit 10,20',
    'SELECT id,',
    '    count(*) AS n,',
    '    coalesce(a, b)',
    'FROM t',
    'GROUP BY id',
    'HAVING count(*) > 1',
    'LIMIT 10, 20',
  );
});

test('lays out joins', () => {
  formats(
    'select left(a.x,2) from a left outer join b on a.id=b.id and b.ok=1 natural join c join d using(id)',
    'SELECT LEFT(a.x, 2)',
    'FROM a',
    'LEFT OUTER JOIN b ON a.id = b.id',
    '    AND b.ok = 1',
    'NATURAL JOIN c',
    'JOIN d USING (id)',
  );
});

test('keeps BETWEEN, CASE and parenthesised conditions on one line', () => {
  formats(
    'select 1 from t where a between 1 and 5 and (b=1 or c=2) and case when x and y then 1 end=1',
    'SELECT 1',
    'FROM t',
    'WHERE a BETWEEN 1 AND 5',
    '    AND (b = 1 OR c = 2)',
    '    AND CASE WHEN x AND y THEN 1 END = 1',
  );
});

test('indents subqueries by nesting depth', () => {
  formats(
    'select id from u where a=1 and id in (select uid from o where x=(select max(x) from p)) limit 5',
    'SELECT id',
    'FROM u',
    'WHERE a = 1',
    '    AND id IN (',
    '        SELECT uid',
    '        FROM o',
    '        WHERE x = (',
    '            SELECT max(x)',
    '            FROM p',
    '        )',
    '    )',
    'LIMIT 5',
  );
});

test('lays out CTEs and unions', () => {
  formats(
    'with a as (select 1), b as (select 2) select * from a union all select * from b',
    'WITH a AS (',
    '    SELECT 1',
    '),',
    'b AS (',
    '    SELECT 2',
    ')',
    'SELECT *',
    'FROM a',
    'UNION ALL',
    'SELECT *',
    'FROM b',
  );
});

test('lays out INSERT, UPDATE and DELETE', () => {
  formats(
    "insert into users(id,name)values(1,'a'),(2,'b') on duplicate key update name=values(name),n=n+1",
    'INSERT INTO users (id, name)',
    "VALUES (1, 'a'),",
    "    (2, 'b')",
    'ON DUPLICATE KEY UPDATE name = VALUES(name),',
    '    n = n + 1',
  );
  formats('update t set a=1,b=-2 where id=3', 'UPDATE t', 'SET a = 1,', '    b = -2', 'WHERE id = 3');
  formats('delete from t where id=3', 'DELETE FROM t', 'WHERE id = 3');
});

test('gives each CREATE TABLE definition its own line', () => {
  formats(
    'create table if not exists o(id int(11) not null auto_increment,total decimal(10,2),u int references users(id) on delete set null,key idx(total)) engine=InnoDB',
    'CREATE TABLE IF NOT EXISTS o (',
    '    id INT(11) NOT NULL AUTO_INCREMENT,',
    '    total DECIMAL(10, 2),',
    '    u INT REFERENCES users (id) ON DELETE SET NULL,',
    '    KEY idx (total)',
    ') engine = InnoDB',
  );
});

test('separates statements with a blank line', () => {
  formats('select 1;select 2;', 'SELECT 1;', '', 'SELECT 2;');
  formats('  \n ', '');
});

test('spacing never changes meaning', () => {
  formats('select -1, 5- -3, 5--3, !a, a->\'$.x\'', 'SELECT -1,', '    5 - -3,', '    5 - -3,', '    !a,', "    a->'$.x'");
  // MySQL rejects COUNT (*) by default, so a space before "(" is neither added nor removed after a name.
  formats('select count(*), my_fn (1)', 'SELECT count(*),', '    my_fn (1)');
  formats("select x '4D', x'4D', _utf8'a' from t_${n}", "SELECT x '4D',", "    x'4D',", "    _utf8'a'", 'FROM t_${n}');
  formats('grant select, insert on db.* to u', 'GRANT SELECT, INSERT ON db.* TO u');
});

test('keeps line comments from swallowing the code after them', () => {
  formats(
    '-- report\nselect a, -- first\n b # second\n from t -- done',
    '-- report',
    'SELECT a, -- first',
    '    b # second',
    'FROM t -- done',
  );
  formats('select 1 -- c\n;-- d\nselect 2', 'SELECT 1 -- c', '    ; -- d', '', 'SELECT 2');
});

test('keeps comments on their own line, indented like the code they describe', () => {
  formats(
    'select a\n-- only active\nwhere x=1\n/* and\n recent */\nand y=2;\n-- next\nselect 2',
    'SELECT a',
    '-- only active',
    'WHERE x = 1',
    '    /* and\n recent */',
    '    AND y = 2;',
    '',
    '-- next',
    'SELECT 2',
  );
});

test('keeps inline and executable comments in place', () => {
  formats('select 1 -- end\n', 'SELECT 1 -- end');
  formats('select /* n */ a/* b */,c from t', 'SELECT /* n */ a /* b */,', '    c', 'FROM t');
  formats('/*!40101 set names utf8 */;/*!40101 set x=1 */;', '/*!40101 SET names utf8 */;', '', '/*!40101 SET x = 1 */;');
});

/** What must survive formatting: every token except whitespace, ignoring keyword case. */
const essence = (sql) =>
  tokenize(sql)
    .filter((t) => t.type !== 'whitespace')
    .map((t) => `${t.type}:${t.type === 'keyword' ? t.text.toUpperCase() : t.text}`);

test('formatting twice changes nothing, and no token is ever lost', () => {
  const queries = [
    "select * from invoices where tenant_id=4 and status='unpaid' or deleted_at!=NULL;",
    'create table t(a int,-- note\nb enum(\'x\',"y") default null,primary key(a));insert into t values(1,\'x\');',
    'with r as(select a.*,row_number()over(partition by b order by c desc)rn from a)select*from r where rn=1',
    "update t set a=null,b=(select max(x)from y where z like '%q')where id in(1,2)or c is null",
    'alter table t add column a int,drop column b;drop table if exists x,y;truncate t',
    "select 'unclosed from t where",
    'select a from ) ( where ; and or , , .. - - -- x',
  ];
  for (const sql of queries) {
    const once = format(sql);
    assert.equal(format(once), once);
    assert.deepEqual(essence(once), essence(sql));
  }
});
