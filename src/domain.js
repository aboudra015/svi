import {
  DEFAULT_MALI_HOLIDAYS,
  MAX_HOLIDAYS,
  holidayOn,
  isValidHolidayEntry,
} from "./holidays.js";

export const STORAGE_KEY = "svi-mali-demo-v1";
export const CALL_RETENTION_DAYS = 30;
export const CALLBACK_RETENTION_DAYS = 30;
export const CLOSED_CALLBACK_RETENTION_DAYS = 7;
export const SUPPORTED_AUDIO_TYPES = Object.freeze([
  "audio/aac",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
]);
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_FILES = 100;
export const MAX_IMPORT_BYTES = 1024 * 1024;
export const MENU_KEYS = Object.freeze(["1", "2", "3"]);
export const SERVICE_ACTIONS = Object.freeze(["information", "transfert", "rappel", "sousmenu"]);
export const CHILD_ACTIONS = Object.freeze(["information", "transfert", "rappel"]);
export const CALL_OUTCOMES = Object.freeze([
  "information",
  "transfert_simule",
  "rappel_demande",
  "abandon",
  "hors_horaires",
]);
export const MENU_TIMEOUT_RANGE = Object.freeze({ min: 5, max: 30, default: 8 });

/** Langues proposables à l'appelant. Le français est toujours la première langue. */
export const LANGUAGES = Object.freeze([
  { code: "fr", label: "Français" },
  { code: "bm", label: "Bambara (bamanankan)" },
  { code: "ff", label: "Peul (fulfulde)" },
  { code: "snk", label: "Soninké" },
  { code: "ses", label: "Songhaï" },
  { code: "taq", label: "Tamasheq" },
]);
const LANGUAGE_CODES = LANGUAGES.map((language) => language.code);

const ACTION_OUTCOMES = Object.freeze({
  information: "information",
  transfert: "transfert_simule",
  rappel: "rappel_demande",
});
const DEFAULT_ACTIONS = Object.freeze({ "1": "information", "2": "transfert", "3": "rappel" });
const PROMPT_SLOT_PATTERN = /^(greeting|closed|[1-3](\.[1-3])?)$/;
const OPTION_PATTERN = /^[1-3](\.[1-3])?$/;

export const DEFAULT_CONFIG = Object.freeze({
  organization: "Administration centrale",
  greeting: "Bonjour et bienvenue. Pour parler à un agent à tout moment, tapez 0.",
  openingTime: "08:00",
  closingTime: "16:30",
  menuTimeoutSeconds: MENU_TIMEOUT_RANGE.default,
  pbxHost: "",
  sipPort: 5060,
  sipTransport: "udp",
  languages: ["fr"],
  holidays: [],
  audioPrompts: { fr: {} },
  languageMenuPrompt: null,
  survey: {
    enabled: true,
    question: "Pour évaluer ce service, tapez une note de 1, pas satisfait, à 5, très satisfait.",
  },
  services: [
    { key: "1", label: "Horaires et informations", destination: "Accueil général", action: "information", message: "", children: [] },
    { key: "2", label: "Services administratifs", destination: "Accueil général", action: "transfert", message: "", children: [] },
    { key: "3", label: "Demander un rappel", destination: "Rappel par un agent", action: "rappel", message: "", children: [] },
  ],
});

const CALLBACK_REASONS = new Set(["information", "rendez-vous", "autre"]);

export function createInitialState() {
  const config = structuredClone(DEFAULT_CONFIG);
  config.holidays = defaultHolidays();
  return {
    config,
    endpoints: [],
    audioAssets: [],
    calls: [],
    callbacks: [],
    recordingEnabled: false,
  };
}

export function defaultHolidays() {
  return DEFAULT_MALI_HOLIDAYS.map((entry) => ({ id: createId(), ...entry }));
}

export function normalizeState(value) {
  if (!value || typeof value !== "object") return createInitialState();
  const config = value.config && typeof value.config === "object" ? value.config : {};
  const hoursValid = validTime(config.openingTime) &&
    validTime(config.closingTime) &&
    config.openingTime < config.closingTime;
  const seenEndpointIds = new Set();
  const seenExtensions = new Set();
  const seenAssetIds = new Set();
  const audioAssets = Array.isArray(value.audioAssets)
    ? value.audioAssets.filter(isValidAudioAsset).filter((asset) => {
      if (seenAssetIds.has(asset.id)) return false;
      seenAssetIds.add(asset.id);
      return true;
    }).slice(0, MAX_AUDIO_FILES).map((asset) => ({
      id: asset.id,
      fileName: cleanText(asset.fileName, "message-audio", 120),
      mimeType: asset.mimeType,
      size: asset.size,
      uploadedAt: asset.uploadedAt,
    }))
    : [];
  const languages = normalizeLanguages(config.languages);
  return {
    config: {
      organization: cleanText(config.organization, DEFAULT_CONFIG.organization, 80),
      greeting: cleanText(config.greeting, DEFAULT_CONFIG.greeting, 240),
      openingTime: hoursValid ? config.openingTime : DEFAULT_CONFIG.openingTime,
      closingTime: hoursValid ? config.closingTime : DEFAULT_CONFIG.closingTime,
      menuTimeoutSeconds: validTimeout(config.menuTimeoutSeconds)
        ? Number(config.menuTimeoutSeconds)
        : MENU_TIMEOUT_RANGE.default,
      pbxHost: validatePbxHost(config.pbxHost) ? config.pbxHost : "",
      sipPort: validSipPort(config.sipPort) ? Number(config.sipPort) : DEFAULT_CONFIG.sipPort,
      sipTransport: ["udp", "tcp", "tls"].includes(config.sipTransport)
        ? config.sipTransport
        : DEFAULT_CONFIG.sipTransport,
      languages,
      holidays: normalizeHolidays(config.holidays),
      audioPrompts: normalizeAudioPrompts(config.audioPrompts, audioAssets, languages),
      languageMenuPrompt: typeof config.languageMenuPrompt === "string" &&
        audioAssets.some((asset) => asset.id === config.languageMenuPrompt)
        ? config.languageMenuPrompt
        : null,
      survey: normalizeSurvey(config.survey),
      services: normalizeServices(config.services),
    },
    endpoints: Array.isArray(value.endpoints)
      ? value.endpoints.filter(isValidEndpoint).filter((endpoint) => {
        if (seenEndpointIds.has(endpoint.id) || seenExtensions.has(endpoint.extension)) return false;
        seenEndpointIds.add(endpoint.id);
        seenExtensions.add(endpoint.extension);
        return true;
      }).map((endpoint) => ({
        id: endpoint.id,
        extension: endpoint.extension,
        label: endpoint.label.trim().slice(0, 60),
        type: endpoint.type,
        gateway: endpoint.type === "analog" ? endpoint.gateway.trim().slice(0, 60) : "",
        port: endpoint.type === "analog" ? endpoint.port.trim().slice(0, 30) : "",
      }))
      : [],
    audioAssets,
    calls: Array.isArray(value.calls)
      ? value.calls.filter(isValidCall).filter((call) => isWithinDays(call.createdAt, CALL_RETENTION_DAYS))
        .map(({ option, outcome, createdAt, satisfaction }) => ({ option, outcome, createdAt, ...(isValidRating(satisfaction) ? { satisfaction } : {}) }))
      : [],
    callbacks: Array.isArray(value.callbacks)
      ? value.callbacks.filter(isValidCallback).filter(isCallbackRetained)
      : [],
    recordingEnabled: false,
  };
}

/* ------------------------------------------------------------------ */
/* Menu vocal                                                          */
/* ------------------------------------------------------------------ */

function normalizeServices(services) {
  const valid = Array.isArray(services)
    ? services.filter((service) => service && MENU_KEYS.includes(service.key))
    : [];
  return DEFAULT_CONFIG.services.map((defaultService) => {
    const service = valid.find((item) => item.key === defaultService.key);
    const children = normalizeChildren(service?.children);
    let action = SERVICE_ACTIONS.includes(service?.action) ? service.action : DEFAULT_ACTIONS[defaultService.key];
    if (action === "sousmenu" && !children.length) action = DEFAULT_ACTIONS[defaultService.key];
    return {
      key: defaultService.key,
      label: cleanText(service?.label, defaultService.label, 48),
      destination: cleanText(service?.destination, defaultService.destination, 48),
      action,
      message: cleanText(service?.message, "", 240),
      children: action === "sousmenu" ? children : [],
    };
  });
}

function normalizeChildren(children) {
  if (!Array.isArray(children)) return [];
  const seen = new Set();
  return children
    .filter((child) => child && MENU_KEYS.includes(child.key) && !seen.has(child.key) && seen.add(child.key))
    .map((child) => ({
      key: child.key,
      label: cleanText(child.label, "", 48),
      destination: cleanText(child.destination, "", 48),
      action: CHILD_ACTIONS.includes(child.action) ? child.action : "information",
      message: cleanText(child.message, "", 240),
    }))
    .filter((child) => child.label && child.destination)
    .sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Valide et applique la configuration du parcours vocal saisie dans le formulaire.
 * Refuse les champs vides ou composés uniquement d'espaces au lieu de les enregistrer vides.
 */
export function updateFlowConfig(state, { organization, greeting, services = [] }) {
  const cleanOrganization = cleanText(organization, "", 80);
  const cleanGreeting = cleanText(greeting, "", 240);
  if (!cleanOrganization) throw new TypeError("Saisissez le nom de l’organisation.");
  if (!cleanGreeting) throw new TypeError("Saisissez le message d’accueil.");
  const nextServices = DEFAULT_CONFIG.services.map((defaultService) => {
    const input = services.find((item) => item?.key === defaultService.key) ?? {};
    const label = cleanText(input.label, "", 48);
    const destination = cleanText(input.destination, "", 48);
    if (!label || !destination) {
      throw new TypeError(`Complétez le libellé et la destination de l’option ${defaultService.key}.`);
    }
    const action = input.action ?? DEFAULT_ACTIONS[defaultService.key];
    if (!SERVICE_ACTIONS.includes(action)) {
      throw new TypeError(`Action invalide pour l’option ${defaultService.key}.`);
    }
    const children = action === "sousmenu" ? validateChildren(defaultService.key, input.children) : [];
    return {
      key: defaultService.key,
      label,
      destination,
      action,
      message: cleanText(input.message, "", 240),
      children,
    };
  });
  state.config.organization = cleanOrganization;
  state.config.greeting = cleanGreeting;
  state.config.services = nextServices;
}

function validateChildren(parentKey, children = []) {
  const filled = (Array.isArray(children) ? children : [])
    .filter((child) => child && MENU_KEYS.includes(child.key))
    .map((child) => ({
      key: child.key,
      label: cleanText(child.label, "", 48),
      destination: cleanText(child.destination, "", 48),
      action: child.action,
      message: cleanText(child.message, "", 240),
    }))
    .filter((child) => child.label || child.destination);
  if (!filled.length) {
    throw new TypeError(`Le sous-menu de l’option ${parentKey} doit contenir au moins un choix.`);
  }
  for (const child of filled) {
    if (!child.label || !child.destination) {
      throw new TypeError(`Complétez le libellé et la destination du choix ${parentKey}.${child.key}.`);
    }
    if (!CHILD_ACTIONS.includes(child.action)) {
      throw new TypeError(`Action invalide pour le choix ${parentKey}.${child.key}.`);
    }
  }
  return filled.sort((a, b) => a.key.localeCompare(b.key));
}

/** Options du niveau demandé : racine (parentKey null) ou sous-menu d'une option. */
export function menuOptions(config, parentKey = null) {
  if (parentKey === null) return config.services;
  const parent = config.services.find((service) => service.key === parentKey);
  return parent?.action === "sousmenu" ? parent.children : [];
}

/** Retrouve une option par son chemin : "2" ou "2.1". */
export function findOption(config, path) {
  const [parentKey, childKey] = String(path).split(".");
  const parent = config.services.find((service) => service.key === parentKey);
  if (!childKey) return parent ?? null;
  return parent?.children?.find((child) => child.key === childKey) ?? null;
}

/** Emplacements d'annonces audio utiles pour la configuration actuelle. */
export function promptSlots(config) {
  const slots = [
    { slot: "greeting", label: "Accueil principal", hint: "Message d’accueil et instructions du menu" },
  ];
  for (const service of config.services) {
    slots.push({
      slot: service.key,
      label: `Option ${service.key} · ${service.label}`,
      hint: service.action === "sousmenu" ? "Annonce du sous-menu et de ses choix" : actionHint(service.action),
    });
    if (service.action === "sousmenu") {
      for (const child of service.children) {
        slots.push({
          slot: `${service.key}.${child.key}`,
          label: `Choix ${service.key}.${child.key} · ${child.label}`,
          hint: actionHint(child.action),
        });
      }
    }
  }
  slots.push({ slot: "closed", label: "Fermeture / hors horaires", hint: "Annonce à valider par le responsable métier" });
  return slots;
}

function actionHint(action) {
  return {
    information: "Message d’information diffusé à l’appelant",
    transfert: "Annonce avant le transfert",
    rappel: "Consigne générale de rappel, sans détail sensible",
  }[action] ?? "";
}

export function outcomeForAction(action) {
  const outcome = ACTION_OUTCOMES[action];
  if (!outcome) throw new TypeError("Action de menu invalide.");
  return outcome;
}

/* ------------------------------------------------------------------ */
/* Horaires, jours fériés, délai, langues                              */
/* ------------------------------------------------------------------ */

export function updateOpeningHours(state, openingTime, closingTime) {
  if (!validTime(openingTime) || !validTime(closingTime)) {
    throw new TypeError("Saisissez des horaires au format HH:MM.");
  }
  if (openingTime >= closingTime) {
    throw new TypeError("L’heure d’ouverture doit précéder la fermeture.");
  }
  state.config.openingTime = openingTime;
  state.config.closingTime = closingTime;
}

/* ------------------------------------------------------------------ */
/* Enquête de satisfaction                                             */
/* ------------------------------------------------------------------ */

/** Issues d'appel après lesquelles la note est proposée. */
export const SURVEY_OUTCOMES = Object.freeze(["information", "transfert_simule", "rappel_demande"]);

export function isValidRating(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}

function normalizeSurvey(survey) {
  return {
    enabled: survey?.enabled !== false,
    question: cleanText(survey?.question, DEFAULT_CONFIG.survey.question, 200),
  };
}

export function updateSurvey(state, { enabled, question }) {
  const text = typeof question === "string" ? question.replace(/\s+/g, " ").trim() : "";
  if (text.length < 10) throw new TypeError("Rédigez la question de l’enquête (10 caractères au moins).");
  if (text.length > 200) throw new TypeError("La question de l’enquête ne doit pas dépasser 200 caractères.");
  state.config.survey = { enabled: Boolean(enabled), question: text };
}

/**
 * Indicateurs de satisfaction sur la période : note moyenne, taux de réponse (sur les appels
 * qui ont reçu une réponse du parcours), répartition des notes et moyenne par option.
 */
export function getSatisfaction(state, now = new Date(), days = 7) {
  const eligible = callsInPeriod(state, now, days).filter((call) => SURVEY_OUTCOMES.includes(call.outcome));
  const rated = eligible.filter((call) => isValidRating(call.satisfaction));
  const distribution = [1, 2, 3, 4, 5].map((note) => rated.filter((call) => call.satisfaction === note).length);
  const average = (calls) => (calls.length ? Math.round((calls.reduce((sum, call) => sum + call.satisfaction, 0) / calls.length) * 10) / 10 : null);
  const options = new Map();
  for (const call of rated) {
    if (!options.has(call.option)) options.set(call.option, []);
    options.get(call.option).push(call);
  }
  return {
    eligible: eligible.length,
    responses: rated.length,
    rate: eligible.length ? Math.round((rated.length / eligible.length) * 100) : 0,
    average: average(rated),
    satisfied: rated.length ? Math.round((rated.filter((call) => call.satisfaction >= 4).length / rated.length) * 100) : 0,
    distribution,
    byOption: [...options.entries()]
      .map(([option, calls]) => ({ option, responses: calls.length, average: average(calls) }))
      .sort((a, b) => a.average - b.average || b.responses - a.responses),
  };
}

/* ------------------------------------------------------------------ */
/* Suivi des rappels                                                   */
/* ------------------------------------------------------------------ */

/** Issues d'une tentative de rappel ; `closes` termine la demande. */
export const CALLBACK_ATTEMPT_OUTCOMES = Object.freeze([
  { id: "joint", label: "Joint, demande traitée", closes: true },
  { id: "joint_suite", label: "Joint, suite à donner", closes: false },
  { id: "injoignable", label: "Ne répond pas", closes: false },
  { id: "messagerie", label: "Messagerie, message laissé", closes: false },
  { id: "occupe", label: "Ligne occupée", closes: false },
  { id: "faux_numero", label: "Numéro erroné", closes: true },
]);

export function attemptOutcome(id) {
  return CALLBACK_ATTEMPT_OUTCOMES.find((outcome) => outcome.id === id) ?? null;
}

export function validateAttemptNote(note) {
  if (note === undefined || note === null) return "";
  if (typeof note !== "string") throw new TypeError("Note invalide.");
  const text = note.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim();
  if (text.length > 500) throw new TypeError("La note ne doit pas dépasser 500 caractères.");
  return text;
}

export function updateMenuTimeout(state, seconds) {
  const value = Number(seconds);
  if (!validTimeout(value)) {
    throw new TypeError(`Le délai doit être compris entre ${MENU_TIMEOUT_RANGE.min} et ${MENU_TIMEOUT_RANGE.max} secondes.`);
  }
  state.config.menuTimeoutSeconds = value;
}

/**
 * État d'ouverture à une date donnée (heure locale) : ouvert du lundi au vendredi entre
 * l'ouverture (incluse) et la fermeture (exclue), sauf jour férié.
 */
export function openingStatus(config, date = new Date()) {
  const holiday = holidayOn(config.holidays, date);
  if (holiday) return { open: false, reason: "ferie", holiday };
  const day = date.getDay();
  if (day === 0 || day === 6) return { open: false, reason: "weekend", holiday: null };
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const open = time >= config.openingTime && time < config.closingTime;
  return { open, reason: open ? null : "horaires", holiday: null };
}

export function isOpenAt(config, date = new Date()) {
  return openingStatus(config, date).open;
}

export function addHoliday(state, { kind, date, label }) {
  const entry = { id: createId(), kind, date: kind === "easter-monday" ? "" : String(date ?? ""), label: cleanText(label, "", 60) };
  if (!entry.label) throw new TypeError("Saisissez le nom du jour férié.");
  if (!isValidHolidayEntry(entry)) throw new TypeError("Date de jour férié invalide.");
  if (state.config.holidays.length >= MAX_HOLIDAYS) throw new TypeError("La liste est limitée à 60 jours fériés.");
  const duplicate = state.config.holidays.some((item) => item.kind === entry.kind && item.date === entry.date);
  if (duplicate) throw new TypeError("Ce jour férié figure déjà dans la liste.");
  state.config.holidays.push(entry);
  sortHolidays(state.config.holidays);
  return entry;
}

export function removeHoliday(state, id) {
  const before = state.config.holidays.length;
  state.config.holidays = state.config.holidays.filter((entry) => entry.id !== id);
  return state.config.holidays.length !== before;
}

function normalizeHolidays(value) {
  if (!Array.isArray(value)) return defaultHolidays();
  const seen = new Set();
  const holidays = value
    .filter(isValidHolidayEntry)
    .map((entry) => ({
      id: typeof entry.id === "string" && entry.id ? entry.id : createId(),
      kind: entry.kind,
      date: entry.kind === "easter-monday" ? "" : entry.date,
      label: entry.label.trim().slice(0, 60),
    }))
    .filter((entry) => {
      const key = `${entry.kind}:${entry.date}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_HOLIDAYS);
  return sortHolidays(holidays);
}

function sortHolidays(holidays) {
  const rank = { fixed: 0, "easter-monday": 0, date: 1 };
  const sortKey = (entry) => entry.kind === "easter-monday" ? "03-31" : entry.date;
  return holidays.sort((a, b) => rank[a.kind] - rank[b.kind] || sortKey(a).localeCompare(sortKey(b)));
}

export function updateLanguages(state, codes) {
  const requested = Array.isArray(codes) ? codes : [];
  if (requested.some((code) => !LANGUAGE_CODES.includes(code))) throw new TypeError("Langue inconnue.");
  state.config.languages = normalizeLanguages(requested);
  for (const code of state.config.languages) state.config.audioPrompts[code] ??= {};
}

export function languageLabel(code) {
  return LANGUAGES.find((language) => language.code === code)?.label ?? code;
}

function normalizeLanguages(value) {
  const codes = Array.isArray(value) ? value.filter((code) => LANGUAGE_CODES.includes(code)) : [];
  return ["fr", ...LANGUAGE_CODES.filter((code) => code !== "fr" && codes.includes(code))];
}

/* ------------------------------------------------------------------ */
/* Extensions                                                          */
/* ------------------------------------------------------------------ */

export function addEndpoint(state, { extension, label, type, gateway = "", port = "" }) {
  const cleanExtension = String(extension ?? "").trim();
  const cleanLabel = cleanText(label, "", 60);
  if (!/^\d{3,6}$/.test(cleanExtension)) {
    throw new TypeError("Le numéro d’extension doit contenir 3 à 6 chiffres.");
  }
  if (state.endpoints.some((endpoint) => endpoint.extension === cleanExtension)) {
    throw new TypeError("Ce numéro d’extension existe déjà.");
  }
  if (!cleanLabel) throw new TypeError("Saisissez un nom pour ce poste.");
  if (!["softphone", "analog"].includes(type)) throw new TypeError("Type de poste invalide.");
  const cleanGateway = type === "analog" ? cleanText(gateway, "", 60) : "";
  const cleanPort = type === "analog" ? cleanText(port, "", 30) : "";
  if (type === "analog" && (!cleanGateway || !cleanPort)) {
    throw new TypeError("Indiquez la passerelle FXS et le port auxquels le téléphone analogique est raccordé.");
  }
  const endpoint = {
    id: createId(),
    extension: cleanExtension,
    label: cleanLabel,
    type,
    gateway: cleanGateway,
    port: cleanPort,
  };
  state.endpoints.push(endpoint);
  return endpoint;
}

export function updateEndpoint(state, id, updates) {
  const endpoint = state.endpoints.find((item) => item.id === id);
  if (!endpoint) return false;
  const updated = {
    ...endpoint,
    extension: String(updates.extension ?? endpoint.extension).trim(),
    label: updates.label === undefined
      ? endpoint.label
      : cleanText(updates.label, "", 60),
  };
  if (!/^\d{3,6}$/.test(updated.extension)) {
    throw new TypeError("Le numéro d’extension doit contenir 3 à 6 chiffres.");
  }
  if (state.endpoints.some((item) => item.id !== id && item.extension === updated.extension)) {
    throw new TypeError("Ce numéro d’extension existe déjà.");
  }
  if (!updated.label) throw new TypeError("Saisissez un nom pour ce poste.");
  if (endpoint.type === "analog") {
    updated.gateway = typeof updates.gateway === "string"
      ? updates.gateway.trim().slice(0, 60)
      : endpoint.gateway;
    updated.port = typeof updates.port === "string"
      ? updates.port.trim().slice(0, 30)
      : endpoint.port;
    if (!updated.gateway || !updated.port) {
      throw new TypeError("Indiquez la passerelle FXS et le port auxquels le téléphone analogique est raccordé.");
    }
  }
  Object.assign(endpoint, updated);
  return true;
}

export function removeEndpoint(state, id) {
  const originalLength = state.endpoints.length;
  state.endpoints = state.endpoints.filter((endpoint) => endpoint.id !== id);
  return state.endpoints.length !== originalLength;
}

/* ------------------------------------------------------------------ */
/* Audio                                                               */
/* ------------------------------------------------------------------ */

export function addAudioAsset(state, asset) {
  if (!isValidAudioAsset(asset)) throw new TypeError("Fichier audio invalide.");
  if (state.audioAssets.length >= MAX_AUDIO_FILES) {
    throw new TypeError("La bibliothèque est limitée à 100 fichiers audio.");
  }
  if (state.audioAssets.some((item) => item.id === asset.id)) {
    throw new TypeError("Ce fichier audio est déjà dans la bibliothèque.");
  }
  const normalized = {
    id: asset.id,
    fileName: cleanText(asset.fileName, "message-audio", 120),
    mimeType: asset.mimeType,
    size: asset.size,
    uploadedAt: asset.uploadedAt ?? new Date().toISOString(),
  };
  state.audioAssets.push(normalized);
  return normalized;
}

/** Associe un fichier à une annonce : langue (fr, bm…) et emplacement (greeting, 1, 2.1, closed…). */
export function assignAudioPrompt(state, language, slot, assetId) {
  if (!state.config.languages.includes(language)) throw new TypeError("Langue non activée.");
  if (!PROMPT_SLOT_PATTERN.test(slot)) throw new TypeError("Emplacement d’annonce audio invalide.");
  if (assetId !== null && !state.audioAssets.some((asset) => asset.id === assetId)) {
    throw new TypeError("Le fichier audio sélectionné n’existe pas.");
  }
  state.config.audioPrompts[language] ??= {};
  if (assetId === null) delete state.config.audioPrompts[language][slot];
  else state.config.audioPrompts[language][slot] = assetId;
}

export function assignLanguageMenuPrompt(state, assetId) {
  if (assetId !== null && !state.audioAssets.some((asset) => asset.id === assetId)) {
    throw new TypeError("Le fichier audio sélectionné n’existe pas.");
  }
  state.config.languageMenuPrompt = assetId;
}

export function promptAssetId(config, language, slot) {
  return config.audioPrompts?.[language]?.[slot] ?? null;
}

export function removeAudioAsset(state, assetId) {
  const originalLength = state.audioAssets.length;
  state.audioAssets = state.audioAssets.filter((asset) => asset.id !== assetId);
  if (state.audioAssets.length === originalLength) return false;
  for (const prompts of Object.values(state.config.audioPrompts)) {
    for (const [slot, id] of Object.entries(prompts)) {
      if (id === assetId) delete prompts[slot];
    }
  }
  if (state.config.languageMenuPrompt === assetId) state.config.languageMenuPrompt = null;
  return true;
}

function normalizeAudioPrompts(value, assets, languages) {
  const availableIds = new Set(assets.map((asset) => asset.id));
  const source = value && typeof value === "object" ? value : {};
  // Ancien format (v1) : { greeting: id, "1": id, … } directement, pour le français.
  const legacy = Object.keys(source).some((key) => PROMPT_SLOT_PATTERN.test(key));
  const byLanguage = legacy ? { fr: source } : source;
  return Object.fromEntries(languages.map((language) => {
    const prompts = byLanguage[language] && typeof byLanguage[language] === "object" ? byLanguage[language] : {};
    return [language, Object.fromEntries(Object.entries(prompts).filter(([slot, id]) =>
      PROMPT_SLOT_PATTERN.test(slot) && typeof id === "string" && availableIds.has(id)))];
  }));
}

/**
 * Identifie le format réel d'un fichier audio à partir de ses premiers octets.
 * Renvoie le type MIME reconnu, ou null si le contenu n'est pas un format audio pris en charge.
 */
export function detectAudioSignature(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const ascii = (start, end) => String.fromCharCode(...bytes.slice(start, end));
  if (ascii(0, 4) === "RIFF" && bytes.length >= 12 && ascii(8, 12) === "WAVE") return "audio/wav";
  if (ascii(0, 4) === "OggS") return "audio/ogg";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  if (bytes.length >= 8 && ascii(4, 8) === "ftyp") return "audio/mp4";
  if (ascii(0, 3) === "ID3") return "audio/mpeg";
  if (bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0 && (bytes[1] & 0x06) === 0) return "audio/aac";
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) return "audio/mpeg";
  return null;
}

/**
 * Valide un fichier audio. Si les premiers octets (`header`) sont fournis, le contenu réel
 * doit correspondre à un format audio : un fichier renommé (HTML, exécutable…) est refusé
 * et le type renvoyé est celui détecté, jamais celui déclaré par le navigateur.
 */
export function validateAudioFile({ name, type, size }, header) {
  if (header !== undefined) {
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_AUDIO_BYTES) {
      throw new TypeError("Le fichier audio doit peser entre 1 octet et 10 Mo.");
    }
    const detected = detectAudioSignature(header);
    if (!detected) {
      throw new TypeError("Le contenu du fichier n’est pas un audio WAV, MP3, OGG, AAC, M4A ou WebM.");
    }
    return detected;
  }
  const extensionType = {
    ".aac": "audio/aac",
    ".m4a": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".oga": "audio/ogg",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".weba": "audio/webm",
    ".webm": "audio/webm",
  }[String(name ?? "").toLowerCase().match(/\.[^.]+$/)?.[0]];
  const mimeType = SUPPORTED_AUDIO_TYPES.includes(type) ? type : extensionType;
  if (!mimeType) throw new TypeError("Format non pris en charge. Utilisez WAV, MP3, OGG, AAC, M4A ou WebM.");
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_AUDIO_BYTES) {
    throw new TypeError("Le fichier audio doit peser entre 1 octet et 10 Mo.");
  }
  return mimeType;
}

/* ------------------------------------------------------------------ */
/* Export et import                                                    */
/* ------------------------------------------------------------------ */

export function buildConfigurationExport(state, exportedAt = new Date().toISOString()) {
  const assetRef = (id) => {
    const asset = state.audioAssets.find((item) => item.id === id);
    return asset ? { fileName: asset.fileName, mimeType: asset.mimeType, size: asset.size } : null;
  };
  return {
    format: "svi-mali-configuration-v2",
    exportedAt,
    organization: state.config.organization,
    voiceSettings: {
      openingTime: state.config.openingTime,
      closingTime: state.config.closingTime,
      greetingText: state.config.greeting,
      menuTimeoutSeconds: state.config.menuTimeoutSeconds,
    },
    survey: { ...state.config.survey },
    menu: state.config.services.map((service) => structuredClone(service)),
    languages: [...state.config.languages],
    holidays: state.config.holidays.map(({ kind, date, label }) => ({ kind, date, label })),
    sipProfile: {
      server: state.config.pbxHost,
      port: state.config.sipPort,
      transport: state.config.sipTransport,
      credentialsIncluded: false,
    },
    endpoints: state.endpoints.map(({ extension, label, type, gateway, port }) => ({
      extension, label, type, gateway, port,
    })),
    audioPrompts: state.config.languages.flatMap((language) =>
      promptSlots(state.config).map(({ slot }) => ({
        language,
        slot,
        asset: assetRef(promptAssetId(state.config, language, slot)),
      }))),
    languageMenuPrompt: assetRef(state.config.languageMenuPrompt),
    limits: {
      provisioningPerformed: false,
      audioFilesIncluded: false,
      analogDevicesRequireFxSGateway: true,
      note: "Descriptif uniquement. Configurer le PBX, les identifiants, la passerelle et les téléphones séparément sur une infrastructure sécurisée.",
    },
  };
}

/**
 * Importe un export de configuration (v1 ou v2). Remplace le parcours, les horaires, les langues,
 * les jours fériés, le profil SIP et les extensions. Les appels simulés, les rappels et les fichiers
 * audio locaux sont conservés ; les annonces sont réassociées aux fichiers locaux de même nom et taille.
 * Renvoie la liste des avertissements à afficher.
 */
export function importConfiguration(state, data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new TypeError("Le fichier ne contient pas une configuration SVI Mali.");
  }
  if (!["svi-mali-configuration-v1", "svi-mali-configuration-v2"].includes(data.format)) {
    throw new TypeError("Format inconnu : seuls les exports « svi-mali-configuration » sont acceptés.");
  }
  const warnings = [];
  const voice = data.voiceSettings ?? {};
  const findAsset = (ref) => {
    if (!ref || typeof ref !== "object") return null;
    const asset = state.audioAssets.find((item) => item.fileName === ref.fileName && item.size === ref.size);
    if (!asset) warnings.push(`Fichier audio absent de ce navigateur : ${String(ref.fileName ?? "").slice(0, 120)}`);
    return asset?.id ?? null;
  };
  const languages = Array.isArray(data.languages) ? data.languages : ["fr"];
  const audioPrompts = {};
  if (Array.isArray(data.audioPrompts)) {
    for (const entry of data.audioPrompts) {
      const language = data.format === "svi-mali-configuration-v1" ? "fr" : entry?.language;
      const slot = entry?.slot ?? entry?.key;
      if (typeof language !== "string" || typeof slot !== "string") continue;
      const id = findAsset(entry.asset);
      if (id) (audioPrompts[language] ??= {})[slot] = id;
    }
  }
  const imported = normalizeState({
    config: {
      organization: data.organization,
      greeting: voice.greetingText,
      openingTime: voice.openingTime,
      closingTime: voice.closingTime,
      menuTimeoutSeconds: voice.menuTimeoutSeconds,
      survey: data.survey,
      pbxHost: data.sipProfile?.server,
      sipPort: data.sipProfile?.port,
      sipTransport: data.sipProfile?.transport,
      languages,
      holidays: Array.isArray(data.holidays) ? data.holidays : undefined,
      audioPrompts,
      languageMenuPrompt: findAsset(data.languageMenuPrompt),
      services: Array.isArray(data.menu) ? data.menu : undefined,
    },
    audioAssets: state.audioAssets,
    endpoints: Array.isArray(data.endpoints)
      ? data.endpoints.map((endpoint) => ({ ...endpoint, id: createId() }))
      : [],
  });
  if (!Array.isArray(data.menu)) warnings.push("Cet export ne contient pas de menu : le menu par défaut est appliqué.");
  const droppedEndpoints = (Array.isArray(data.endpoints) ? data.endpoints.length : 0) - imported.endpoints.length;
  if (droppedEndpoints > 0) warnings.push(`${droppedEndpoints} extension(s) invalide(s) ou en double ignorée(s).`);
  state.config = imported.config;
  state.endpoints = imported.endpoints;
  return [...new Set(warnings)];
}

export function buildEndpointExport(state, endpointId, exportedAt = new Date().toISOString()) {
  const endpoint = state.endpoints.find((item) => item.id === endpointId);
  if (!endpoint) throw new TypeError("Extension introuvable.");
  return {
    format: "svi-mali-endpoint-v1",
    exportedAt,
    organization: state.config.organization,
    endpoint: { ...endpoint },
    sipProfile: endpoint.type === "softphone" ? {
      username: endpoint.extension,
      server: state.config.pbxHost,
      port: state.config.sipPort,
      transport: state.config.sipTransport,
      password: null,
      credentialsIncluded: false,
    } : null,
    provisioningPerformed: false,
    note: endpoint.type === "analog"
      ? "Configuration descriptive uniquement. Raccorder le poste au port FXS documenté de la passerelle; le téléphone analogique n’est pas piloté par Internet."
      : "Profil de préparation uniquement. Renseigner un secret séparément sur le PBX sécurisé et configurer le softphone manuellement. Aucun accès réseau n’est testé.",
  };
}

/* ------------------------------------------------------------------ */
/* Téléphone, appels, rappels                                          */
/* ------------------------------------------------------------------ */

export function validatePbxHost(value) {
  if (typeof value !== "string" || value.length > 253) return false;
  return value.split(".").every((label) =>
    label.length > 0 &&
    label.length <= 63 &&
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(label),
  );
}

/**
 * Numéro malien : 8 chiffres ne commençant ni par 0 ni par 1, avec en option +223 ou 00223.
 */
export function normalizePhone(value) {
  const compact = String(value ?? "").replace(/[\s().-]/g, "").replace(/^00223/, "+223");
  const national = compact.startsWith("+223") ? compact.slice(4) : compact;
  if (!/^[2-9]\d{7}$/.test(national)) return null;
  return compact.startsWith("+223") ? `+223${national}` : national;
}

export function validatePhone(value) {
  return normalizePhone(value) !== null;
}

export function isValidCallOption(option) {
  return typeof option === "string" && (OPTION_PATTERN.test(option) || ["0", "invalide", "aucune"].includes(option));
}

export function recordCall(state, { option, outcome, createdAt = new Date().toISOString(), satisfaction }) {
  if (!isValidCallOption(option)) throw new TypeError("Option de menu invalide.");
  if (!CALL_OUTCOMES.includes(outcome)) throw new TypeError("Résultat d’appel invalide.");
  if (satisfaction !== undefined && satisfaction !== null && (!isValidRating(satisfaction) || !SURVEY_OUTCOMES.includes(outcome))) {
    throw new TypeError("Note de satisfaction invalide.");
  }
  state.calls.push({ option, outcome, createdAt, ...(isValidRating(satisfaction) ? { satisfaction } : {}) });
  state.calls = state.calls.filter((call) => isWithinDays(call.createdAt, CALL_RETENTION_DAYS));
}

export function addCallback(state, { phone, reason, createdAt = new Date().toISOString() }) {
  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    throw new TypeError("Saisissez un numéro malien valide de 8 chiffres, avec +223 en option.");
  }
  if (!CALLBACK_REASONS.has(reason)) throw new TypeError("Motif de rappel invalide.");
  const callback = {
    id: createId(),
    phone: normalizedPhone,
    reason,
    status: "pending",
    createdAt,
  };
  state.callbacks.unshift(callback);
  return callback;
}

export function updateCallbackStatus(state, id, status, updatedAt = new Date().toISOString()) {
  if (!["pending", "completed"].includes(status)) throw new TypeError("Statut de rappel invalide.");
  const callback = state.callbacks.find((item) => item.id === id);
  if (!callback) return false;
  callback.status = status;
  if (status === "completed") callback.completedAt = updatedAt;
  else delete callback.completedAt;
  return true;
}

/** Réapplique les durées de conservation pendant que l'onglet reste ouvert. Renvoie true si des données ont expiré. */
export function purgeExpired(state) {
  const callCount = state.calls.length;
  const callbackCount = state.callbacks.length;
  state.calls = state.calls.filter((call) => isWithinDays(call.createdAt, CALL_RETENTION_DAYS));
  state.callbacks = state.callbacks.filter(isCallbackRetained);
  return state.calls.length !== callCount || state.callbacks.length !== callbackCount;
}

/* ------------------------------------------------------------------ */
/* Rapports                                                            */
/* ------------------------------------------------------------------ */

/** Clé de jour AAAA-MM-JJ dans le fuseau du navigateur (et non en UTC). */
export function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

/** Appels des `days` derniers jours (jour courant inclus), en heure locale. */
export function callsInPeriod(state, now = new Date(), days = 7) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  return state.calls.filter((call) => {
    const date = new Date(call.createdAt);
    return date >= start && date <= now;
  });
}

export function getMetrics(state, now = new Date(), days = 7) {
  const today = localDateKey(now);
  const periodCalls = callsInPeriod(state, now, days);
  const callDays = periodCalls.map((call) => localDateKey(call.createdAt));
  const callbacks = state.callbacks.filter((callback) => callback.status === "pending").length;
  const count = (outcome) => periodCalls.filter((call) => call.outcome === outcome).length;
  const transferred = count("transfert_simule");
  const daily = Array.from({ length: days }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1 - index), 12);
    const key = localDateKey(date);
    return {
      date: key,
      label: days <= 7
        ? new Intl.DateTimeFormat("fr-FR", { weekday: "short" }).format(date).replace(".", "")
        : `${date.getDate()}/${date.getMonth() + 1}`,
      count: callDays.filter((day) => day === key).length,
    };
  });
  const byOption = {};
  for (const call of periodCalls) byOption[call.option] = (byOption[call.option] ?? 0) + 1;
  return {
    days,
    total: periodCalls.length,
    today: state.calls.filter((call) => localDateKey(call.createdAt) === today).length,
    callbacks,
    transferRate: periodCalls.length ? Math.round((transferred / periodCalls.length) * 100) : 0,
    daily,
    byOption,
    outcomes: {
      information: count("information"),
      transferred,
      callback: count("rappel_demande"),
      abandoned: count("abandon"),
      closed: count("hors_horaires"),
    },
  };
}

/**
 * Carte des heures de pointe : 7 lignes (lundi → dimanche) × 24 colonnes (heures locales),
 * avec un niveau d'intensité de 0 à 4 pour l'affichage.
 */
export function getHeatmap(state, now = new Date(), days = 30) {
  const counts = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const call of callsInPeriod(state, now, days)) {
    const date = new Date(call.createdAt);
    counts[(date.getDay() + 6) % 7][date.getHours()] += 1;
  }
  const max = Math.max(0, ...counts.flat());
  const levels = counts.map((row) => row.map((value) => (value === 0 ? 0 : Math.max(1, Math.ceil((value / max) * 4)))));
  let peak = null;
  counts.forEach((row, day) => row.forEach((value, hour) => {
    if (value && (!peak || value > peak.count)) peak = { day, hour, count: value };
  }));
  return { counts, levels, max, peak };
}

const OUTCOME_LABELS = {
  information: "Information diffusée",
  transfert_simule: "Transfert simulé",
  rappel_demande: "Rappel demandé",
  abandon: "Appel interrompu",
  hors_horaires: "Hors horaires",
};

/**
 * Export CSV des appels simulés de la période (séparateur « ; » pour Excel en français).
 * Ne contient aucun numéro d'appelant : uniquement date, heure, option et résultat.
 */
export function buildCallsCsv(state, now = new Date(), days = 30) {
  const weekdays = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  const rows = [["date", "heure", "jour", "option", "resultat", "satisfaction"]];
  const calls = callsInPeriod(state, now, days).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const call of calls) {
    const date = new Date(call.createdAt);
    rows.push([
      localDateKey(date),
      `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`,
      weekdays[date.getDay()],
      call.option,
      OUTCOME_LABELS[call.outcome] ?? call.outcome,
      isValidRating(call.satisfaction) ? call.satisfaction : "",
    ]);
  }
  return `﻿${rows.map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

function csvCell(value) {
  const text = String(value);
  // Neutralise les formules (=, +, -, @) pour éviter l'injection dans un tableur.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
}

/* ------------------------------------------------------------------ */
/* Validation interne                                                  */
/* ------------------------------------------------------------------ */

function isValidCall(call) {
  return (
    call &&
    isValidCallOption(call.option) &&
    CALL_OUTCOMES.includes(call.outcome) &&
    typeof call.createdAt === "string" &&
    Number.isFinite(Date.parse(call.createdAt))
  );
}

function isValidEndpoint(endpoint) {
  return (
    endpoint &&
    typeof endpoint.id === "string" &&
    /^\d{3,6}$/.test(endpoint.extension) &&
    typeof endpoint.label === "string" &&
    endpoint.label.trim().length > 0 &&
    ["softphone", "analog"].includes(endpoint.type) &&
    (endpoint.type !== "analog" ||
      (typeof endpoint.gateway === "string" && endpoint.gateway.trim() &&
        typeof endpoint.port === "string" && endpoint.port.trim()))
  );
}

function isValidAudioAsset(asset) {
  return (
    asset &&
    typeof asset.id === "string" &&
    typeof asset.fileName === "string" &&
    SUPPORTED_AUDIO_TYPES.includes(asset.mimeType) &&
    Number.isSafeInteger(asset.size) &&
    asset.size > 0 &&
    asset.size <= MAX_AUDIO_BYTES &&
    typeof asset.uploadedAt === "string" &&
    Number.isFinite(Date.parse(asset.uploadedAt))
  );
}

function isValidCallback(callback) {
  return (
    callback &&
    typeof callback.id === "string" &&
    validatePhone(callback.phone) &&
    CALLBACK_REASONS.has(callback.reason) &&
    ["pending", "completed"].includes(callback.status) &&
    typeof callback.createdAt === "string" &&
    Number.isFinite(Date.parse(callback.createdAt))
  );
}

function isCallbackRetained(callback) {
  if (!isWithinDays(callback.createdAt, CALLBACK_RETENTION_DAYS)) return false;
  return callback.status !== "completed" ||
    !callback.completedAt ||
    isWithinDays(callback.completedAt, CLOSED_CALLBACK_RETENTION_DAYS);
}

function isWithinDays(value, days) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp >= Date.now() - days * 86_400_000;
}

function cleanText(value, fallback, maxLength) {
  if (typeof value !== "string" || !value.trim()) return fallback;
  return value.trim().slice(0, maxLength);
}

function validTime(value) {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validTimeout(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= MENU_TIMEOUT_RANGE.min && number <= MENU_TIMEOUT_RANGE.max;
}

function validSipPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function createId() {
  return globalThis.crypto?.randomUUID?.() ??
    `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
