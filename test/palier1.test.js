import test from "node:test";
import assert from "node:assert/strict";
import {
  addAudioAsset,
  addCallback,
  addEndpoint,
  addHoliday,
  assignAudioPrompt,
  assignLanguageMenuPrompt,
  buildCallsCsv,
  buildConfigurationExport,
  createInitialState,
  findOption,
  getHeatmap,
  getMetrics,
  importConfiguration,
  menuOptions,
  normalizeState,
  openingStatus,
  promptAssetId,
  promptSlots,
  recordCall,
  removeAudioAsset,
  updateFlowConfig,
  updateLanguages,
  updateMenuTimeout,
} from "../src/domain.js";
import { easterMonday, easterSunday, holidayOn } from "../src/holidays.js";
import { FLOW_TEMPLATES, applyTemplate } from "../src/templates.js";
import { buildAsteriskDraft, soundName } from "../src/asterisk.js";

const asset = (id, fileName = `${id}.wav`, size = 100) => ({
  id, fileName, mimeType: "audio/wav", size, uploadedAt: "2026-12-01T00:00:00.000Z",
});
const baseServices = (state) => state.config.services.map((service) => ({ ...service }));

test("Easter Monday is computed for any year", () => {
  assert.equal(easterSunday(2025).getDate(), 20);
  assert.equal(easterMonday(2025).getMonth(), 3);
  assert.equal(easterMonday(2025).getDate(), 21);
  assert.deepEqual([easterMonday(2026).getMonth(), easterMonday(2026).getDate()], [3, 6]);
  assert.deepEqual([easterMonday(2027).getMonth(), easterMonday(2027).getDate()], [2, 29]);
});

test("default Mali holidays close the service, including Easter Monday", () => {
  const state = createInitialState();
  assert.equal(holidayOn(state.config.holidays, new Date(2026, 8, 22, 10)), "Fête de l’Indépendance");
  assert.equal(holidayOn(state.config.holidays, new Date(2027, 2, 29, 10)), "Lundi de Pâques");
  assert.equal(holidayOn(state.config.holidays, new Date(2026, 8, 23, 10)), null);
  assert.equal(holidayOn(state.config.holidays, new Date(2027, 0, 14, 10)), "Journée de la Souveraineté retrouvée");
  assert.match(holidayOn(state.config.holidays, new Date(2027, 4, 17, 10)), /^Tabaski/);
  assert.equal(holidayOn(state.config.holidays, new Date(2028, 4, 17, 10)), null, "2027 forecasts do not repeat");
  const status = openingStatus(state.config, new Date(2026, 8, 22, 10)); // mardi 22 septembre 2026
  assert.deepEqual(status, { open: false, reason: "ferie", holiday: "Fête de l’Indépendance" });
  assert.equal(openingStatus(state.config, new Date(2026, 8, 23, 10)).open, true);
});

test("holidays can be added once, for a single date or every year", () => {
  const state = createInitialState();
  addHoliday(state, { kind: "date", date: "2027-03-10", label: "Korité" });
  assert.equal(holidayOn(state.config.holidays, new Date(2027, 2, 10)), "Korité");
  assert.equal(holidayOn(state.config.holidays, new Date(2028, 2, 10)), null, "single date does not repeat");
  assert.throws(() => addHoliday(state, { kind: "date", date: "2027-03-10", label: "Doublon" }), /déjà/);
  assert.throws(() => addHoliday(state, { kind: "fixed", date: "02-30", label: "Impossible" }), /invalide/);
  assert.throws(() => addHoliday(state, { kind: "date", date: "2027-13-01", label: "Mois 13" }), /invalide/);
  assert.throws(() => addHoliday(state, { kind: "fixed", date: "06-01", label: "  " }), /nom/);
  const restored = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.config.holidays.length, state.config.holidays.length);
  assert.equal(normalizeState({ config: { holidays: [] } }).config.holidays.length, 0, "an emptied list stays empty");
});

test("submenus are validated, stored and navigable", () => {
  const state = createInitialState();
  const services = baseServices(state);
  services[1] = {
    ...services[1],
    action: "sousmenu",
    children: [
      { key: "1", label: "Paiement", destination: "Recette", action: "transfert" },
      { key: "2", label: "", destination: "", action: "information" },
      { key: "3", label: "Délais", destination: "Accueil", action: "information", message: "Comptez dix jours." },
    ],
  };
  updateFlowConfig(state, { organization: "Mairie", greeting: "Bonjour", services });
  assert.deepEqual(menuOptions(state.config, "2").map((child) => child.key), ["1", "3"], "empty child dropped");
  assert.equal(findOption(state.config, "2.3").message, "Comptez dix jours.");
  assert.equal(findOption(state.config, "2.2"), null);
  assert.deepEqual(menuOptions(state.config, "1"), [], "not a submenu");
  assert.ok(promptSlots(state.config).some((slot) => slot.slot === "2.3"));

  const noChild = baseServices(state).map((s) => (s.key === "1" ? { ...s, action: "sousmenu", children: [] } : s));
  assert.throws(() => updateFlowConfig(state, { organization: "M", greeting: "B", services: noChild }), /au moins un choix/);
  const half = baseServices(state).map((s) => (s.key === "1"
    ? { ...s, action: "sousmenu", children: [{ key: "1", label: "Libellé seul", destination: "", action: "information" }] }
    : s));
  assert.throws(() => updateFlowConfig(state, { organization: "M", greeting: "B", services: half }), /choix 1\.1/);
  const nested = baseServices(state).map((s) => (s.key === "1"
    ? { ...s, action: "sousmenu", children: [{ key: "1", label: "X", destination: "Y", action: "sousmenu" }] }
    : s));
  assert.throws(() => updateFlowConfig(state, { organization: "M", greeting: "B", services: nested }), /Action invalide/);

  recordCall(state, { option: "2.3", outcome: "information" });
  assert.throws(() => recordCall(state, { option: "2.9", outcome: "information" }), /invalide/);
  assert.equal(getMetrics(state).byOption["2.3"], 1);
});

test("every flow template applies cleanly and survives a reload", () => {
  for (const template of FLOW_TEMPLATES) {
    const state = createInitialState();
    addEndpoint(state, { extension: "2001", label: "Accueil", type: "softphone" });
    applyTemplate(state, template.id);
    const restored = normalizeState(JSON.parse(JSON.stringify(state)));
    assert.deepEqual(restored.config.services, state.config.services, `${template.id} keeps its menu`);
    assert.equal(restored.config.organization, template.config.organization);
    assert.ok(restored.config.openingTime < restored.config.closingTime);
    assert.equal(restored.endpoints.length, 1, "extensions are kept");
    for (const option of restored.config.services.flatMap((service) => [service, ...service.children])) {
      assert.ok(option.label.length <= 48 && option.destination.length <= 48 && option.message.length <= 240);
    }
  }
  assert.throws(() => applyTemplate(createInitialState(), "banque"), /inconnu/);
});

test("languages: French stays first, prompts are stored per language and legacy prompts migrate", () => {
  const state = createInitialState();
  updateLanguages(state, ["bm", "ff"]);
  assert.deepEqual(state.config.languages, ["fr", "bm", "ff"]);
  assert.throws(() => updateLanguages(state, ["xx"]), /inconnue/);
  addAudioAsset(state, asset("fr-accueil"));
  addAudioAsset(state, asset("bm-accueil"));
  assignAudioPrompt(state, "fr", "greeting", "fr-accueil");
  assignAudioPrompt(state, "bm", "greeting", "bm-accueil");
  assignLanguageMenuPrompt(state, "fr-accueil");
  assert.equal(promptAssetId(state.config, "bm", "greeting"), "bm-accueil");
  assert.equal(promptAssetId(state.config, "ff", "greeting"), null);
  removeAudioAsset(state, "fr-accueil");
  assert.equal(state.config.languageMenuPrompt, null);
  assert.equal(promptAssetId(state.config, "fr", "greeting"), null);

  const legacy = normalizeState({
    config: { audioPrompts: { greeting: "a1", "3": "a1", closed: "missing" } },
    audioAssets: [asset("a1")],
  });
  assert.deepEqual(legacy.config.audioPrompts, { fr: { greeting: "a1", "3": "a1" } });
});

test("menu timeout is bounded", () => {
  const state = createInitialState();
  updateMenuTimeout(state, "12");
  assert.equal(state.config.menuTimeoutSeconds, 12);
  assert.throws(() => updateMenuTimeout(state, 2), /entre 5 et 30/);
  assert.throws(() => updateMenuTimeout(state, 8.5), /entre 5 et 30/);
  assert.equal(normalizeState({ config: { menuTimeoutSeconds: 99 } }).config.menuTimeoutSeconds, 8);
});

test("configuration export and import round-trip, re-linking local audio by name and size", () => {
  const source = createInitialState();
  applyTemplate(source, "caisse-sociale");
  updateLanguages(source, ["bm"]);
  addAudioAsset(source, asset("x1", "accueil-bm.wav", 321));
  assignAudioPrompt(source, "bm", "greeting", "x1");
  addEndpoint(source, { extension: "2001", label: "Service des employeurs", type: "softphone" });
  addHoliday(source, { kind: "date", date: "2027-06-15", label: "Achoura" });
  const exported = JSON.parse(JSON.stringify(buildConfigurationExport(source)));
  assert.equal(JSON.stringify(exported).includes("x1"), false, "no internal asset id leaks");

  const target = createInitialState();
  addAudioAsset(target, asset("local-9", "accueil-bm.wav", 321));
  target.calls.push({ option: "1", outcome: "information", createdAt: new Date().toISOString() });
  addCallback(target, { phone: "70123456", reason: "autre" });
  const warnings = importConfiguration(target, exported);
  assert.deepEqual(warnings, []);
  assert.equal(target.config.organization, "Caisse de sécurité sociale");
  assert.deepEqual(target.config.services, source.config.services);
  assert.deepEqual(target.config.languages, ["fr", "bm"]);
  assert.equal(promptAssetId(target.config, "bm", "greeting"), "local-9");
  assert.equal(target.endpoints[0].extension, "2001");
  assert.notEqual(target.endpoints[0].id, source.endpoints[0].id);
  assert.ok(target.config.holidays.some((holiday) => holiday.label === "Achoura"));
  assert.equal(target.calls.length, 1, "statistics kept");
  assert.equal(target.callbacks.length, 1, "callbacks kept");

  const missingAudio = createInitialState();
  assert.match(importConfiguration(missingAudio, exported)[0], /absent/);
  assert.throws(() => importConfiguration(createInitialState(), { format: "autre" }), /Format inconnu/);
  assert.throws(() => importConfiguration(createInitialState(), []), /configuration/);
});

test("a v1 export (before submenus) can still be imported", () => {
  const state = createInitialState();
  addAudioAsset(state, asset("a", "accueil.wav", 10));
  const warnings = importConfiguration(state, {
    format: "svi-mali-configuration-v1",
    organization: "Ancienne config",
    voiceSettings: { openingTime: "07:00", closingTime: "15:00", greetingText: "Bonjour" },
    sipProfile: { server: "pbx.exemple.ml", port: 5061, transport: "tls" },
    endpoints: [{ id: "old", extension: "3001", label: "Poste", type: "softphone" }, { extension: "12", label: "Trop court", type: "softphone" }],
    audioPrompts: [{ key: "greeting", asset: { fileName: "accueil.wav", mimeType: "audio/wav", size: 10 } }],
  });
  assert.equal(state.config.organization, "Ancienne config");
  assert.equal(state.config.openingTime, "07:00");
  assert.equal(state.config.sipTransport, "tls");
  assert.equal(promptAssetId(state.config, "fr", "greeting"), "a");
  assert.equal(state.endpoints.length, 1);
  assert.ok(warnings.some((warning) => /menu/.test(warning)));
  assert.ok(warnings.some((warning) => /1 extension/.test(warning)));
});

test("reports cover the chosen period, a weekday-by-hour heatmap and a safe CSV", () => {
  const state = createInitialState();
  const now = new Date(2026, 11, 11, 18, 0); // vendredi
  const at = (daysAgo, hour) => new Date(2026, 11, 11 - daysAgo, hour, 15).toISOString();
  state.calls.push(
    { option: "1", outcome: "information", createdAt: at(0, 9) },
    { option: "1", outcome: "information", createdAt: at(0, 9) },
    { option: "2", outcome: "transfert_simule", createdAt: at(10, 14) },
    { option: "aucune", outcome: "hors_horaires", createdAt: at(20, 20) },
  );
  assert.equal(getMetrics(state, now, 7).total, 2);
  assert.equal(getMetrics(state, now, 14).total, 3);
  const month = getMetrics(state, now, 30);
  assert.equal(month.total, 4);
  assert.equal(month.daily.length, 30);
  assert.equal(month.outcomes.closed, 1);
  const heatmap = getHeatmap(state, now, 30);
  assert.equal(heatmap.counts[4][9], 2, "Friday 9 h");
  assert.deepEqual(heatmap.peak, { day: 4, hour: 9, count: 2 });
  assert.equal(heatmap.levels[4][9], 4);

  addCallback(state, { phone: "76543210", reason: "autre" });
  const csv = buildCallsCsv(state, now, 30);
  assert.ok(csv.startsWith("﻿date;heure;jour;option;resultat"));
  assert.equal(csv.trim().split("\r\n").length, 5);
  assert.equal(csv.includes("76543210"), false, "no phone number in the CSV");
  assert.match(csv, /2026-12-11;09:15;vendredi;1;Information diffusée/);
});

test("Asterisk draft: no secret, resolved destinations, holidays and sanitized comments", () => {
  const state = createInitialState();
  applyTemplate(state, "mairie");
  updateLanguages(state, ["bm"]);
  state.config.sipTransport = "tls";
  state.config.sipPort = 5061;
  addEndpoint(state, { extension: "2001", label: "Bureau des mariages", type: "softphone" });
  addEndpoint(state, { extension: "2100", label: "Accueil", type: "analog", gateway: "GW", port: "FXS 1" });
  addHoliday(state, { kind: "date", date: "2027-03-10", label: "Korité" });
  state.config.services[1].label = "Urbanisme\nexten => 9,1,Dial(PJSIP/9999)";
  const { extensionsConf, pjsipConf } = buildAsteriskDraft(state, new Date(2026, 11, 11, 10));

  assert.doesNotMatch(pjsipConf, /^password=/m, "no password line");
  assert.match(pjsipConf, /^protocol=tls$/m);
  assert.match(pjsipConf, /^bind=0\.0\.0\.0:5061$/m);
  assert.match(pjsipConf, /\[2100\][\s\S]*FXS 1|FXS 1[\s\S]*\[2100\]/);
  assert.match(extensionsConf, /^SVI_DEST_1_2=PJSIP\/2001 /m, "destination resolved by extension label");
  assert.match(extensionsConf, /^SVI_DEST_1_3=A_DEFINIR /m);
  assert.match(extensionsConf, /GotoIfTime\(\*,\*,22,sep\?svi-ferme,s,1\)/);
  assert.match(extensionsConf, /"2027-03-10"\]\?svi-ferme/);
  assert.match(extensionsConf, /"2027-03-29"\]\?svi-ferme/, "Easter Monday of next year");
  assert.match(extensionsConf, /GotoIfTime\(07:30-15:59,mon-fri,\*,\*\?svi-langue,s,1\)/, "closing minute excluded");
  assert.match(extensionsConf, /exten => 2,1,Set\(CHANNEL\(language\)=bm\)/);
  assert.match(extensionsConf, /exten => #,1,Goto\(svi-menu,s,annonce\)/, "# goes back from the submenu");
  assert.doesNotMatch(extensionsConf, /^exten => 9,1,Dial/m, "a newline in a label cannot inject dialplan");
  assert.equal(soundName("2.3"), "option-2-3");
  assert.equal(soundName("greeting"), "accueil");
});
