import test from "node:test";
import assert from "node:assert/strict";

import { lintText, summarise, formatReport, RULES } from "./voice-lint.mjs";

function ids(text) {
  return lintText(text).hits.map((h) => h.rule);
}

test("catches AI-trace vocabulary", () => {
  assert.deepEqual(ids("We must leverage the robust tapestry of the realm."), [
    "ai-lexicon",
    "ai-lexicon",
    "ai-lexicon",
    "ai-lexicon",
  ]);
});

test("catches not-just-X-but-Y", () => {
  assert.ok(ids("This is not just a tool, but a way of seeing.").includes("negative-parallelism"));
});

test("catches the two-sentence negation frame", () => {
  assert.ok(ids("It is not a bug. It is a feature.").includes("not-x-it-is-y"));
});

test("catches not-a-X-but-a-Y", () => {
  assert.ok(
    ids("Each tenant is a character — not a register of one person, but a distinct character.")
      .includes("not-x-but-y")
  );
});

test("catches empty openers and formal transitions", () => {
  const found = ids("At its core, this matters. Moreover, it always did.");
  assert.ok(found.includes("empty-opener"));
  assert.ok(found.includes("formal-transition"));
});

test("catches intensifiers, hedges, filler and wordiness", () => {
  const found = ids(
    "It is really quite good, arguably, and basically in order to seem fine."
  );
  assert.ok(found.filter((r) => r === "intensifier").length >= 2);
  assert.ok(found.includes("hedge"));
  assert.ok(found.includes("filler"));
  assert.ok(found.includes("wordiness"));
});

test("counts em dashes and reports density", () => {
  const result = lintText("One — two — three.");
  const report = summarise([result]);
  assert.equal(report.totals.byRule["em-dash"].hits, 2);
  assert.ok(report.totals.emDashesPer1000Words > 0);
});

test("ignores fenced and inline code", () => {
  const text = ["```", "we leverage the robust tapestry", "```", "Use `leverage` as a verb."].join(
    "\n"
  );
  assert.equal(lintText(text).hits.length, 0);
});

test("ignores link targets and bare URLs", () => {
  const text = "See https://example.com/leverage/robust and [the doc](https://x.test/robust).";
  assert.equal(lintText(text).hits.length, 0);
});

test("flags hits inside quotation as possible false positives", () => {
  const result = lintText('She said "we will leverage it" and left.');
  const hit = result.hits.find((h) => h.rule === "ai-lexicon");
  assert.ok(hit);
  assert.equal(hit.possibleFp, true);
  assert.equal(hit.reason, "inside quotation");
});

test("flags generated metadata lines as possible false positives", () => {
  const result = lintText("- `wo-20261016-dc38fb7a` **new prose rules** — merged");
  assert.ok(result.hits.length > 0);
  assert.ok(result.hits.every((h) => h.possibleFp && h.reason === "metadata/generated line"));
});

test("flags structural em dashes as possible false positives", () => {
  const heading = lintText("## \u00a70 \u2014 What This Is").hits.find((h) => h.rule === "em-dash");
  assert.equal(heading.possibleFp, true);
  assert.equal(heading.reason, "heading separator");
  const prose = lintText("It was late \u2014 too late to call.").hits.find((h) => h.rule === "em-dash");
  assert.equal(prose.possibleFp, false);
});

test("clean prose produces no hits", () => {
  assert.equal(lintText("The door closed. Nobody moved for a while.").hits.length, 0);
});

test("summary counts per rule and overall", () => {
  const report = summarise([
    lintText("very good — very fine", "a.md"),
    lintText("basically done", "b.md"),
  ]);
  assert.equal(report.totals.files, 2);
  assert.equal(report.totals.byRule["em-dash"].hits, 1);
  assert.equal(report.totals.byRule["intensifier"].hits, 2);
  assert.equal(report.totals.byRule["filler"].hits, 1);
  assert.match(formatReport(report), /em dashes per 1000 words/);
});

test("rules are unique and documented", () => {
  const seen = new Set();
  for (const rule of RULES) {
    assert.ok(rule.id && rule.title && rule.pattern && rule.suggestion);
    assert.ok(!seen.has(rule.id), `duplicate rule id ${rule.id}`);
    seen.add(rule.id);
  }
});
