# SQL Formatter & Safety Linter

Paste a messy MySQL query, get a clean version back, and see what could go wrong **before** you run it.

**[Try it live](https://ayano18.github.io/Sql-Formatter-Safety-Linter/)**

Everything runs in your browser. Your query is never sent anywhere.

![A one-line query on the left, the formatted version on the right, and four findings below](docs/screenshot.png)

## Example

Paste this:

```sql
select * from invoices where tenant_id=4 and status='unpaid' or status='overdue' and deleted_at!=NULL order by created_at desc;
```

Get this:

```sql
SELECT *
FROM invoices
WHERE tenant_id = 4
    AND status = 'unpaid'
    OR status = 'overdue'
    AND deleted_at != NULL
ORDER BY created_at DESC;
```

Along with these findings:

- **Warning:** `SELECT *` fetches every column.
- **Warning:** `AND` binds tighter than `OR`, so this can return other tenants' overdue invoices.
- **Warning:** `deleted_at != NULL` is never true. It should be `IS NOT NULL`.
- **Info:** there is no `LIMIT`.

## What it does

**Formatter:** turns cramped or single-line SQL into indented SQL with consistent keyword casing.

**Safety linter:** reads the query text and reports problems at three levels.

| Level | What it flags |
|---|---|
| Critical | `DELETE` or `UPDATE` without `WHERE`, or with an always-true filter such as `WHERE 1 = 1`; `DROP TABLE`, `DROP DATABASE`, `TRUNCATE` |
| Warning | `= NULL` and `!= NULL`; `AND` mixed with `OR` without parentheses; `SELECT *`; money columns stored as `FLOAT` or `DOUBLE`; `${...}` or string concatenation instead of `?` placeholders; quotes or comments that never close |
| Info | `INSERT` without a column list; `LIKE '%...'`; `SELECT` without `LIMIT` |

**On the page:** results update as you type, the most serious findings come first, and clicking one selects the exact text it is about. You can copy the result, download it as a `.sql` file, load sample queries, and switch between light and dark themes.

## What it does not do

- **MySQL only.** PostgreSQL, SQL Server and Oracle syntax is not supported, and neither are stored procedures or `DELIMITER` scripts.
- **No database connection.** It cannot tell whether a table or column exists, or show a real `EXPLAIN` plan.
- **No syntax validation.** A broken query may still be formatted.
- **SQL only, not the code around it.** If you paste `const sql = "DELETE FROM users"`, the query is just a string and is not checked.
- **It never fixes logic.** The formatter changes only whitespace and keyword casing. The linter suggests fixes and leaves them to you.
- **It is not a security tool.** The rules are an early safety net, not a complete defense against SQL injection or business-logic bugs. Expect some false alarms and some misses: "no findings" does not mean "safe to run".

## How it works

```
SQL text → lexer → tokens ┬→ formatter → clean SQL
                          └→ linter    → findings
```

The lexer first separates strings, comments and backticked names from real SQL, so text like `'DROP TABLE users'` inside quotes is never mistaken for a command.

| File | Job |
|---|---|
| `js/lexer.js` | Splits SQL text into tokens |
| `js/formatter.js` | Turns tokens into clean SQL |
| `js/linter.js`, `js/rules.js` | Runs the rules, one entry per rule |
| `js/main.js`, `js/samples.js` | The page itself and its sample queries |
| `tests/` | Tests for the lexer, formatter and linter |

The first four files never touch the page, so they can be tested with plain Node.js.

## Development

Plain HTML, CSS and JavaScript: nothing to install and no build step.

**Run the page:** serve this folder with any static server, for example the Live Server extension in VS Code. Opening `index.html` directly does not work, because browsers block JavaScript modules on `file://` pages.

**Run the tests** (Node.js 22 or later):

```
npm test
```

GitHub Actions runs the same tests on every push.

**Add a rule:** add an entry to `js/rules.js` and a matching test in `tests/linter.test.js`, with queries it must flag and queries it must leave alone.

## License

[MIT](LICENSE). The page is styled with [Bootstrap](https://getbootstrap.com/) 5.3, also MIT licensed and included in `css/`.
