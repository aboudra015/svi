import test from "node:test";
import assert from "node:assert/strict";
import {
  addAudioAsset,
  addCallback,
  addEndpoint,
  assignAudioPrompt,
  buildConfigurationExport,
  buildEndpointExport,
  createInitialState,
  detectAudioSignature,
  getMetrics,
  isOpenAt,
  localDateKey,
  normalizePhone,
  normalizeState,
  outcomeForAction,
  purgeExpired,
  removeAudioAsset,
  removeEndpoint,
  recordCall,
  updateEndpoint,
  updateCallbackStatus,
  updateFlowConfig,
  updateOpeningHours,
  validateAudioFile,
  validatePhone,
} from "../src/domain.js";

test("phone validation accepts local and +223 numbers but rejects malformed input", () => {
  assert.equal(validatePhone("70 12 34 56"), true);
  assert.equal(validatePhone("+223 70 12 34 56"), true);
  assert.equal(validatePhone("1234567"), false);
  assert.equal(validatePhone("+224 70 12 34 56"), false);
});

test("callback requests retain only the requested number and a coarse reason", () => {
  const state = createInitialState();
  const callback = addCallback(state, { phone: "+223 70 12 34 56", reason: "information" });
  assert.equal(callback.phone, "+22370123456");
  assert.equal(callback.status, "pending");
  assert.equal("callerId" in callback, false);
  assert.equal("recording" in callback, false);
  assert.throws(() => addCallback(state, { phone: "123", reason: "information" }), TypeError);
  assert.throws(() => addCallback(state, { phone: "70123456", reason: "résultat médical" }), TypeError);
});

test("call reports are aggregate-only and callback status is tracked", () => {
  const state = createInitialState();
  const callback = addCallback(state, { phone: "70123456", reason: "rendez-vous" });
  recordCall(state, { option: "3", outcome: "rappel_demande" });
  recordCall(state, { option: "0", outcome: "transfert_simule" });
  const metrics = getMetrics(state);
  assert.equal(metrics.total, 2);
  assert.equal(metrics.callbacks, 1);
  assert.equal(metrics.transferRate, 50);
  assert.deepEqual(Object.keys(state.calls[0]).sort(), ["createdAt", "option", "outcome"]);
  assert.equal(updateCallbackStatus(state, callback.id, "completed"), true);
  assert.equal(getMetrics(state).callbacks, 0);
});

test("normalization enforces recording-off and removes expired records", () => {
  const oldDate = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const state = normalizeState({
    config: { ...createInitialState().config, openingTime: "bad-time" },
    recordingEnabled: true,
    calls: [{ option: "1", outcome: "information", createdAt: oldDate }],
    callbacks: [{
      id: "expired", phone: "70123456", reason: "autre", status: "pending", createdAt: oldDate,
    }],
  });
  assert.equal(state.recordingEnabled, false);
  assert.equal(state.config.openingTime, "08:00");
  assert.equal(state.calls.length, 0);
  assert.equal(state.callbacks.length, 0);
});

test("invalid aggregate call events are rejected", () => {
  const state = createInitialState();
  assert.throws(() => recordCall(state, { option: "9", outcome: "information" }), TypeError);
  assert.throws(() => recordCall(state, { option: "1", outcome: "audio_enregistre" }), TypeError);
});

test("softphone profiles are local configuration and export no SIP secrets", () => {
  const state = createInitialState();
  state.config.pbxHost = "pbx.example.ml";
  state.config.sipPort = 5061;
  state.config.sipTransport = "tls";
  const endpoint = addEndpoint(state, {
    extension: "2001",
    label: "Accueil principal",
    type: "softphone",
  });
  assert.equal(endpoint.type, "softphone");
  assert.throws(() => addEndpoint(state, {
    extension: "2001", label: "Doublon", type: "softphone",
  }), /existe déjà/);
  assert.throws(() => addEndpoint(state, {
    extension: "20", label: "Trop court", type: "softphone",
  }), /3 à 6 chiffres/);
  const profile = buildEndpointExport(state, endpoint.id, "2026-11-12T00:00:00.000Z");
  assert.equal(profile.sipProfile.username, "2001");
  assert.equal(profile.sipProfile.server, "pbx.example.ml");
  assert.equal(profile.sipProfile.port, 5061);
  assert.equal(profile.sipProfile.transport, "tls");
  assert.equal(profile.sipProfile.password, null);
  assert.equal(profile.sipProfile.credentialsIncluded, false);
  assert.equal(profile.provisioningPerformed, false);
  assert.equal("password" in profile.endpoint, false);
  assert.equal(removeEndpoint(state, endpoint.id), true);
  assert.equal(removeEndpoint(state, endpoint.id), false);
});

test("analog endpoints require and retain FXS gateway and port descriptions", () => {
  const state = createInitialState();
  assert.throws(() => addEndpoint(state, {
    extension: "2100", label: "Poste accueil", type: "analog",
  }), /passerelle FXS/);
  const endpoint = addEndpoint(state, {
    extension: "2100",
    label: "Poste accueil",
    type: "analog",
    gateway: "Passerelle accueil",
    port: "FXS 1",
  });
  assert.equal(endpoint.gateway, "Passerelle accueil");
  assert.equal(endpoint.port, "FXS 1");
  const profile = buildEndpointExport(state, endpoint.id);
  assert.equal(profile.sipProfile, null);
  assert.match(profile.note, /n’est pas piloté par Internet/);
  assert.throws(() => updateEndpoint(state, endpoint.id, {
    extension: "2100", label: "Poste accueil", gateway: "", port: "",
  }), /passerelle FXS/);
  assert.equal(updateEndpoint(state, endpoint.id, {
    extension: "2101", label: "Accueil secondaire", gateway: "Passerelle accueil", port: "FXS 2",
  }), true);
  assert.equal(endpoint.port, "FXS 2");
});

test("audio prompt assets are validated, associated, removable, and excluded from parameter exports", () => {
  const state = createInitialState();
  const asset = {
    id: "audio-1",
    fileName: "accueil-fr.wav",
    mimeType: "audio/wav",
    size: 128,
    uploadedAt: "2026-11-12T00:00:00.000Z",
  };
  addAudioAsset(state, asset);
  assert.throws(() => addAudioAsset(state, { ...asset, id: "audio-invalid", size: 10 * 1024 * 1024 + 1 }), /Fichier audio invalide/);
  assignAudioPrompt(state, "fr", "greeting", asset.id);
  assignAudioPrompt(state, "fr", "3", asset.id);
  assert.throws(() => assignAudioPrompt(state, "fr", "medical", asset.id), /Emplacement/);
  assert.throws(() => assignAudioPrompt(state, "fr", "1", "missing"), /n’existe pas/);
  assert.throws(() => assignAudioPrompt(state, "bm", "1", asset.id), /Langue non activée/);
  const exported = buildConfigurationExport(state, "2026-11-12T00:00:00.000Z");
  assert.equal(exported.format, "svi-mali-configuration-v2");
  assert.equal(exported.audioPrompts.find((item) => item.slot === "greeting").asset.fileName, "accueil-fr.wav");
  assert.equal(exported.audioPrompts.find((item) => item.slot === "3").asset.mimeType, "audio/wav");
  assert.equal(exported.limits.audioFilesIncluded, false);
  assert.equal(exported.limits.provisioningPerformed, false);
  assert.equal(JSON.stringify(exported).includes("blob"), false);
  assert.equal(removeAudioAsset(state, asset.id), true);
  assert.equal(state.config.audioPrompts.fr.greeting, undefined);
  assert.equal(state.config.audioPrompts.fr["3"], undefined);
  assert.equal(removeAudioAsset(state, asset.id), false);
});

test("audio upload accepts supported formats and enforces a 10 MB limit", () => {
  assert.equal(validateAudioFile({ name: "message.mp3", type: "", size: 1024 }), "audio/mpeg");
  assert.equal(validateAudioFile({ name: "message.wav", type: "audio/wav", size: 1 }), "audio/wav");
  assert.throws(() => validateAudioFile({
    name: "message.exe", type: "application/octet-stream", size: 1024,
  }), /Format non pris en charge/);
  assert.throws(() => validateAudioFile({
    name: "message.mp3", type: "audio/mpeg", size: 10 * 1024 * 1024 + 1,
  }), /10 Mo/);
});

test("normalization drops invalid endpoints and prompt links to missing local media", () => {
  const state = normalizeState({
    ...createInitialState(),
    endpoints: [
      { id: "valid", extension: "2001", label: "Softphone", type: "softphone" },
      { id: "invalid-analog", extension: "2002", label: "Poste", type: "analog" },
    ],
    config: {
      ...createInitialState().config,
      pbxHost: "https://not-a-pbx.example",
      sipPort: 70000,
      audioPrompts: { greeting: "missing" },
    },
    audioAssets: [],
  });
  assert.equal(state.endpoints.length, 1);
  assert.equal(state.config.pbxHost, "");
  assert.equal(state.config.sipPort, 5060);
  assert.deepEqual(state.config.audioPrompts.fr, {});
});

const bytes = (...values) => Uint8Array.from(values.flatMap((value) =>
  typeof value === "string" ? [...value].map((char) => char.charCodeAt(0)) : [value]));

test("audio content is identified from its real signature, not its name or declared type", () => {
  assert.equal(detectAudioSignature(bytes("RIFF", 0, 0, 0, 0, "WAVE")), "audio/wav");
  assert.equal(detectAudioSignature(bytes("ID3", 4, 0)), "audio/mpeg");
  assert.equal(detectAudioSignature(bytes(0xff, 0xfb, 0x90, 0x00)), "audio/mpeg");
  assert.equal(detectAudioSignature(bytes(0xff, 0xf1, 0x50, 0x80)), "audio/aac");
  assert.equal(detectAudioSignature(bytes("OggS", 0)), "audio/ogg");
  assert.equal(detectAudioSignature(bytes(0, 0, 0, 0x20, "ftypM4A ")), "audio/mp4");
  assert.equal(detectAudioSignature(bytes(0x1a, 0x45, 0xdf, 0xa3)), "audio/webm");
  assert.equal(detectAudioSignature(bytes("<scr", "ipt>")), null);
  assert.equal(detectAudioSignature(bytes("MZ", 0x90, 0)), null);
});

test("an HTML file renamed as .wav is rejected when its header is checked", () => {
  const disguised = { name: "annonce.wav", type: "text/html", size: 40 };
  assert.equal(validateAudioFile(disguised), "audio/wav", "extension-only check stays lenient for metadata");
  assert.throws(() => validateAudioFile(disguised, bytes("<!do", "ctype html>")), /n’est pas un audio/);
  assert.equal(
    validateAudioFile({ name: "accueil.mp3", type: "text/html", size: 40 }, bytes("ID3", 4, 0)),
    "audio/mpeg",
    "the detected type replaces the declared one",
  );
  assert.throws(() => validateAudioFile({ name: "a.wav", type: "audio/wav", size: 0 }, bytes("RIFF")), /10 Mo/);
});

test("flow configuration refuses blank values instead of saving them empty", () => {
  const state = createInitialState();
  const services = state.config.services.map((service) => ({ ...service }));
  assert.throws(() => updateFlowConfig(state, { organization: "   ", greeting: "Bonjour", services }), /organisation/);
  assert.throws(() => updateFlowConfig(state, { organization: "Mairie", greeting: "  ", services }), /accueil/);
  assert.throws(() => updateFlowConfig(state, {
    organization: "Mairie", greeting: "Bonjour", services: services.map((s) => (s.key === "2" ? { ...s, label: " " } : s)),
  }), /option 2/);
  assert.throws(() => updateFlowConfig(state, {
    organization: "Mairie", greeting: "Bonjour", services: services.map((s) => ({ ...s, action: "paiement" })),
  }), /Action invalide/);
  assert.equal(state.config.organization, "Administration centrale", "nothing is applied after a refusal");
  updateFlowConfig(state, {
    organization: "  Mairie de Bamako ",
    greeting: "Bonjour",
    services: services.map((s) => (s.key === "1" ? { ...s, label: "Paiements", action: "transfert" } : s)),
  });
  assert.equal(state.config.organization, "Mairie de Bamako");
  assert.equal(state.config.services[0].action, "transfert");
  assert.equal(outcomeForAction(state.config.services[0].action), "transfert_simule");
});

test("menu actions default by key and survive normalization", () => {
  const legacy = normalizeState({ config: { services: [{ key: "1", label: "Infos", destination: "Accueil" }] } });
  assert.deepEqual(legacy.config.services.map((s) => s.action), ["information", "transfert", "rappel"]);
  const custom = normalizeState({ config: { services: [{ key: "2", label: "Rappel", destination: "Agent", action: "rappel" }] } });
  assert.equal(custom.config.services[1].action, "rappel");
  const invalid = normalizeState({ config: { services: [{ key: "3", label: "X", destination: "Y", action: "exec" }] } });
  assert.equal(invalid.config.services[2].action, "rappel");
});

test("opening hours drive the out-of-hours path", () => {
  const config = { openingTime: "08:00", closingTime: "16:30" };
  assert.equal(isOpenAt(config, new Date(2026, 11, 11, 8, 0)), true, "Friday at opening");
  assert.equal(isOpenAt(config, new Date(2026, 11, 11, 16, 29)), true);
  assert.equal(isOpenAt(config, new Date(2026, 11, 11, 16, 30)), false, "closing time is excluded");
  assert.equal(isOpenAt(config, new Date(2026, 11, 11, 7, 59)), false);
  assert.equal(isOpenAt(config, new Date(2026, 11, 12, 10, 0)), false, "Saturday");
  assert.equal(isOpenAt(config, new Date(2026, 11, 13, 10, 0)), false, "Sunday");
  const state = createInitialState();
  assert.throws(() => updateOpeningHours(state, "17:00", "08:00"), /précéder/);
  assert.throws(() => updateOpeningHours(state, "8h", "17:00"), /HH:MM/);
  const restored = normalizeState({ config: { openingTime: "18:00", closingTime: "09:00" } });
  assert.equal(restored.config.openingTime, "08:00", "inverted hours fall back to defaults");
  recordCall(state, { option: "aucune", outcome: "hors_horaires" });
  assert.equal(getMetrics(state).outcomes.closed, 1);
});

test("daily metrics use the browser's local day, whatever the time zone", () => {
  const state = createInitialState();
  const now = new Date(2026, 11, 11, 23, 30);
  state.calls.push({ option: "1", outcome: "information", createdAt: new Date(2026, 11, 11, 23, 0).toISOString() });
  state.calls.push({ option: "1", outcome: "information", createdAt: new Date(2026, 11, 10, 0, 30).toISOString() });
  const metrics = getMetrics(state, now);
  assert.equal(metrics.today, 1);
  assert.equal(metrics.daily.at(-1).date, "2026-12-11");
  assert.equal(metrics.daily.at(-1).count, 1);
  assert.equal(metrics.daily.at(-2).count, 1);
  assert.equal(new Set(metrics.daily.map((day) => day.date)).size, 7);
  assert.equal(localDateKey(new Date(2026, 0, 5, 0, 1)), "2026-01-05");
});

test("editing an endpoint with a blank label is refused instead of silently ignored", () => {
  const state = createInitialState();
  const endpoint = addEndpoint(state, { extension: "2001", label: "Accueil", type: "softphone" });
  assert.throws(() => updateEndpoint(state, endpoint.id, { extension: "2001", label: "   " }), /Saisissez un nom/);
  assert.equal(endpoint.label, "Accueil");
  assert.equal(updateEndpoint(state, endpoint.id, { extension: "2002" }), true, "label may be omitted");
  assert.equal(endpoint.label, "Accueil");
});

test("normalization removes duplicates and re-applies length limits", () => {
  const asset = { id: "a1", fileName: "x".repeat(300), mimeType: "audio/wav", size: 10, uploadedAt: "2026-11-12T00:00:00.000Z" };
  const state = normalizeState({
    endpoints: [
      { id: "a", extension: "2001", label: "A".repeat(200), type: "softphone" },
      { id: "b", extension: "2001", label: "Doublon d’extension", type: "softphone" },
      { id: "a", extension: "2003", label: "Doublon d’identifiant", type: "softphone" },
    ],
    audioAssets: [asset, { ...asset, fileName: "copie.wav" }],
    calls: [{ option: "1", outcome: "information", createdAt: new Date().toISOString(), phone: "70123456" }],
  });
  assert.equal(state.endpoints.length, 1);
  assert.equal(state.endpoints[0].label.length, 60);
  assert.equal(state.audioAssets.length, 1);
  assert.equal(state.audioAssets[0].fileName.length, 120);
  assert.deepEqual(Object.keys(state.calls[0]).sort(), ["createdAt", "option", "outcome"], "no extra field kept in reports");
  const fresh = createInitialState();
  addAudioAsset(fresh, { ...asset, fileName: "a.wav" });
  assert.throws(() => addAudioAsset(fresh, { ...asset, fileName: "b.wav" }), /déjà/);
});

test("Malian phone numbers are normalized and implausible ones refused", () => {
  assert.equal(normalizePhone("70 12 34 56"), "70123456");
  assert.equal(normalizePhone("+223 70 12 34 56"), "+22370123456");
  assert.equal(normalizePhone("00223 70 12 34 56"), "+22370123456");
  assert.equal(normalizePhone("20 22 33 44"), "20223344");
  assert.equal(normalizePhone("00000000"), null);
  assert.equal(normalizePhone("12345678"), null);
  assert.equal(normalizePhone("+224 70 12 34 56"), null);
  const state = createInitialState();
  assert.equal(addCallback(state, { phone: "00223 66 12 34 56", reason: "autre" }).phone, "+22366123456");
});

test("expired data is purged while the page stays open", () => {
  const state = createInitialState();
  const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
  const closedLongAgo = new Date(Date.now() - 8 * 86_400_000).toISOString();
  state.calls.push({ option: "1", outcome: "information", createdAt: old });
  state.callbacks.push({ id: "x", phone: "70123456", reason: "autre", status: "pending", createdAt: old });
  state.callbacks.push({
    id: "y", phone: "70123456", reason: "autre", status: "completed", createdAt: closedLongAgo, completedAt: closedLongAgo,
  });
  state.callbacks.push({ id: "z", phone: "70123456", reason: "autre", status: "pending", createdAt: new Date().toISOString() });
  assert.equal(purgeExpired(state), true);
  assert.equal(state.calls.length, 0);
  assert.deepEqual(state.callbacks.map((item) => item.id), ["z"]);
  assert.equal(purgeExpired(state), false);
});
