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
export const AUDIO_PROMPT_KEYS = Object.freeze(["greeting", "1", "2", "3", "closed"]);
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_FILES = 100;
export const SERVICE_ACTIONS = Object.freeze(["information", "transfert", "rappel"]);
export const CALL_OPTIONS = Object.freeze(["1", "2", "3", "0", "invalide", "aucune"]);
export const CALL_OUTCOMES = Object.freeze([
  "information",
  "transfert_simule",
  "rappel_demande",
  "abandon",
  "hors_horaires",
]);
const ACTION_OUTCOMES = Object.freeze({
  information: "information",
  transfert: "transfert_simule",
  rappel: "rappel_demande",
});
const DEFAULT_ACTIONS = Object.freeze({ "1": "information", "2": "transfert", "3": "rappel" });

export const DEFAULT_CONFIG = Object.freeze({
  organization: "Administration centrale",
  greeting: "Bonjour et bienvenue. Pour le français, restez en ligne. Pour parler à un agent, tapez 0.",
  openingTime: "08:00",
  closingTime: "16:30",
  pbxHost: "",
  sipPort: 5060,
  sipTransport: "udp",
  audioPrompts: {
    greeting: null,
    "1": null,
    "2": null,
    "3": null,
    closed: null,
  },
  services: [
    { key: "1", label: "Horaires et informations", destination: "Accueil général", action: "information" },
    { key: "2", label: "Services administratifs", destination: "Accueil général", action: "transfert" },
    { key: "3", label: "Demander un rappel", destination: "Rappel par un agent", action: "rappel" },
  ],
});

const CALLBACK_REASONS = new Set(["information", "rendez-vous", "autre"]);

export function createInitialState() {
  return {
    config: structuredClone(DEFAULT_CONFIG),
    endpoints: [],
    audioAssets: [],
    calls: [],
    callbacks: [],
    recordingEnabled: false,
  };
}

export function normalizeState(value) {
  if (!value || typeof value !== "object") return createInitialState();
  const config = value.config && typeof value.config === "object" ? value.config : {};
  const validServices = Array.isArray(config.services)
    ? config.services.filter((service) => service && ["1", "2", "3"].includes(service.key))
    : [];
  const hoursValid = validTime(config.openingTime) &&
    validTime(config.closingTime) &&
    config.openingTime < config.closingTime;
  const seenEndpointIds = new Set();
  const seenExtensions = new Set();
  const seenAssetIds = new Set();
  return {
    config: {
      organization: cleanText(config.organization, DEFAULT_CONFIG.organization, 80),
      greeting: cleanText(config.greeting, DEFAULT_CONFIG.greeting, 240),
      openingTime: hoursValid ? config.openingTime : DEFAULT_CONFIG.openingTime,
      closingTime: hoursValid ? config.closingTime : DEFAULT_CONFIG.closingTime,
      pbxHost: validatePbxHost(config.pbxHost) ? config.pbxHost : "",
      sipPort: validSipPort(config.sipPort) ? Number(config.sipPort) : DEFAULT_CONFIG.sipPort,
      sipTransport: ["udp", "tcp", "tls"].includes(config.sipTransport)
        ? config.sipTransport
        : DEFAULT_CONFIG.sipTransport,
      audioPrompts: normalizeAudioPrompts(config.audioPrompts, value.audioAssets),
      services: DEFAULT_CONFIG.services.map((defaultService) => {
        const service = validServices.find((item) => item.key === defaultService.key);
        return {
          ...defaultService,
          label: cleanText(service?.label, defaultService.label, 48),
          destination: cleanText(service?.destination, defaultService.destination, 48),
          action: SERVICE_ACTIONS.includes(service?.action)
            ? service.action
            : DEFAULT_ACTIONS[defaultService.key],
        };
      }),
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
    audioAssets: Array.isArray(value.audioAssets)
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
      : [],
    calls: Array.isArray(value.calls)
      ? value.calls.filter(isValidCall).filter((call) => isWithinDays(call.createdAt, CALL_RETENTION_DAYS))
        .map(({ option, outcome, createdAt }) => ({ option, outcome, createdAt }))
      : [],
    callbacks: Array.isArray(value.callbacks)
      ? value.callbacks.filter(isValidCallback).filter(isCallbackRetained)
      : [],
    recordingEnabled: false,
  };
}

/**
 * Valide et applique la configuration du parcours vocal saisie dans le formulaire.
 * Refuse les champs vides ou composés uniquement d’espaces au lieu de les enregistrer vides.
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
    return { key: defaultService.key, label, destination, action };
  });
  state.config.organization = cleanOrganization;
  state.config.greeting = cleanGreeting;
  state.config.services = nextServices;
}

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

/** Ouvert du lundi au vendredi, entre l’ouverture (incluse) et la fermeture (exclue), en heure locale. */
export function isOpenAt(config, date = new Date()) {
  const day = date.getDay();
  if (day === 0 || day === 6) return false;
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return time >= config.openingTime && time < config.closingTime;
}

export function outcomeForAction(action) {
  const outcome = ACTION_OUTCOMES[action];
  if (!outcome) throw new TypeError("Action de menu invalide.");
  return outcome;
}

/** Réapplique les durées de conservation pendant que l’onglet reste ouvert. Renvoie true si des données ont expiré. */
export function purgeExpired(state) {
  const callCount = state.calls.length;
  const callbackCount = state.callbacks.length;
  state.calls = state.calls.filter((call) => isWithinDays(call.createdAt, CALL_RETENTION_DAYS));
  state.callbacks = state.callbacks.filter(isCallbackRetained);
  return state.calls.length !== callCount || state.callbacks.length !== callbackCount;
}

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

export function assignAudioPrompt(state, promptKey, assetId) {
  if (!AUDIO_PROMPT_KEYS.includes(promptKey)) throw new TypeError("Emplacement d’annonce audio invalide.");
  if (assetId !== null && !state.audioAssets.some((asset) => asset.id === assetId)) {
    throw new TypeError("Le fichier audio sélectionné n’existe pas.");
  }
  state.config.audioPrompts[promptKey] = assetId;
}

export function removeAudioAsset(state, assetId) {
  const originalLength = state.audioAssets.length;
  state.audioAssets = state.audioAssets.filter((asset) => asset.id !== assetId);
  if (state.audioAssets.length === originalLength) return false;
  for (const promptKey of AUDIO_PROMPT_KEYS) {
    if (state.config.audioPrompts[promptKey] === assetId) state.config.audioPrompts[promptKey] = null;
  }
  return true;
}

export function buildConfigurationExport(state, exportedAt = new Date().toISOString()) {
  return {
    format: "svi-mali-configuration-v1",
    exportedAt,
    organization: state.config.organization,
    voiceSettings: {
      openingTime: state.config.openingTime,
      closingTime: state.config.closingTime,
      greetingText: state.config.greeting,
    },
    sipProfile: {
      server: state.config.pbxHost,
      port: state.config.sipPort,
      transport: state.config.sipTransport,
      credentialsIncluded: false,
    },
    endpoints: state.endpoints.map((endpoint) => ({ ...endpoint })),
    audioPrompts: AUDIO_PROMPT_KEYS.map((key) => {
      const asset = state.audioAssets.find((item) => item.id === state.config.audioPrompts[key]);
      return {
        key,
        asset: asset ? {
          fileName: asset.fileName,
          mimeType: asset.mimeType,
          size: asset.size,
        } : null,
      };
    }),
    limits: {
      provisioningPerformed: false,
      audioFilesIncluded: false,
      analogDevicesRequireFxSGateway: true,
      note: "Descriptif uniquement. Configurer le PBX, les identifiants, la passerelle et les téléphones séparément sur une infrastructure sécurisée.",
    },
  };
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

/**
 * Identifie le format réel d’un fichier audio à partir de ses premiers octets.
 * Renvoie le type MIME reconnu, ou null si le contenu n’est pas un format audio pris en charge.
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

export function recordCall(state, { option, outcome, createdAt = new Date().toISOString() }) {
  if (!CALL_OPTIONS.includes(option)) {
    throw new TypeError("Option de menu invalide.");
  }
  if (!CALL_OUTCOMES.includes(outcome)) {
    throw new TypeError("Résultat d’appel invalide.");
  }
  state.calls.push({ option, outcome, createdAt });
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

/** Clé de jour AAAA-MM-JJ dans le fuseau du navigateur (et non en UTC). */
export function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function getMetrics(state, now = new Date()) {
  const today = localDateKey(now);
  const callDays = state.calls.map((call) => localDateKey(call.createdAt));
  const todayCalls = callDays.filter((key) => key === today);
  const callbacks = state.callbacks.filter((callback) => callback.status === "pending").length;
  const transferred = state.calls.filter((call) => call.outcome === "transfert_simule").length;
  const transferRate = state.calls.length
    ? Math.round((transferred / state.calls.length) * 100)
    : 0;
  const daily = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - index), 12);
    const key = localDateKey(date);
    return {
      date: key,
      label: new Intl.DateTimeFormat("fr-FR", { weekday: "short" }).format(date).replace(".", ""),
      count: callDays.filter((day) => day === key).length,
    };
  });
  return {
    total: state.calls.length,
    today: todayCalls.length,
    callbacks,
    transferRate,
    daily,
    outcomes: {
      information: state.calls.filter((call) => call.outcome === "information").length,
      transferred,
      callback: state.calls.filter((call) => call.outcome === "rappel_demande").length,
      abandoned: state.calls.filter((call) => call.outcome === "abandon").length,
      closed: state.calls.filter((call) => call.outcome === "hors_horaires").length,
    },
  };
}

function isValidCall(call) {
  return (
    call &&
    CALL_OPTIONS.includes(call.option) &&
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

function normalizeAudioPrompts(value, assets) {
  const availableIds = new Set(
    Array.isArray(assets) ? assets.filter(isValidAudioAsset).map((asset) => asset.id) : [],
  );
  return Object.fromEntries(AUDIO_PROMPT_KEYS.map((key) => [
    key,
    typeof value?.[key] === "string" && availableIds.has(value[key]) ? value[key] : null,
  ]));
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

function validSipPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function createId() {
  return globalThis.crypto?.randomUUID?.() ??
    `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
