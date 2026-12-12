/**
 * Tests d'intégration du serveur sur une vraie base PostgreSQL.
 * Ils ne s'exécutent que si TEST_DATABASE_URL est défini (la base est entièrement vidée).
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createApp } from "../server/app.js";
import { createPool, migrate } from "../server/db.js";
import { totpCode, verifyPassword } from "../server/security.js";
import { FLOW_TEMPLATES } from "../src/templates.js";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const SETUP_TOKEN = "jeton-de-test-0123456789";
const PASSWORD = "Mot-de-passe-solide-2026";

const wav = () => {
  const buffer = Buffer.alloc(64);
  buffer.write("RIFF", 0);
  buffer.write("WAVEfmt ", 8);
  return buffer;
};

test("serveur : comptes, rôles et données par structure", { skip: !DATABASE_URL && "TEST_DATABASE_URL non défini" }, async (t) => {
  const pool = createPool(DATABASE_URL);
  await pool.query("drop schema public cascade; create schema public;");
  await migrate(pool);
  await migrate(pool); // idempotent
  const dataKey = crypto.randomBytes(32);
  const app = createApp({ pool, dataKey, setupToken: SETUP_TOKEN, secureCookies: false, trustProxy: false });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    await pool.end();
  });

  /** Petit client avec cookie de session. */
  const client = () => {
    let cookie = "";
    const call = async (method, path, body, headers = {}) => {
      const isBinary = Buffer.isBuffer(body);
      const response = await fetch(base + path, {
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(method !== "GET" ? { "x-svi-request": "1" } : {}),
          ...(body !== undefined && !isBinary ? { "content-type": "application/json" } : {}),
          ...(isBinary ? { "content-type": "application/octet-stream" } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : isBinary ? body : JSON.stringify(body),
      });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0].endsWith("=") ? "" : setCookie.split(";")[0];
      const type = response.headers.get("content-type") ?? "";
      const data = type.includes("json") ? await response.json() : await response.arrayBuffer();
      return { status: response.status, data, headers: response.headers };
    };
    return {
      get: (path) => call("GET", path),
      post: (path, body, headers) => call("POST", path, body ?? {}, headers),
      put: (path, body) => call("PUT", path, body),
      patch: (path, body) => call("PATCH", path, body),
      delete: (path) => call("DELETE", path),
      raw: call,
    };
  };

  const login = async (email, password = PASSWORD, extra = {}) => {
    const c = client();
    const response = await c.post("/api/auth/login", { email, password, ...extra });
    return { c, response };
  };

  // ---- Initialisation ----
  const root = client();
  assert.equal((await root.get("/api/setup")).data.needed, true);
  assert.equal((await root.raw("POST", "/api/setup", { token: SETUP_TOKEN }, { "x-svi-request": "" })).status, 403, "CSRF : en-tête obligatoire");
  assert.equal((await root.post("/api/setup", { token: "mauvais", email: "a@b.ml", name: "A", password: PASSWORD })).status, 403);
  assert.equal((await root.post("/api/setup", { token: SETUP_TOKEN, email: "abou@svi.ml", name: "Abou", password: "court" })).status, 400);
  const setup = await root.post("/api/setup", { token: SETUP_TOKEN, email: "Abou@SVI.ml", name: "Abou Dramé", password: PASSWORD });
  assert.equal(setup.status, 201);
  assert.equal(setup.data.user.role, "super_admin");
  assert.equal((await root.get("/api/setup")).data.needed, false);
  assert.equal((await root.post("/api/setup", { token: SETUP_TOKEN, email: "x@y.ml", name: "X", password: PASSWORD })).status, 409);
  const { rows: stored } = await pool.query("select password_hash from users where email = 'abou@svi.ml'");
  assert.match(stored[0].password_hash, /^scrypt\$/);
  assert.equal(await verifyPassword(PASSWORD, stored[0].password_hash), true);

  // ---- Super-admin : structures et comptes ----
  const superAdmin = root;
  const orgA = (await superAdmin.post("/api/orgs", { name: "Mairie de Kati" })).data.organization;
  const orgB = (await superAdmin.post("/api/orgs", { name: "INPS Bamako" })).data.organization;
  assert.equal((await superAdmin.post("/api/orgs", { name: "mairie de kati" })).status, 409, "nom unique sans tenir compte de la casse");
  assert.equal((await superAdmin.get("/api/orgs")).data.organizations.length, 2);

  // Structure rattachée à un modèle : parcours prêt, au nom de la structure
  const inpsTemplate = FLOW_TEMPLATES.find((template) => template.id === "inps");
  assert.equal((await superAdmin.post("/api/orgs", { name: "Modèle inconnu", templateId: "banque" })).status, 400);
  const linked = await superAdmin.post("/api/orgs", { name: "INPS Ségou", templateId: "inps" });
  assert.equal(linked.status, 201);
  assert.equal(linked.data.organization.template_id, "inps");
  const linkedState = (await superAdmin.get(`/api/orgs/${linked.data.organization.id}/state`)).data;
  assert.equal(linkedState.organization.templateId, "inps");
  assert.equal(linkedState.config.organization, "INPS Ségou");
  assert.equal(linkedState.config.greeting, inpsTemplate.config.greeting);
  assert.deepEqual(linkedState.config.services.map((service) => service.label), inpsTemplate.config.services.map((service) => service.label));
  assert.equal((await superAdmin.get("/api/orgs")).data.organizations.find((org) => org.name === "INPS Ségou").template_id, "inps");
  assert.equal((await superAdmin.get(`/api/orgs/${orgA.id}/state`)).data.organization.templateId, null, "parcours vierge par défaut");

  const createUser = (body) => superAdmin.post("/api/users", { password: PASSWORD, ...body });
  assert.equal((await createUser({ email: "admin@kati.ml", name: "Admin Kati", role: "org_admin", organizationId: orgA.id })).status, 201);
  assert.equal((await createUser({ email: "admin@kati.ml", name: "Doublon", role: "agent", organizationId: orgA.id })).status, 409);
  assert.equal((await createUser({ email: "x@kati.ml", name: "X", role: "super_admin", organizationId: orgA.id })).status, 201,
    "un super-admin est créé sans structure, même si une structure est envoyée");
  assert.equal((await createUser({ email: "orphelin@kati.ml", name: "Sans structure", role: "agent" })).status, 403);

  // ---- Admin de structure : mot de passe provisoire obligatoire ----
  const { c: adminA, response: adminLogin } = await login("admin@kati.ml");
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.data.user.mustChangePassword, true);
  const blocked = await adminA.get(`/api/orgs/${orgA.id}/state`);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.mustChangePassword, true);
  assert.equal((await adminA.post("/api/auth/password", { currentPassword: PASSWORD, newPassword: "faible" })).status, 400);
  assert.equal((await adminA.post("/api/auth/password", { currentPassword: PASSWORD, newPassword: "Nouveau-mot-de-passe-42" })).status, 200);
  assert.equal((await adminA.get(`/api/orgs/${orgA.id}/state`)).status, 200);

  // L'admin de structure crée son équipe, pas ailleurs, pas de super-admin
  assert.equal((await adminA.post("/api/users", { email: "sup@kati.ml", name: "Superviseur", role: "supervisor", organizationId: orgA.id, password: PASSWORD })).status, 201);
  assert.equal((await adminA.post("/api/users", { email: "agent@kati.ml", name: "Agent", role: "agent", organizationId: orgA.id, password: PASSWORD })).status, 201);
  assert.equal((await adminA.post("/api/users", { email: "intrus@inps.ml", name: "Intrus", role: "agent", organizationId: orgB.id, password: PASSWORD })).status, 403);
  assert.equal((await adminA.post("/api/users", { email: "boss@kati.ml", name: "Boss", role: "super_admin", password: PASSWORD })).status, 403);
  assert.equal((await adminA.get("/api/users")).data.users.length, 3, "ne voit que sa structure");
  assert.equal((await adminA.get(`/api/orgs/${orgB.id}/state`)).status, 403, "pas d'accès à une autre structure");
  assert.equal((await adminA.get("/api/orgs")).status, 403);

  // Configuration : normalisée par le serveur
  const state = (await adminA.get(`/api/orgs/${orgA.id}/state`)).data;
  assert.equal(state.config.organization, "Mairie de Kati");
  const config = { ...state.config, organization: "  Mairie de Kati  ", greeting: "Bienvenue à Kati.", menuTimeoutSeconds: 999 };
  const saved = await adminA.put(`/api/orgs/${orgA.id}/config`, { config, endpoints: [{ id: "e1", extension: "2001", label: "Accueil", type: "softphone" }] });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.config.organization, "Mairie de Kati");
  assert.equal(saved.data.config.menuTimeoutSeconds, 8, "valeur hors limites corrigée");
  assert.equal(saved.data.endpoints.length, 1);

  // Rattachement à un modèle par l'admin de structure : le nom et les extensions sont conservés
  assert.equal((await adminA.post(`/api/orgs/${orgB.id}/template`, { templateId: "mairie" })).status, 403);
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/template`, { templateId: "inconnu" })).status, 400);
  const relinked = await adminA.post(`/api/orgs/${orgA.id}/template`, { templateId: "mairie" });
  assert.equal(relinked.status, 200);
  assert.equal(relinked.data.config.organization, "Mairie de Kati");
  assert.equal(relinked.data.config.greeting, FLOW_TEMPLATES.find((template) => template.id === "mairie").config.greeting);
  assert.equal(relinked.data.endpoints.length, 1);
  assert.equal((await adminA.get(`/api/orgs/${orgA.id}/state`)).data.organization.templateId, "mairie");

  // ---- Modèles de parcours : groupés par type, créés, modifiés, désactivés ----
  const listed = (await superAdmin.get("/api/templates")).data.templates;
  assert.equal(listed.length, FLOW_TEMPLATES.length);
  assert.equal(listed.find((template) => template.id === "hopital").category, "sante");
  assert.equal(listed.find((template) => template.id === "mairie").structures, 1);
  const hospital = FLOW_TEMPLATES.find((template) => template.id === "hopital");
  const draft = { name: "CSCom de Kalaban", category: "sante", description: "Consultations et vaccinations", config: { ...hospital.config, greeting: "Bienvenue au CSCom. Pour parler à un agent, tapez 0." } };
  assert.equal((await adminA.post("/api/templates", draft)).status, 403, "réservé au super-administrateur");
  assert.equal((await superAdmin.post("/api/templates", { ...draft, category: "banque" })).status, 400);
  assert.equal((await superAdmin.post("/api/templates", { ...draft, config: { ...draft.config, greeting: "" } })).status, 400);
  assert.equal((await superAdmin.post("/api/templates", { ...draft, config: { ...draft.config, openingTime: "18:00" } })).status, 400);
  const created = await superAdmin.post("/api/templates", draft);
  assert.equal(created.status, 201);
  const cscom = created.data.template;
  assert.match(cscom.id, /^cscom-de-kalaban-[0-9a-f]{6}$/);
  assert.equal(cscom.active, true);
  assert.equal(cscom.builtin, false);
  assert.equal((await superAdmin.post("/api/templates", { ...draft, name: "cscom de kalaban" })).status, 409);

  const clinic = await superAdmin.post("/api/orgs", { name: "CSCom Kalaban Coro", templateId: cscom.id });
  assert.equal(clinic.status, 201);
  const renamed = await superAdmin.patch(`/api/templates/${cscom.id}`, { config: { ...draft.config, greeting: "Bienvenue au centre de santé communautaire." } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.template.structures, 1);
  assert.equal((await superAdmin.get(`/api/orgs/${clinic.data.organization.id}/state`)).data.config.greeting, draft.config.greeting,
    "une modification ne touche pas les structures sans demande explicite");
  assert.equal((await adminA.post(`/api/templates/${cscom.id}/apply-linked`)).status, 403);
  const propagated = await superAdmin.post(`/api/templates/${cscom.id}/apply-linked`);
  assert.equal(propagated.data.updated, 1);
  const clinicState = (await superAdmin.get(`/api/orgs/${clinic.data.organization.id}/state`)).data;
  assert.equal(clinicState.config.greeting, "Bienvenue au centre de santé communautaire.");
  assert.equal(clinicState.config.organization, "CSCom Kalaban Coro");

  const disabled = await superAdmin.patch(`/api/templates/${cscom.id}`, { active: false });
  assert.equal(disabled.data.template.active, false);
  assert.equal((await superAdmin.post("/api/orgs", { name: "CSCom Sabalibougou", templateId: cscom.id })).status, 400, "modèle désactivé non proposé");
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/template`, { templateId: cscom.id })).status, 400);
  assert.equal((await adminA.get("/api/templates")).data.templates.some((template) => template.id === cscom.id), false);
  assert.equal((await superAdmin.get("/api/templates")).data.templates.find((template) => template.id === cscom.id).active, false);
  assert.equal((await superAdmin.get(`/api/orgs/${clinic.data.organization.id}/state`)).data.organization.templateId, cscom.id,
    "les structures rattachées gardent leur lien");
  assert.equal((await superAdmin.patch(`/api/templates/${cscom.id}`, { active: true })).data.template.active, true);
  assert.equal((await superAdmin.patch("/api/templates/inconnu", { active: false })).status, 404);

  // Appels et rappels (numéros chiffrés en base)
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/calls`, { option: "1", outcome: "information" })).status, 201);
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/calls`, { option: "9", outcome: "information" })).status, 400);
  // Note de satisfaction (1 à 5) seulement après une réponse du parcours
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/calls`, { option: "2", outcome: "transfert_simule", satisfaction: 4 })).status, 201);
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/calls`, { option: "1", outcome: "information", satisfaction: 6 })).status, 400);
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/calls`, { option: "invalide", outcome: "abandon", satisfaction: 3 })).status, 400);
  assert.equal((await adminA.get(`/api/orgs/${orgA.id}/state`)).data.calls.find((call) => call.option === "2").satisfaction, 4);
  const callback = await adminA.post(`/api/orgs/${orgA.id}/callbacks`, { phone: "70 12 34 56", reason: "autre" });
  assert.equal(callback.status, 201);
  assert.equal((await adminA.post(`/api/orgs/${orgA.id}/callbacks`, { phone: "000", reason: "autre" })).status, 400);
  const { rows: rawCallbacks } = await pool.query("select phone_encrypted from callbacks");
  assert.doesNotMatch(rawCallbacks[0].phone_encrypted, /70123456/);
  assert.match(rawCallbacks[0].phone_encrypted, /^v1\./);

  // Audio : contenu vérifié côté serveur
  const html = await adminA.post(`/api/orgs/${orgA.id}/audio`, Buffer.from("<!doctype html><script>alert(1)</script>"), { "x-file-name": "annonce.wav" });
  assert.equal(html.status, 400);
  const upload = await adminA.post(`/api/orgs/${orgA.id}/audio`, wav(), { "x-file-name": encodeURIComponent("accueil é.wav") });
  assert.equal(upload.status, 201);
  assert.equal(upload.data.asset.mimeType, "audio/wav");
  assert.equal(upload.data.asset.fileName, "accueil é.wav");
  const withPrompt = { ...saved.data.config, audioPrompts: { fr: { greeting: upload.data.asset.id } } };
  await adminA.put(`/api/orgs/${orgA.id}/config`, { config: withPrompt, endpoints: saved.data.endpoints });
  const audio = await adminA.get(`/api/orgs/${orgA.id}/audio/${upload.data.asset.id}`);
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get("content-type"), "audio/wav");
  assert.equal(audio.headers.get("x-content-type-options"), "nosniff");
  const removed = await adminA.delete(`/api/orgs/${orgA.id}/audio/${upload.data.asset.id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.data.config.audioPrompts.fr, {}, "association retirée avec le fichier");

  // ---- Superviseur : lecture seule ----
  const { c: sup } = await login("sup@kati.ml");
  await sup.post("/api/auth/password", { currentPassword: PASSWORD, newPassword: "Superviseur-Kati-2026" });
  const supState = (await sup.get(`/api/orgs/${orgA.id}/state`)).data;
  assert.equal(supState.calls.length, 2);
  assert.equal(supState.callbacks[0].phone, "70123456");
  assert.equal((await sup.put(`/api/orgs/${orgA.id}/config`, { config: supState.config, endpoints: [] })).status, 403);
  assert.equal((await sup.post(`/api/orgs/${orgA.id}/template`, { templateId: "mairie" })).status, 403);
  assert.equal((await sup.post(`/api/orgs/${orgA.id}/calls`, { option: "1", outcome: "information" })).status, 403);
  assert.equal((await sup.patch(`/api/orgs/${orgA.id}/callbacks/${callback.data.callback.id}`, { status: "completed" })).status, 403);
  assert.equal((await sup.get("/api/users")).status, 403);

  // ---- Agent : rappels uniquement ----
  const { c: agent } = await login("agent@kati.ml");
  await agent.post("/api/auth/password", { currentPassword: PASSWORD, newPassword: "Agent-Kati-2026!" });
  const agentState = (await agent.get(`/api/orgs/${orgA.id}/state`)).data;
  assert.deepEqual(agentState.calls, []);
  assert.deepEqual(agentState.endpoints, []);
  assert.deepEqual(agentState.audioAssets, []);
  assert.equal(agentState.callbacks.length, 1);
  assert.equal((await agent.patch(`/api/orgs/${orgA.id}/callbacks/${callback.data.callback.id}`, { status: "completed" })).status, 200);
  assert.equal((await agent.delete(`/api/orgs/${orgA.id}/callbacks/${callback.data.callback.id}`)).status, 403);
  assert.equal((await agent.put(`/api/orgs/${orgA.id}/config`, { config: agentState.config })).status, 403);
  assert.equal((await agent.get(`/api/orgs/${orgB.id}/state`)).status, 403);
  assert.equal((await agent.get("/api/audit")).status, 403);

  // ---- Suivi des rappels : attribution, tentatives, historique ----
  assert.equal((await adminA.post("/api/users", { email: "agent2@kati.ml", name: "Awa Traoré", role: "agent", organizationId: orgA.id, password: PASSWORD })).status, 201);
  const { c: agent2 } = await login("agent2@kati.ml");
  await agent2.post("/api/auth/password", { currentPassword: PASSWORD, newPassword: "Agent-Deux-Kati-2026" });
  const team = (await adminA.get("/api/users")).data.users;
  const agentId = team.find((user) => user.email === "agent@kati.ml").id;
  const agent2Id = team.find((user) => user.email === "agent2@kati.ml").id;
  const supId = team.find((user) => user.email === "sup@kati.ml").id;
  assert.equal(agentState.assignees, undefined, "l'agent ne reçoit pas la liste d'attribution");
  const supTeam = (await sup.get(`/api/orgs/${orgA.id}/state`)).data.assignees;
  assert.ok(supTeam.some((user) => user.id === agentId) && !supTeam.some((user) => user.id === supId));

  const cb2 = (await adminA.post(`/api/orgs/${orgA.id}/callbacks`, { phone: "76 11 22 33", reason: "rendez-vous" })).data.callback;
  assert.equal(cb2.assignedTo, null);
  assert.equal(cb2.attempts, 0);
  const cbUrl = `/api/orgs/${orgA.id}/callbacks/${cb2.id}`;
  assert.equal((await sup.patch(cbUrl, { assignedTo: supId })).status, 400, "un superviseur ne reçoit pas de rappels");
  assert.equal((await sup.patch(cbUrl, { assignedTo: "pas-un-uuid" })).status, 400);
  const assigned = await sup.patch(cbUrl, { assignedTo: agentId });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.data.callback.assignedTo.name, "Agent");
  assert.equal((await agent2.patch(cbUrl, { assignedTo: agent2Id })).status, 403, "rappel d'un collègue");
  assert.equal((await agent2.post(`${cbUrl}/attempts`, { outcome: "injoignable" })).status, 403);
  assert.equal((await agent2.patch(cbUrl, { status: "completed" })).status, 403);
  assert.equal((await agent.post(`${cbUrl}/attempts`, { outcome: "rappele" })).status, 400);
  assert.equal((await agent.post(`${cbUrl}/attempts`, { outcome: "injoignable", note: "x".repeat(501) })).status, 400);
  const first = await agent.post(`${cbUrl}/attempts`, { outcome: "injoignable", note: "Rappeler après 15 h" });
  assert.equal(first.status, 201);
  assert.equal(first.data.callback.attempts, 1);
  assert.equal(first.data.callback.status, "pending");
  assert.equal(first.data.callback.lastAttempt.outcome, "injoignable");
  const { rows: rawNotes } = await pool.query("select note_encrypted from callback_events where note_encrypted is not null");
  assert.match(rawNotes[0].note_encrypted, /^v1\./);
  assert.doesNotMatch(rawNotes[0].note_encrypted, /15 h/);
  assert.equal((await agent.patch(cbUrl, { assignedTo: agent2Id })).status, 403, "un agent ne confie pas un rappel à un collègue");
  assert.equal((await agent.patch(cbUrl, { assignedTo: null })).data.callback.assignedTo, null, "l'agent peut se désister");
  assert.equal((await agent2.patch(cbUrl, { assignedTo: agent2Id })).data.callback.assignedTo.id, agent2Id, "prise en charge");
  const done = await agent2.post(`${cbUrl}/attempts`, { outcome: "joint", note: "Rendez-vous fixé mardi" });
  assert.equal(done.data.callback.status, "completed");
  assert.equal(done.data.callback.attempts, 2);
  assert.equal((await agent2.post(`${cbUrl}/attempts`, { outcome: "joint" })).status, 409);
  const history = await sup.get(`${cbUrl}/history`);
  assert.equal(history.status, 200);
  assert.deepEqual(history.data.events.map((event) => event.kind), ["assigned", "attempt", "assigned", "assigned", "attempt", "status"]);
  assert.equal(history.data.events[1].note, "Rappeler après 15 h");
  assert.equal(history.data.events[1].by, "Agent");
  assert.equal(history.data.events[0].assignee, "Agent");
  assert.equal(history.data.events[5].status, "completed");
  assert.equal((await agent.get(`/api/orgs/${orgB.id}/callbacks/${cb2.id}/history`)).status, 403);
  assert.equal((await adminA.get(`/api/orgs/${orgA.id}/callbacks/00000000-0000-0000-0000-000000000000/history`)).status, 404);

  const cb3 = (await adminA.post(`/api/orgs/${orgA.id}/callbacks`, { phone: "66 00 11 22", reason: "information" })).data.callback;
  const auto = await agent.post(`/api/orgs/${orgA.id}/callbacks/${cb3.id}/attempts`, { outcome: "messagerie" });
  assert.equal(auto.data.callback.assignedTo.id, agentId, "une tentative sur un rappel libre l'attribue à l'agent");
  assert.equal((await adminA.patch(`/api/orgs/${orgA.id}/callbacks/${cb3.id}`, { assignedTo: agent2Id })).data.callback.assignedTo.id, agent2Id, "l'administrateur réattribue");

  // ---- Verrouillage après 5 échecs ----
  for (let i = 0; i < 5; i += 1) assert.equal((await login("agent@kati.ml", "mauvais")).response.status, 401);
  assert.equal((await login("agent@kati.ml", "Agent-Kati-2026!")).response.status, 401, "verrouillé même avec le bon mot de passe");
  assert.equal((await login("inconnu@kati.ml", "x")).response.status, 401);

  // Réinitialisation par l'admin : déverrouille et impose un nouveau changement
  const agentRow = (await adminA.get("/api/users")).data.users.find((user) => user.email === "agent@kati.ml");
  assert.equal((await adminA.patch(`/api/users/${agentRow.id}`, { password: "Provisoire-Agent-2026" })).status, 200);
  const relog = await login("agent@kati.ml", "Provisoire-Agent-2026");
  assert.equal(relog.response.status, 200);
  assert.equal(relog.response.data.user.mustChangePassword, true);
  const adminRow = (await adminA.get("/api/users")).data.users.find((user) => user.email === "admin@kati.ml");
  assert.equal((await adminA.patch(`/api/users/${adminRow.id}`, { active: false })).status, 400, "pas d'auto-désactivation");
  assert.equal((await adminA.patch(`/api/users/${agentRow.id}`, { role: "super_admin" })).status, 403);

  // ---- Double authentification ----
  const totpSetup = await superAdmin.post("/api/auth/totp/setup");
  assert.match(totpSetup.data.uri, /^otpauth:\/\/totp\//);
  assert.equal((await superAdmin.post("/api/auth/totp/enable", { code: "000000" })).status, 400);
  assert.equal((await superAdmin.post("/api/auth/totp/enable", { code: totpCode(totpSetup.data.secret) })).status, 200);
  const noCode = await login("abou@svi.ml");
  assert.equal(noCode.response.status, 401);
  assert.equal(noCode.response.data.mfaRequired, true);
  const withCode = await login("abou@svi.ml", PASSWORD, { totp: totpCode(totpSetup.data.secret) });
  assert.equal(withCode.response.status, 200);
  const { rows: secrets } = await pool.query("select totp_secret from users where email = 'abou@svi.ml'");
  assert.doesNotMatch(secrets[0].totp_secret, new RegExp(totpSetup.data.secret), "secret TOTP chiffré");

  // ---- Désactivation d'une structure : ses comptes sont déconnectés ----
  assert.equal((await superAdmin.patch(`/api/orgs/${orgA.id}`, { active: false })).status, 200);
  assert.equal((await adminA.get(`/api/orgs/${orgA.id}/state`)).status, 401);
  assert.equal((await login("sup@kati.ml", "Superviseur-Kati-2026")).response.status, 401);
  await superAdmin.patch(`/api/orgs/${orgA.id}`, { active: true });

  // ---- Journal d'audit et en-têtes ----
  const auditEntries = (await superAdmin.get("/api/audit")).data.entries.map((entry) => entry.action);
  for (const action of ["setup.super_admin", "org.created", "user.created", "auth.login", "auth.account_locked", "config.updated", "audio.uploaded", "callback.status", "auth.totp_enabled", "org.updated"]) {
    assert.ok(auditEntries.includes(action), `journal : ${action}`);
  }
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal((await fetch(`${base}/server/app.js`)).status, 404, "le code serveur n'est pas servi");
  assert.equal((await fetch(`${base}/package.json`)).status, 404);
  assert.equal((await fetch(`${base}/src/domain.js`)).status, 200);

  // Déconnexion
  assert.equal((await superAdmin.post("/api/auth/logout")).status, 200);
  assert.equal((await superAdmin.get("/api/auth/me")).status, 401);
});
