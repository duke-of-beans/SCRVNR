// David's repeated correction rules, as a data-only rule list.
//
// These are the corrections that keep coming back in review rather than the
// general anti-AI-prose rules already in voice-lint.mjs:
//
//   D14  scrub "sacred"-type language
//   D13  fix a feature instead of deleting it
//   D11  lean in on a gap instead of omitting it
//
// The raw D-records are not in this checkout; the rules below encode the
// corrections as stated in the work order and deliberately stay small so the
// wording can be corrected against the real records later. Each entry uses the
// same shape as voice-lint.mjs so both lists can run through the same engine.

export const CORRECTION_RULES = [
  {
    id: "sacred-register",
    title: "Sacred-register language",
    pattern:
      /\b(?:sacred|sacrosanct|hallowed|holy|divine|divinity|reverent|reverence|sanctified|consecrated|blessed|transcendent|transcendence|mystical|mystic|numinous)\b/i,
    suggestion:
      "name the concrete value or feeling; drop the sacred/holy register",
  },
  {
    id: "delete-instead-of-fix",
    title: "Delete the feature instead of fixing it",
    pattern:
      /\b(?:delete|deletes|deleting|remove|removes|removing|drop|drops|dropping|cut|cuts|cutting|kill|kills|killing|rip out|strip out|deprecate[sd]?|sunset(?:s|ting)?)\b[^.!?\n]{0,60}\b(?:feature|features|functionality|capability|endpoint|workflow|flow|button|option|setting|command|integration)\b/i,
    suggestion:
      "fix the feature; if deletion is the only option, say why repair is impossible",
  },
  {
    id: "omit-the-gap",
    title: "Gap omitted or deferred",
    pattern:
      /\b(?:out of scope|beyond the scope|outside the scope|left as an exercise(?: for the reader)?|omitted for brevity|not covered (?:here|in this)|future work|for a future (?:version|release)|we(?:'ll| will) (?:revisit|address|cover)|(?:leave|leaves|leaving|left)\b[^.!?\n]{0,30}\bfor later|not implemented|not supported yet|TODO|TBD)\b/i,
    suggestion:
      "name the gap and what closing it would take instead of omitting or deferring it",
  },
];
