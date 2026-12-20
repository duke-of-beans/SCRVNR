#!/usr/bin/env node
// Voice-lint rule: flag human-scale duration estimates in plans and handoffs.
//
// The rule is deliberately small and standalone so it can be lifted into a
// larger voice lint pass later. It has no dependencies.
//
// Usage:
//   node tools/lint-duration-estimates.mjs                 scan handoff docs
//   node tools/lint-duration-estimates.mjs docs/receipts   scan specific paths
//   node tools/lint-duration-estimates.mjs --json
//   node tools/lint-duration-estimates.mjs --include-windows
//   node tools/lint-duration-estimates.mjs --fail-on-hit
//
// Suppress a line with:  <!-- lint:duration-estimate-ok -->

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const RULE_NAME = 'duration-estimate';

const AMOUNT = String.raw`(?:a\s+couple\s+of|a\s+couple|a\s+few|couple\s+of|several|\d+|an|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|few|many)`;
const RANGE = String.raw`(?:\s*(?:-|–|—|to|or)\s*${AMOUNT})?`;
const UNIT = String.raw`(?:days?|weeks?|months?)`;

export const DURATION_RE = new RegExp(`\\b(${AMOUNT}${RANGE}\\s+${UNIT})\\b`, 'giu');

const WINDOW_BEFORE = /\b(?:last|past|previous|prior|next|within|after|before|by|since|per|every|each|during)\s*(?:the\s*)?$/i;
const WINDOW_AFTER = /^\s*(?:after|ago|before|earlier|later|from\s+now|out|remaining|left)\b/i;
const IGNORE_MARKER = /<!--\s*lint:duration-estimate-ok\s*-->/i;

export const SUGGESTION =
  'Replace the duration with the steps or dependencies that make it finish: what lands first, what it unblocks, and what must be true before the next step.';

function isWindow(prefix, suffix) {
  return WINDOW_BEFORE.test(prefix) || WINDOW_AFTER.test(suffix);
}

/**
 * Lint one string. Returns hits sorted by line and column.
 *
 * Kinds:
 *   estimate - a duration claim about how long work takes (default finding)
 *   window   - a date/window like "last 30 days" or "90 days after"; returned
 *              only when includeWindows is true, because it is not an effort
 *              estimate.
 */
export function lintText(text, options = {}) {
  const {
    filename = '<text>',
    includeWindows = false,
    ignoreMarker = IGNORE_MARKER,
  } = options;
  const hits = [];
  const lines = String(text).split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (ignoreMarker.test(line)) continue;

    DURATION_RE.lastIndex = 0;
    let match;
    while ((match = DURATION_RE.exec(line)) !== null) {
      const prefix = line.slice(Math.max(0, match.index - 48), match.index);
      const suffix = line.slice(match.index + match[0].length, match.index + match[0].length + 32);
      const window = isWindow(prefix, suffix);
      if (window && !includeWindows) continue;

      hits.push({
        rule: RULE_NAME,
        file: filename,
        line: i + 1,
        column: match.index + 1,
        match: match[0],
        kind: window ? 'window' : 'estimate',
        suggestion: SUGGESTION,
      });
    }
  }

  return hits;
}

/** Lint every supplied file (or default handoff docs when paths is empty). */
export function lintPaths(paths = []) {
  const files = paths.length > 0 ? collect(paths) : defaultHandoffDocs();
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    hits.push(...lintText(text, { filename: file }));
  }
  return { files, hits };
}

function collect(paths) {
  const files = [];
  for (const p of paths) {
    const abs = path.resolve(p);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      walk(abs, files);
    } else {
      files.push(path.relative(process.cwd(), abs));
    }
  }
  return files.sort();
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      out.push(path.relative(process.cwd(), full));
    }
  }
}

// The docs a plan or handoff would live in. Prototype docs are excluded because
// this README and its fixtures intentionally contain example hits.
function defaultHandoffDocs() {
  const files = [];
  walk(process.cwd(), files);
  return files
    .filter((f) => !f.startsWith('docs/prototypes/'))
    .sort();
}

function printHuman({ files, hits }) {
  const estimates = hits.filter((h) => h.kind === 'estimate');
  const windows = hits.filter((h) => h.kind === 'window');
  for (const hit of hits) {
    if (hit.kind === 'window') {
      process.stdout.write(
        `${hit.file}:${hit.line}:${hit.column} ${hit.match} [window, not counted]\n`,
      );
      continue;
    }
    process.stdout.write(
      `${hit.file}:${hit.line}:${hit.column} ${hit.match} [${hit.rule}]\n` +
        `  ${hit.suggestion}\n`,
    );
  }
  process.stdout.write(
    `scanned ${files.length} file(s): ${estimates.length} duration estimate(s), ` +
      `${windows.length} window(s) not counted as estimates\n`,
  );
}

function main(argv) {
  const args = argv.slice(2);
  const json = args.includes('--json');
  const includeWindows = args.includes('--include-windows');
  const failOnHit = args.includes('--fail-on-hit');
  const paths = args.filter((a) => !a.startsWith('--'));

  const files = paths.length > 0 ? collect(paths) : defaultHandoffDocs();
  const allHits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    allHits.push(...lintText(text, { filename: file, includeWindows: true }));
  }
  const estimates = allHits.filter((h) => h.kind === 'estimate');
  const windows = allHits.filter((h) => h.kind === 'window');
  const shown = includeWindows ? allHits : estimates;

  if (json) {
    process.stdout.write(
      `${JSON.stringify({ files, hits: shown, windows_not_counted: windows.length }, null, 2)}\n`,
    );
  } else {
    printHuman({ files, hits: allHits });
  }

  if (failOnHit && estimates.length > 0) {
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv);
}
