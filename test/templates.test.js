import test from "node:test";
import assert from "node:assert/strict";
import { FLOW_TEMPLATES, TEMPLATE_CATEGORIES, categoryLabel, groupTemplates, validateTemplateInput } from "../src/templates.js";

test("modèles fournis : chacun a un type connu", () => {
  const ids = TEMPLATE_CATEGORIES.map((category) => category.id);
  for (const template of FLOW_TEMPLATES) assert.ok(ids.includes(template.category), template.id);
  assert.deepEqual(TEMPLATE_CATEGORIES.map((category) => category.label), ["Santé", "Service administratif", "État civil"]);
  assert.equal(categoryLabel("etat_civil"), "État civil");
});

test("groupage par type, dans l'ordre des types puis par nom", () => {
  const groups = groupTemplates(FLOW_TEMPLATES);
  assert.deepEqual(groups.map((group) => group.id), ["sante", "administratif", "etat_civil"]);
  const names = groups[1].templates.map((template) => template.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, "fr")));
  assert.deepEqual(groupTemplates([]), [], "les groupes vides sont omis");
});

test("validation d'un modèle saisi", () => {
  const base = FLOW_TEMPLATES.find((template) => template.id === "hopital");
  const valid = validateTemplateInput({ name: "  CSCom   de Kalaban ", category: "sante", description: "", config: base.config });
  assert.equal(valid.name, "CSCom de Kalaban");
  assert.equal(valid.config.services.length, 3);
  assert.deepEqual(Object.keys(valid.config).sort(), ["closingTime", "greeting", "openingTime", "organization", "services"]);
  assert.throws(() => validateTemplateInput({ name: "X", category: "sante", config: base.config }), /au moins 2/);
  assert.throws(() => validateTemplateInput({ name: "Banque", category: "banque", config: base.config }), /type/);
  assert.throws(() => validateTemplateInput({ name: "Sans accueil", category: "sante", config: { ...base.config, greeting: " " } }), /accueil/);
  assert.throws(() => validateTemplateInput({ name: "Horaires", category: "sante", config: { ...base.config, openingTime: "17:00", closingTime: "08:00" } }), /ouverture/);
});
