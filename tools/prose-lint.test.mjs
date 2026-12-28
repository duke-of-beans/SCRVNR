import test from "node:test";
import assert from "node:assert/strict";

import { lintText, summarise } from "./voice-lint.mjs";
import { CORRECTION_RULES } from "./prose-rules.mjs";
import { ALL_RULES, VOICE_RULES } from "./prose-lint.mjs";

function ids(text, rules = CORRECTION_RULES) {
  return lintText(text, "<test>", rules).hits.map((h) => h.rule);
}

test("catches sacred-register language", () => {
  assert.deepEqual(
    ids("The sacred ritual was hallowed and reverent."),
    ["sacred-register", "sacred-register", "sacred-register"]
  );
});

test("does not flag sacred-register on ordinary value language", () => {
  assert.deepEqual(ids("The boundary is important because it keeps trust."), []);
});

test("catches recommending deletion of a feature", () => {
  const found = ids(
    "Remove the feature. Delete that endpoint. Kill the integration."
  );
  assert.equal(found.filter((r) => r === "delete-instead-of-fix").length, 3);
});

test("does not flag deleting a non-feature object", () => {
  assert.deepEqual(ids("Remove the stale row before the migration."), []);
});

test("catches omitted or deferred gaps", () => {
  assert.ok(ids("The migration is out of scope.").includes("omit-the-gap"));
  assert.ok(ids("We will leave that for later.").includes("omit-the-gap"));
  assert.ok(ids("Failure handling is future work.").includes("omit-the-gap"));
  assert.ok(ids("TODO: backfill the tenant IDs.").includes("omit-the-gap"));
});

test("does not flag a gap that is named and addressed", () => {
  assert.deepEqual(
    ids("The migration is missing tenant IDs; backfilling them is step two."),
    []
  );
});

test("inherits code, quote and metadata false-positive handling", () => {
  assert.equal(ids("Use `remove the feature` as the example.", CORRECTION_RULES).length, 0);
  const quoted = lintText(
    'She wrote "the sacred hallowed feature" and stopped.',
    "<test>",
    CORRECTION_RULES
  ).hits.find((h) => h.rule === "sacred-register");
  assert.equal(quoted.possibleFp, true);
  assert.equal(quoted.reason, "inside quotation");
});

test("default run combines correction rules with voice rules", () => {
  assert.equal(ALL_RULES.length, VOICE_RULES.length + CORRECTION_RULES.length);
  const report = summarise(
    [lintText("We must leverage the sacred feature and remove the functionality.", "<test>", ALL_RULES)],
    ALL_RULES
  );
  assert.equal(report.totals.byRule["ai-lexicon"].hits, 1);
  assert.equal(report.totals.byRule["sacred-register"].hits, 1);
  assert.equal(report.totals.byRule["delete-instead-of-fix"].hits, 1);
});

test("correction rules are unique and documented", () => {
  const seen = new Set();
  for (const rule of CORRECTION_RULES) {
    assert.ok(rule.id && rule.title && rule.pattern && rule.suggestion);
    assert.ok(!seen.has(rule.id), `duplicate rule id ${rule.id}`);
    seen.add(rule.id);
  }
});
