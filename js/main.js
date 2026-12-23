// @ts-check
import { tokenize } from './lexer.js';
import { format } from './formatter.js';
import { lint } from './linter.js';
import { SAMPLES } from './samples.js';

const DEBOUNCE_MS = 150;
// Beyond these the browser itself gets slow: plain text instead of colours, and a capped list.
const MAX_COLOURED_CHARS = 200_000;
const MAX_FINDINGS_SHOWN = 200;

const LEVELS = {
  critical: { label: 'Critical', verdict: 'Do not run this yet', count: (/** @type {number} */ n) => `${n} critical` },
  warning: { label: 'Warning', verdict: 'Check this before you run it', count: (/** @type {number} */ n) => `${n} warning${n === 1 ? '' : 's'}` },
  info: { label: 'Info', verdict: 'Minor suggestions only', count: (/** @type {number} */ n) => `${n} info` },
};

/** @param {string} id @returns {any} */
const byId = (id) => document.getElementById(id);
/** @type {HTMLTextAreaElement} */
const input = byId('input');
/** @type {HTMLSelectElement} */
const samples = byId('samples');
const [output, review, verdict, summary, findingsList] = ['output', 'review', 'verdict', 'summary', 'findings'].map(byId);
const [copy, download, theme] = ['copy', 'download', 'theme'].map(byId);

let formatted = '';

/** @param {string} tag @param {string} className @param {string} [text] */
function element(tag, className, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function showFormatted() {
  if (formatted.length > MAX_COLOURED_CHARS) output.textContent = formatted;
  else output.replaceChildren(...tokenize(formatted).map((t) => (t.type === 'whitespace' ? t.text : element('span', t.type, t.text))));
  copy.disabled = download.disabled = formatted === '';
}

/** Selects the text a finding is about. @param {import('./linter.js').Finding} finding */
function select({ start, end }) {
  // Browsers scroll a caret into view on focus, but not a selection set by a script.
  input.setSelectionRange(start, start);
  input.blur();
  input.focus();
  input.setSelectionRange(start, end);
}

/** @param {string} sql @param {import('./linter.js').Finding} finding */
function findingItem(sql, finding) {
  const item = element('button', 'finding');
  item.setAttribute('type', 'button');
  item.dataset.level = finding.level;
  const place = element('span', '');
  place.append(element('span', 'level', LEVELS[finding.level].label), element('span', 'muted small', `Line ${finding.line}`));
  const problem = element('span', '');
  problem.append(element('code', '', sql.slice(finding.start, Math.min(finding.end, finding.start + 200))), finding.message);
  item.append(place, problem, element('span', 'fix', finding.fix));
  item.addEventListener('click', () => {
    findingsList.querySelector('[aria-current]')?.removeAttribute('aria-current');
    item.setAttribute('aria-current', 'true');
    select(finding);
  });
  return item;
}

/** @param {string} sql */
function showFindings(sql) {
  const findings = lint(sql);
  const counts = Object.entries(LEVELS)
    .map(([level, { count }]) => ({ n: findings.filter((f) => f.level === level).length, count }))
    .filter(({ n }) => n > 0)
    .map(({ n, count }) => count(n));
  if (sql.trim() === '') {
    review.dataset.level = 'empty';
    verdict.textContent = 'Nothing to check yet';
    summary.textContent = 'Paste a query or pick a sample to start.';
  } else if (findings.length === 0) {
    review.dataset.level = 'none';
    verdict.textContent = 'No problems found by these checks';
    summary.textContent = 'Read it once more yourself before you run it.';
  } else {
    const { level } = findings[0]; // the most serious come first
    review.dataset.level = level;
    verdict.textContent = LEVELS[level].verdict;
    summary.textContent = `${counts.join(', ')}. Click one to select it in your SQL.`;
  }

  const items = findings.slice(0, MAX_FINDINGS_SHOWN).map((f) => findingItem(sql, f));
  const hidden = findings.length - items.length;
  if (hidden > 0) items.push(element('div', 'finding d-block muted', `${hidden} more not shown. Fix some of these first.`));
  findingsList.replaceChildren(...items);
}

function update() {
  formatted = format(input.value);
  showFormatted();
  showFindings(input.value);
}

/** @param {HTMLButtonElement} button @param {string} text */
function flash(button, text) {
  const original = button.dataset.label ?? (button.dataset.label = button.textContent ?? '');
  button.textContent = text;
  setTimeout(() => (button.textContent = original), 1500);
}

let timer = 0;
input.addEventListener('input', () => {
  clearTimeout(timer);
  timer = window.setTimeout(update, DEBOUNCE_MS);
});

samples.append(...SAMPLES.map(({ name }, i) => new Option(name, String(i))));
samples.addEventListener('change', () => {
  const sample = SAMPLES[Number(samples.value)];
  samples.value = '';
  input.focus();
  input.select();
  // Deprecated, but the only way to replace text that Ctrl+Z can still bring back.
  document.execCommand('insertText', false, sample.sql);
});

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(formatted);
    flash(copy, 'Copied');
  } catch {
    getSelection()?.selectAllChildren(output);
    flash(copy, 'Press Ctrl+C');
  }
});

download.addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([formatted + '\n'], { type: 'application/sql' }));
  link.download = 'query.sql';
  link.click();
  URL.revokeObjectURL(link.href);
});

/** @param {string} name */
function setTheme(name) {
  document.documentElement.dataset.bsTheme = name;
  theme.textContent = name === 'dark' ? 'Light theme' : 'Dark theme';
}
theme.addEventListener('click', () => setTheme(document.documentElement.dataset.bsTheme === 'dark' ? 'light' : 'dark'));
setTheme(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

update();
