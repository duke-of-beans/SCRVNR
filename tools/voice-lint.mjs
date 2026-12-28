#!/usr/bin/env node
// Rule-based voice linter for prose. Dependency-free, own file, behind an
// explicit CLI so it can be lifted into the SCRVNR pass later.
//
// Rules encode the recurring corrections in David's voice/prose guidelines:
// AI-trace vocabulary, negative parallelism, empty openers, stacked hedges,
// formal transitions, intensifier adverbs, wordy connectives, and em dashes.
// A hit is marked `possibleFp` with a reason when it sits inside a quotation,
// a code span, a URL, or a generated/metadata line, so the report separates
// real prose from the obvious noise instead of hiding either.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const RULES = [
  {
    id: "ai-lexicon",
    title: "AI-trace vocabulary",
    pattern:
      /\b(delv(?:e|es|ed|ing)|tapestry|testament|landscape|realm|robust|seamless|leverage[sd]?|unlock(?:s|ed|ing)?|underscor(?:e|es|ed|ing)|pivotal|intricate|multifaceted|myriad|plethora|embark(?:s|ed|ing)?|endeavor(?:s|ed)?|foster(?:s|ed|ing)?|elevate[sd]?|game-chang(?:er|ing)|cutting-edge)\b/i,
    suggestion: "replace the abstract/startup word with the concrete thing it names",
  },
  {
    id: "negative-parallelism",
    title: "Not just X, but Y",
    pattern:
      /\b(?:not just|not merely|not only|isn't just|is not just|wasn't just|was not just)\b[^.!?\n]{0,80}?\b(?:but|it's|it is|but also)\b/i,
    suggestion: "say the thing once, directly, instead of the not-X-but-Y frame",
  },
  {
    id: "not-x-but-y",
    title: "Not X, but Y",
    pattern:
      /\bnot (?:a|an|the|one) [^.,;!?\n]{1,40}, but (?:a|an|the|one)\b/i,
    suggestion: "state Y; the negated X is usually scaffolding",
  },
  {
    id: "not-x-it-is-y",
    title: "It is not X. It is Y.",
    pattern:
      /\b(?:it|this|that|they)(?:'s| is| was| are| were) not\b[^.!?\n]{0,60}[.!?]\s+(?:it|this|that|they)(?:'s| is| was| are| were)\b/i,
    suggestion: "cut the negation sentence; keep the positive claim",
  },
  {
    id: "empty-opener",
    title: "Empty scene-setting opener",
    pattern:
      /\b(?:in today's|in an era of|at its core|when it comes to|it is important to note|it's worth noting|it is worth noting|in a world where)\b/i,
    suggestion: "start with the subject, not with a runway",
  },
  {
    id: "formal-transition",
    title: "Formal transition opener",
    pattern:
      /(?:^|[.!?]\s+)(?:Moreover|Furthermore|Additionally|Consequently|Nevertheless|Nonetheless|In conclusion|Ultimately|Indeed|Thus|Hence)\b/i,
    suggestion: "drop the connective and let the next sentence do the work",
  },
  {
    id: "intensifier",
    title: "Intensifier adverb",
    pattern: /\b(?:very|really|truly|quite|extremely|incredibly|remarkably|absolutely|definitely)\b/i,
    suggestion: "delete it, or let the stronger verb carry the weight",
  },
  {
    id: "hedge",
    title: "Stacked hedge",
    pattern: /\b(?:somewhat|arguably|to some extent|it could be argued|seemingly)\b/i,
    suggestion: "commit to the claim or mark who is unsure",
  },
  {
    id: "serves-as",
    title: "Serves/stands/acts as",
    pattern: /\b(?:serves|stands|acts) as (?:a|an|the)\b/i,
    suggestion: "use 'is' or the real verb",
  },
  {
    id: "filler",
    title: "Filler adverb",
    pattern: /\b(?:actually|basically|essentially|literally)\b/i,
    suggestion: "cut it; the sentence means the same without it",
  },
  {
    id: "wordiness",
    title: "Wordy connective",
    pattern:
      /\b(?:due to the fact that|in order to|the fact that|at this point in time|in terms of)\b/i,
    suggestion: "use 'because', 'to', or 'in'",
  },
  {
    id: "em-dash",
    title: "Em dash",
    pattern: /—/,
    suggestion: "use a period, comma, or colon; keep em dashes rare",
  },
];

const DEFAULT_FILES = [
  "README.md",
  "BACKLOG.md",
  "STATUS.md",
  "SCRVNR_MULTI_TENANT_DESIGN.md",
];

function maskLine(line) {
  let masked = line;
  masked = masked.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));
  masked = masked.replace(/\]\([^)]*\)/g, (m) => "]" + " ".repeat(m.length - 1));
  masked = masked.replace(/https?:\/\/\S+/g, (m) => " ".repeat(m.length));
  masked = masked.replace(/<!--[\s\S]*?-->/g, (m) => " ".repeat(m.length));
  return masked;
}

function quoteRanges(line) {
  const ranges = [];
  for (const pair of [
    ['"', '"'],
    ["\u201c", "\u201d"],
  ]) {
    let i = 0;
    while (i < line.length) {
      const open = line.indexOf(pair[0], i);
      if (open === -1) break;
      const close = line.indexOf(pair[1], open + 1);
      if (close === -1) break;
      ranges.push([open, close]);
      i = close + 1;
    }
  }
  return ranges;
}

function inRanges(index, ranges) {
  return ranges.some(([a, b]) => index >= a && index <= b);
}

function isMetadataLine(line) {
  const t = line.trim();
  return (
    t.startsWith("|") ||
    t.startsWith("- `") ||
    /\bwo-\d{8}-[0-9a-f]+\b/.test(t) ||
    /github\.com\//.test(t)
  );
}

function structuralUse(line) {
  const t = line.trim();
  if (t.startsWith("#")) return "heading separator";
  if (/^[-*+]\s+\*\*/.test(t)) return "list label separator";
  return null;
}

export function lintText(text, path = "<text>", rules = RULES) {
  const lines = text.split(/\r?\n/);
  const hits = [];
  let inFence = false;

  lines.forEach((line, idx) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;

    const masked = maskLine(line);
    const ranges = quoteRanges(line);
    const metadata = isMetadataLine(line);

    for (const rule of rules) {
      const re = new RegExp(rule.pattern.source, "gi");
      let match;
      while ((match = re.exec(masked)) !== null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        let possibleFp = false;
        let reason = null;
        if (inRanges(match.index, ranges)) {
          possibleFp = true;
          reason = "inside quotation";
        } else if (metadata) {
          possibleFp = true;
          reason = "metadata/generated line";
        } else if (rule.id === "em-dash" && structuralUse(line)) {
          possibleFp = true;
          reason = structuralUse(line);
        }
        hits.push({
          file: path,
          line: idx + 1,
          rule: rule.id,
          match: line.slice(match.index, match.index + match[0].length),
          text: line.trim(),
          possibleFp,
          reason,
        });
      }
    }
  });

  const words = (text.match(/[A-Za-z0-9'\u2019-]+/g) || []).length;
  return { path, words, hits };
}

export function summarise(results, rules = RULES) {
  const byRule = {};
  for (const rule of rules) byRule[rule.id] = { hits: 0, possibleFps: 0 };
  let words = 0;
  let totalHits = 0;
  let possibleFps = 0;
  let emDashes = 0;
  const allHits = [];

  for (const result of results) {
    words += result.words;
    for (const hit of result.hits) {
      byRule[hit.rule].hits += 1;
      totalHits += 1;
      if (hit.rule === "em-dash") emDashes += 1;
      if (hit.possibleFp) {
        byRule[hit.rule].possibleFps += 1;
        possibleFps += 1;
      }
      allHits.push(hit);
    }
  }

  return {
    files: results.map((r) => ({
      path: r.path,
      words: r.words,
      hits: r.hits.length,
    })),
    totals: {
      files: results.length,
      words,
      hits: totalHits,
      possibleFps,
      byRule,
      emDashes,
      emDashesPer1000Words:
        words === 0 ? 0 : Math.round(((emDashes / words) * 1000 + Number.EPSILON) * 100) / 100,
    },
    hits: allHits,
  };
}

function parseArgs(argv) {
  const files = [];
  const flags = { json: false, failOnHit: false };
  for (const arg of argv) {
    if (arg === "--json") flags.json = true;
    else if (arg === "--fail-on-hit") flags.failOnHit = true;
    else if (arg.startsWith("-")) {
      throw new Error(`unknown flag: ${arg}`);
    } else files.push(arg);
  }
  return { files: files.length ? files : DEFAULT_FILES, flags };
}

export function formatReport(report, rules = RULES, label = "voice-lint") {
  const out = [];
  out.push(
    `${label}: ${report.totals.files} files, ${report.totals.words} words, ` +
      `${report.totals.hits} hits, ${report.totals.possibleFps} possible false positives`
  );
  out.push("");
  out.push("rule                      hits  possibleFp");
  for (const rule of rules) {
    const row = report.totals.byRule[rule.id];
    out.push(
      `${rule.id.padEnd(24)} ${String(row.hits).padStart(5)} ${String(
        row.possibleFps
      ).padStart(11)}`
    );
  }
  out.push("");
  for (const file of report.files) {
    out.push(`${file.path}: ${file.words} words, ${file.hits} hits`);
  }
  out.push("");
  out.push(`em dashes per 1000 words: ${report.totals.emDashesPer1000Words}`);
  if (report.hits.length) {
    out.push("");
    out.push("hits:");
    for (const hit of report.hits) {
      const fp = hit.possibleFp ? `  [possible FP: ${hit.reason}]` : "";
      out.push(`  ${hit.file}:${hit.line}  ${hit.rule}: "${hit.match}"${fp}`);
    }
  }
  return out.join("\n");
}

function main() {
  const { files, flags } = parseArgs(process.argv.slice(2));
  const results = files.map((f) => lintText(readFileSync(resolve(f), "utf8"), f));
  const report = summarise(results);
  if (flags.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(formatReport(report) + "\n");
  }
  if (flags.failOnHit && report.totals.hits > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`voice-lint: ${err.message}\n`);
    process.exitCode = 2;
  }
}

export { DEFAULT_FILES };
