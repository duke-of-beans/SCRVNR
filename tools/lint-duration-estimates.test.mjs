import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintText, lintPaths, RULE_NAME, SUGGESTION } from './lint-duration-estimates.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, '..', 'docs', 'prototypes', 'examples', 'plan-with-estimates.md');

const matches = (text, options) => lintText(text, options).map((h) => h.match);

test('flags numeric days, weeks and months', () => {
  assert.deepEqual(matches('This will take 3 weeks.'), ['3 weeks']);
  assert.deepEqual(matches('Budget 6 months for it.'), ['6 months']);
  assert.deepEqual(matches('A 5 day pass.'), ['5 day']);
});

test('flags ranges with hyphen, en dash and "to"', () => {
  assert.deepEqual(matches('Ship in 2-3 months.'), ['2-3 months']);
  assert.deepEqual(matches('Ship in 2–3 months.'), ['2–3 months']);
  assert.deepEqual(matches('Ship in two to three weeks.'), ['two to three weeks']);
});

test('flags spelled and vague amounts', () => {
  assert.deepEqual(matches('Give me a few days.'), ['a few days']);
  assert.deepEqual(matches('Give me a couple of weeks.'), ['a couple of weeks']);
  assert.deepEqual(matches('Several months of work.'), ['Several months']);
  assert.deepEqual(matches('One month of work.'), ['One month']);
});

test('does not flag non-duration words or other units', () => {
  assert.deepEqual(matches('The weekend is here and the month ends.'), []);
  assert.deepEqual(matches('This takes 3 orders and 10 minutes.'), []);
});

test('suppresses date windows by default', () => {
  const text = [
    'In the last 30 days we shipped.',
    'Over the next 2 weeks it will be quiet.',
    'Review-by: 90 days after this action verifies.',
    'Finish within a few days.',
    'Due 3 weeks from now.',
  ].join('\n');
  assert.deepEqual(matches(text), []);
});

test('can include windows as a separate kind', () => {
  const hits = lintText('Review-by: 90 days after this action verifies.', { includeWindows: true });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].kind, 'window');
});

test('keeps an estimate on a line that also contains a window', () => {
  const text = 'In the last 30 days we spent 3 weeks on it.';
  assert.deepEqual(matches(text), ['3 weeks']);
});

test('honours the inline ignore marker', () => {
  assert.deepEqual(matches('This takes 4 weeks. <!-- lint:duration-estimate-ok -->'), []);
});

test('reports file, line, column and the suggestion', () => {
  const hits = lintText('Intro\nThis takes 4 weeks.', { filename: 'brief.md' });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].rule, RULE_NAME);
  assert.equal(hits[0].file, 'brief.md');
  assert.equal(hits[0].line, 2);
  assert.equal(hits[0].column, 12);
  assert.equal(hits[0].suggestion, SUGGESTION);
});

test('lints a fixture of a realistic plan', () => {
  const { files, hits } = lintPaths([fixture]);
  assert.equal(files.length, 1);
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((h) => h.match), ['3 weeks', 'a few days', '2-3 months']);
});
