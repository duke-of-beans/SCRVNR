#!/usr/bin/env node
// Prose linter built from David's repeated correction rules.
//
// It has its own CLI and its own rule file so it stays out of the existing
// voice pass. By default it runs the correction rules plus the general voice
// rules in voice-lint.mjs; --corrections-only restricts it to the corrections
// that this prototype is about.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  lintText,
  summarise,
  formatReport,
  RULES as VOICE_RULES,
} from "./voice-lint.mjs";
import { CORRECTION_RULES } from "./prose-rules.mjs";

export const ALL_RULES = [...VOICE_RULES, ...CORRECTION_RULES];

const DEFAULT_FILES = ["SCRVNR_MULTI_TENANT_DESIGN.md", "README.md"];

function parseArgs(argv) {
  const files = [];
  const flags = { json: false, failOnHit: false, correctionsOnly: false };
  for (const arg of argv) {
    if (arg === "--json") flags.json = true;
    else if (arg === "--fail-on-hit") flags.failOnHit = true;
    else if (arg === "--corrections-only") flags.correctionsOnly = true;
    else if (arg.startsWith("-")) throw new Error(`unknown flag: ${arg}`);
    else files.push(arg);
  }
  return { files: files.length ? files : DEFAULT_FILES, flags };
}

function main() {
  const { files, flags } = parseArgs(process.argv.slice(2));
  const rules = flags.correctionsOnly ? CORRECTION_RULES : ALL_RULES;
  const results = files.map((f) =>
    lintText(readFileSync(resolve(f), "utf8"), f, rules)
  );
  const report = summarise(results, rules);
  if (flags.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(formatReport(report, rules, "prose-lint") + "\n");
  }
  if (flags.failOnHit && report.totals.hits > 0) process.exitCode = 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)
) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`prose-lint: ${err.message}\n`);
    process.exitCode = 2;
  }
}

export { CORRECTION_RULES, VOICE_RULES, DEFAULT_FILES };
