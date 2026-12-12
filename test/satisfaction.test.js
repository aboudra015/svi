import test from "node:test";
import assert from "node:assert/strict";
import {
  CALLBACK_ATTEMPT_OUTCOMES,
  attemptOutcome,
  buildCallsCsv,
  createInitialState,
  getSatisfaction,
  normalizeState,
  recordCall,
  updateSurvey,
  validateAttemptNote,
} from "../src/domain.js";

const now = new Date(2026, 11, 10, 12, 0);
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();

test("enquête : activée par défaut, question modifiable et vérifiée", () => {
  const state = createInitialState();
  assert.equal(state.config.survey.enabled, true);
  updateSurvey(state, { enabled: false, question: "  Notez   notre accueil de 1 à 5. " });
  assert.deepEqual(state.config.survey, { enabled: false, question: "Notez notre accueil de 1 à 5." });
  assert.throws(() => updateSurvey(state, { enabled: true, question: "Court" }), /10 caractères/);
  assert.throws(() => updateSurvey(state, { enabled: true, question: "x".repeat(201) }), /200/);
  assert.equal(normalizeState({ config: { survey: { enabled: false } } }).config.survey.enabled, false);
  assert.match(normalizeState({ config: {} }).config.survey.question, /de 1/);
});

test("note : de 1 à 5, seulement après une réponse du parcours", () => {
  const state = createInitialState();
  recordCall(state, { option: "1", outcome: "information", satisfaction: 5, createdAt: at(1) });
  assert.throws(() => recordCall(state, { option: "1", outcome: "information", satisfaction: 0 }), /satisfaction/);
  assert.throws(() => recordCall(state, { option: "1", outcome: "information", satisfaction: 4.5 }), /satisfaction/);
  assert.throws(() => recordCall(state, { option: "invalide", outcome: "abandon", satisfaction: 3 }), /satisfaction/);
  assert.equal(normalizeState({ calls: [{ option: "1", outcome: "information", createdAt: at(1), satisfaction: 9 }] }).calls[0].satisfaction, undefined);
});

test("indicateurs de satisfaction et export CSV", () => {
  const state = createInitialState();
  const calls = [
    ["1", "information", 5], ["1", "information", 4], ["2", "transfert_simule", 2],
    ["2", "transfert_simule", null], ["3", "rappel_demande", 3], ["invalide", "abandon", null],
  ];
  calls.forEach(([option, outcome, satisfaction], index) => recordCall(state, { option, outcome, satisfaction, createdAt: at(index + 1) }));
  recordCall(state, { option: "1", outcome: "information", satisfaction: 1, createdAt: at(24 * 20) });
  const result = getSatisfaction(state, now, 7);
  assert.equal(result.eligible, 5, "l'abandon ne compte pas");
  assert.equal(result.responses, 4);
  assert.equal(result.rate, 80);
  assert.equal(result.average, 3.5);
  assert.equal(result.satisfied, 50);
  assert.deepEqual(result.distribution, [0, 1, 1, 1, 1]);
  assert.deepEqual(result.byOption.map((row) => [row.option, row.average]), [["2", 2], ["3", 3], ["1", 4.5]]);
  assert.equal(getSatisfaction(state, now, 30).responses, 5);
  assert.equal(getSatisfaction(createInitialState(), now, 7).average, null);
  const csv = buildCallsCsv(state, now, 7).trim().split("\r\n");
  assert.ok(csv[0].endsWith(";resultat;satisfaction"));
  assert.ok(csv.some((line) => line.endsWith(";5")));
});

test("rappels : issues d'une tentative et note", () => {
  assert.deepEqual(CALLBACK_ATTEMPT_OUTCOMES.filter((outcome) => outcome.closes).map((outcome) => outcome.id), ["joint", "faux_numero"]);
  assert.equal(attemptOutcome("injoignable").closes, false);
  assert.equal(attemptOutcome("inconnu"), null);
  assert.equal(validateAttemptNote("  Rappeler après 15 h \u0007"), "Rappeler après 15 h");
  assert.equal(validateAttemptNote(undefined), "");
  assert.throws(() => validateAttemptNote("x".repeat(501)), /500/);
  assert.throws(() => validateAttemptNote(42), /invalide/);
});
