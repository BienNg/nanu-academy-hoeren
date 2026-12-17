import assert from "node:assert/strict";
import test from "node:test";
import {
  conjugationAnswerMatches,
  conjugationPairingAccepts,
  conjugationSegments,
  konjunktivIISegments,
  lessonConjugation,
  lessonConjugationLabel,
  presentEnding,
} from "./conjugation.js";

/** "f[ä]hr|st": changed letters in brackets, the ending after the bar. */
function show(infinitive: string, person: string, form: string): string {
  return conjugationSegments(infinitive, person, form)
    .map((segment) => (segment.tone === "change" ? `[${segment.text}]` : segment.tone === "ending" ? `|${segment.text}` : segment.text))
    .join("");
}

test("regular forms split into stem and ending", () => {
  assert.equal(show("fahren", "ich", "fahre"), "fahr|e");
  assert.equal(show("fahren", "wir", "fahren"), "fahr|en");
  assert.equal(show("fahren", "ihr", "fahrt"), "fahr|t");
  assert.equal(show("fahren", "sie/Sie", "fahren"), "fahr|en");
  assert.equal(show("essen", "ihr", "esst"), "ess|t");
});

test("a changed stem vowel is marked", () => {
  assert.equal(show("fahren", "du", "fährst"), "f[ä]hr|st");
  assert.equal(show("fahren", "er/sie/es", "fährt"), "f[ä]hr|t");
  assert.equal(show("schlafen", "du", "schläfst"), "schl[ä]f|st");
  assert.equal(show("geben", "er/sie/es", "gibt"), "g[i]b|t");
  assert.equal(show("sehen", "du", "siehst"), "s[i]eh|st");
});

test("stems in s or ß take t after du", () => {
  assert.equal(presentEnding("ess", "du"), "t");
  assert.equal(show("essen", "du", "isst"), "[i]ss|t");
  assert.equal(show("lesen", "du", "liest"), "l[i]es|t");
  assert.equal(show("lesen", "er/sie/es", "liest"), "l[i]es|t");
});

test("stems in t or d take an e", () => {
  assert.equal(show("arbeiten", "du", "arbeitest"), "arbeit|est");
  assert.equal(show("finden", "er/sie/es", "findet"), "find|et");
});

test("a form without the expected ending stays one piece", () => {
  assert.deepEqual(conjugationSegments("sein", "ich", "bin"), [{ text: "bin", tone: "change" }]);
});

test("answers match the form, with or without the pronoun", () => {
  const row = { person: "er/sie/es", form: "fährt" };
  assert.equal(conjugationAnswerMatches(row, " Fährt "), true);
  assert.equal(conjugationAnswerMatches(row, "sie fährt"), true);
  assert.equal(conjugationAnswerMatches(row, "fahrt"), false);
  assert.equal(conjugationAnswerMatches(row, "du fährt"), false);
});

/** "k[ö]nn|te": changed letters in brackets, the ending after the bar. */
function showKonjunktiv(infinitive: string, person: string, form: string): string {
  return konjunktivIISegments(infinitive, person, form)
    .map((segment) => (segment.tone === "change" ? `[${segment.text}]` : segment.tone === "ending" ? `|${segment.text}` : segment.text))
    .join("");
}

test("Konjunktiv II splits können and werden without special cases", () => {
  assert.equal(showKonjunktiv("können", "ich", "könnte"), "könn[t]|e");
  assert.equal(showKonjunktiv("können", "du", "könntest"), "könn[t]|est");
  assert.equal(showKonjunktiv("können", "er/sie/es", "könnte"), "könn[t]|e");
  assert.equal(showKonjunktiv("können", "wir", "könnten"), "könn[t]|en");
  assert.equal(showKonjunktiv("können", "ihr", "könntet"), "könn[t]|et");
  assert.equal(showKonjunktiv("können", "sie/Sie", "könnten"), "könn[t]|en");
  assert.equal(showKonjunktiv("werden", "ich", "würde"), "w[ü]rd|e");
  assert.equal(showKonjunktiv("werden", "du", "würdest"), "w[ü]rd|est");
  assert.equal(showKonjunktiv("werden", "er/sie/es", "würde"), "w[ü]rd|e");
  assert.equal(showKonjunktiv("werden", "wir", "würden"), "w[ü]rd|en");
  assert.equal(showKonjunktiv("werden", "ihr", "würdet"), "w[ü]rd|et");
  assert.equal(showKonjunktiv("werden", "sie/Sie", "würden"), "w[ü]rd|en");
});

test("Konjunktiv II uses the same ending rule for other verbs", () => {
  assert.equal(showKonjunktiv("haben", "ich", "hätte"), "h[ätt]|e");
  assert.equal(showKonjunktiv("sein", "ich", "wäre"), "[wär]|e");
  assert.equal(showKonjunktiv("müssen", "du", "müsstest"), "müss[t]|est");
  assert.equal(showKonjunktiv("dürfen", "er/sie/es", "dürfte"), "dürf[t]|e");
  assert.equal(showKonjunktiv("sollen", "ihr", "solltet"), "soll[t]|et");
  assert.equal(showKonjunktiv("wollen", "wir", "wollten"), "woll[t]|en");
  assert.equal(showKonjunktiv("mögen", "ich", "möchte"), "mö[cht]|e");
  assert.equal(showKonjunktiv("geben", "du", "gäbest"), "g[ä]b|est");
});

test("shared Konjunktiv II forms are right for every pronoun that uses them", () => {
  const ich = { person: "ich", form: "könnte" };
  const er = { person: "er/sie/es", form: "könnte" };
  const wir = { person: "wir", form: "könnten" };
  const sie = { person: "sie/Sie", form: "könnten" };
  assert.equal(conjugationAnswerMatches(ich, "könnte"), true);
  assert.equal(conjugationAnswerMatches(er, "Könnte"), true);
  assert.equal(conjugationAnswerMatches(er, "sie könnte"), true);
  assert.equal(conjugationAnswerMatches(sie, "Sie könnten."), true);
  assert.equal(conjugationAnswerMatches(wir, "könnten"), true);
  assert.equal(conjugationAnswerMatches(ich, "könnten"), false);
  assert.equal(conjugationAnswerMatches({ person: "ich", form: "würde" }, "würde"), true);
  assert.equal(conjugationAnswerMatches({ person: "er/sie/es", form: "würde" }, "er würde"), true);
});

test("pairing accepts either copy of a shared form", () => {
  const items = [
    { id: "ich", form: "könnte" },
    { id: "er", form: "könnte" },
    { id: "du", form: "könntest" },
    { id: "wir", form: "würden" },
    { id: "sie", form: "würden" },
  ];
  assert.equal(conjugationPairingAccepts(items, "ich", "er"), true);
  assert.equal(conjugationPairingAccepts(items, "er", "ich"), true);
  assert.equal(conjugationPairingAccepts(items, "wir", "sie"), true);
  assert.equal(conjugationPairingAccepts(items, "ich", "du"), false);
  assert.equal(conjugationPairingAccepts(items, "du", "sie"), false);
});

test("Konjunktiv II is its own card, and does not replace Präsens", () => {
  const praesens = { conjugation: [{ person: "ich", form: "kann" }] };
  const konjunktiv = { konjunktivIIConjugation: [{ person: "ich", form: "könnte" }] };
  assert.equal(lessonConjugation(praesens)?.kind, "praesens");
  assert.equal(lessonConjugation(konjunktiv)?.kind, "konjunktiv-ii");
  assert.equal(lessonConjugation(konjunktiv)?.rows[0]?.form, "könnte");
  assert.equal(lessonConjugationLabel("konjunktiv-ii"), "Konjunktiv II");
  assert.equal(lessonConjugationLabel("praesens"), "Präsens");
  assert.equal(lessonConjugationLabel("perfekt"), "Perfekt");
});
