import {
  LANGUAGES,
  MAX_AUDIO_FILES,
  MAX_IMPORT_BYTES,
  MENU_TIMEOUT_RANGE,
  addAudioAsset,
  addEndpoint,
  addHoliday,
  assignAudioPrompt,
  assignLanguageMenuPrompt,
  buildCallsCsv,
  buildConfigurationExport,
  buildEndpointExport,
  createInitialState,
  defaultHolidays,
  findOption,
  getHeatmap,
  getMetrics,
  importConfiguration,
  languageLabel,
  menuOptions,
  normalizeState,
  openingStatus,
  outcomeForAction,
  promptAssetId,
  promptSlots,
  purgeExpired,
  removeAudioAsset,
  removeEndpoint,
  removeHoliday,
  recordCall,
  updateEndpoint,
  updateFlowConfig,
  updateLanguages,
  updateMenuTimeout,
  updateSurvey,
  getSatisfaction,
  SURVEY_OUTCOMES,
  updateOpeningHours,
  validateAudioFile,
  validatePbxHost,
  validatePhone,
} from "./domain.js";
import { describeHolidayDate } from "./holidays.js";
import { categoryLabel, groupTemplates } from "./templates.js";
import { readMenuForm, renderMenuEditor, syncMenuAction } from "./menu-editor.js";
import { buildAsteriskDraft } from "./asterisk.js";
import { speak, spokenTime, stopSpeaking } from "./speech.js";

import { ApiError, api, setUnauthorizedHandler } from "./api.js";
import { renderLogin, renderPasswordChange, renderSetup } from "./auth-ui.js";
import { createAdminPages } from "./admin-pages.js";
import { createTemplatePages } from "./template-pages.js";
import { createCallbacksPage, reasonLabel } from "./callbacks-page.js";
import { ROLE_LABELS, can } from "./permissions.js";
import { KEYPAD, playDtmf } from "./phone.js";
import {
  LOGO_MARK,
  animateCounters,
  downloadBlob,
  emptyState,
  escapeAttr,
  escapeHtml,
  formatBytes,
  formatDate,
  metricCard,
  reducedMotion,
  showToast,
  truncate,
} from "./ui.js";

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), audio[controls], [tabindex]:not([tabindex='-1'])";

const pageContent = document.querySelector("#page-content");
const overlayRoot = document.querySelector("#overlay-root");
const breadcrumb = document.querySelector("#breadcrumb-current");
const breadcrumbOrg = document.querySelector("#breadcrumb-org");
const bootScreen = document.querySelector("#boot-screen");
const authRoot = document.querySelector("#auth-root");
const appShell = document.querySelector(".app-shell");
const orgSwitcher = document.querySelector("#org-switcher");
const orgSelect = document.querySelector("#org-select");
const saveStatus = document.querySelector("#save-status");

/** Pages, droits nécessaires et place dans la navigation. */
const PAGES = {
  accueil: { title: "Vue d’ensemble", icon: "◫", group: "org", allowed: () => canDo("org:read"), render: () => renderHome() },
  parcours: { title: "Parcours vocal", icon: "⌘", group: "org", allowed: () => canDo("org:read"), render: () => renderFlow(), config: true },
  extensions: { title: "Extensions & postes", icon: "▣", group: "org", allowed: () => canDo("org:read"), render: () => renderEndpoints(), config: true },
  audio: { title: "Messages audio", icon: "♫", group: "org", allowed: () => canDo("org:read"), render: () => renderAudioLibrary(), config: true },
  architecture: { title: "Architecture téléphonique", icon: "⌁", group: "org", allowed: () => canDo("org:read"), render: () => renderArchitecture() },
  rappels: { title: "Demandes de rappel", icon: "↗", group: "org", allowed: () => canDo("callbacks:read"), render: () => callbacksPage.render(), badge: true },
  rapports: { title: "Rapports", icon: "▥", group: "org", allowed: () => canDo("calls:read"), render: () => renderReports() },
  reglages: { title: "Réglages", icon: "⚙", group: "org", allowed: () => canDo("org:read"), render: () => renderSettings(), config: true },
  modeles: { title: "Modèles de parcours", icon: "◇", group: "admin", allowed: () => session?.user.role === "super_admin", render: () => templatePages.render() },
  structures: { title: "Structures", icon: "▤", group: "admin", allowed: () => session?.user.role === "super_admin", render: () => adminPages.renderStructures() },
  utilisateurs: { title: "Utilisateurs", icon: "☺", group: "admin", allowed: () => session?.user.role === "super_admin" || canDo("users:manage"), render: () => adminPages.renderUsers() },
  journal: { title: "Journal d’activité", icon: "≡", group: "admin", allowed: () => session?.user.role === "super_admin" || canDo("audit:read"), render: () => adminPages.renderAudit() },
  compte: { title: "Mon compte", icon: "◉", group: "hidden", allowed: () => Boolean(session), render: () => adminPages.renderAccount() },
};
const CONFIG_FORMS = ["flow-form", "languages-form", "endpoint-form", "pbx-form", "audio-upload-form", "audio-assign-form", "hours-form", "timeout-form", "survey-form", "holiday-form"];

let session = null;
let organizationId = null;
let currentOrganization = null;
let templates = [];
let assignees = [];
let state = createInitialState();
let activePage = "accueil";
let lastRenderedPage = null;
let simulator = null;
let selectedArchitecture = "local-fxo";
let editingEndpointId = null;
let uploadInProgress = false;
let overlayReturnFocus = null;
let overlayReturnSelector = null;
let audioLanguage = "fr";
let reportDays = 7;
let simVoice = true;
let pendingImport = null;
let configSaveChain = Promise.resolve();
let saveStatusTimer;

const adminPages = createAdminPages({
  user: () => session.user,
  organizations: () => session.organizations,
  organizationId: () => organizationId,
  refresh: () => render(),
  navigate: (page) => navigate(page),
  switchOrganization: (id) => switchOrganization(id),
  reloadSession: () => reloadSession(),
  reloadOrganization: () => loadOrganizationState(),
  templates: () => templates,
  showOverlay: (html, focus) => showOverlay(html, focus),
});

const callbacksPage = createCallbacksPage({
  state: () => state,
  user: () => session.user,
  canDo: (capability) => canDo(capability),
  organizationId: () => organizationId,
  assignees: () => assignees,
  refresh: () => render(),
  showOverlay: (html, focus) => showOverlay(html, focus),
  hideOverlay: () => hideOverlay(),
});

const templatePages = createTemplatePages({
  templates: () => templates,
  currentConfig: () => (organizationId ? state.config : null),
  refresh: () => render(),
  reloadTemplates: () => loadTemplates(),
  reloadOrganization: () => loadOrganizationState(),
});

document.querySelector("#current-year").textContent = new Date().getFullYear();
document.querySelector(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  navigate(firstAllowedPage("accueil"));
});
document.querySelector("#help-button").addEventListener("click", showAbout);
orgSelect.addEventListener("change", () => void switchOrganization(orgSelect.value));
document.addEventListener("click", handleClick, true);
document.addEventListener("submit", handleSubmit);
document.addEventListener("change", handleChange);
document.addEventListener("keydown", handleKeydown);
setUnauthorizedHandler(() => void showAccessScreen("Votre session a expiré. Reconnectez-vous."));

void boot();

/* ------------------------------------------------------------------ */
/* Session                                                             */
/* ------------------------------------------------------------------ */

/** Droits sur la structure affichée (aucun tant qu'aucune structure n'est ouverte). */
function canDo(capability) {
  return Boolean(organizationId) && can(session?.user, capability, organizationId);
}

async function boot() {
  try {
    session = await api.get("/api/auth/me", { silent401: true });
  } catch (error) {
    if (error.status === 401) return showAccessScreen();
    bootScreen.innerHTML = `${LOGO_MARK.replace("brand-logo", "brand-logo boot-mark")}<span>${escapeHtml(error.message)}</span><button class="button button-secondary" data-action="retry-boot">Réessayer</button>`;
    return;
  }
  await enterApp();
}

async function showAccessScreen(notice = "") {
  if (simulator) {
    clearTimeout(simulator.timeoutId);
    clearInterval(simulator.tickId);
    stopAnnouncement();
    simulator = null;
  }
  overlayRoot.innerHTML = "";
  session = null;
  appShell.hidden = true;
  bootScreen.hidden = true;
  authRoot.hidden = false;
  let setupNeeded = false;
  try {
    setupNeeded = (await api.get("/api/setup")).needed;
  } catch {
    // sans réponse : on affiche la connexion
  }
  if (setupNeeded) renderSetup(authRoot, afterLogin);
  else renderLogin(authRoot, afterLogin, notice);
}

async function afterLogin() {
  session = await api.get("/api/auth/me");
  await enterApp();
}

async function enterApp() {
  if (session.user.mustChangePassword) {
    bootScreen.hidden = true;
    appShell.hidden = true;
    authRoot.hidden = false;
    renderPasswordChange(authRoot, session.user, afterLogin);
    return;
  }
  authRoot.hidden = true;
  authRoot.innerHTML = "";
  bootScreen.hidden = true;
  appShell.hidden = false;
  if (session.user.role === "super_admin") {
    let remembered = null;
    try {
      remembered = localStorage.getItem("svi-last-organization");
    } catch {
      // stockage indisponible
    }
    const active = session.organizations.filter((org) => org.active);
    organizationId = active.find((org) => org.id === remembered)?.id ?? active[0]?.id ?? null;
  } else {
    organizationId = session.user.organizationId;
  }
  await Promise.all([loadOrganizationState(), loadTemplates()]);
  renderChrome();
  lastRenderedPage = null;
  navigate(firstAllowedPage(activePage));
  appShell.classList.remove("app-enter");
  void appShell.offsetWidth;
  appShell.classList.add("app-enter");
}

async function reloadSession() {
  session = await api.get("/api/auth/me");
  if (organizationId && !session.organizations.some((org) => org.id === organizationId && org.active) && session.user.role === "super_admin") {
    organizationId = session.organizations.find((org) => org.active)?.id ?? null;
    await loadOrganizationState();
  }
  renderChrome();
}

async function loadTemplates() {
  try {
    templates = (await api.get("/api/templates")).templates;
  } catch (error) {
    templates = [];
    showToast(error.message, "error");
  }
}

async function loadOrganizationState() {
  if (!organizationId) {
    state = createInitialState();
    currentOrganization = null;
    assignees = [];
    return;
  }
  const data = await api.get(`/api/orgs/${organizationId}/state`);
  currentOrganization = data.organization;
  assignees = data.assignees ?? [];
  state = normalizeState({
    config: data.config,
    endpoints: data.endpoints,
    audioAssets: data.audioAssets,
    calls: data.calls,
    callbacks: data.callbacks,
  });
}

async function switchOrganization(id) {
  if (!id || id === organizationId) return;
  try {
    organizationId = id;
    try {
      localStorage.setItem("svi-last-organization", id);
    } catch {
      // stockage indisponible
    }
    await loadOrganizationState();
    adminPages.invalidate();
    renderChrome();
    const page = PAGES[activePage]?.group === "org" ? activePage : activePage;
    lastRenderedPage = null;
    navigate(firstAllowedPage(page));
    showToast(`Structure affichée : ${currentOrganization.name}`);
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function logout() {
  try {
    await api.post("/api/auth/logout");
  } finally {
    activePage = "accueil";
    await showAccessScreen("Vous êtes déconnecté.");
  }
}

function firstAllowedPage(preferred) {
  if (PAGES[preferred]?.allowed()) return preferred;
  return Object.keys(PAGES).find((page) => PAGES[page].allowed()) ?? "compte";
}

/** Menu, profil et sélecteur de structure, selon le rôle. */
function renderChrome() {
  const user = session.user;
  const pending = state.callbacks.filter((item) => item.status === "pending").length;
  const navButton = (page) => `<button class="nav-link ${page === activePage ? "active" : ""}" data-nav="${page}" ${page === activePage ? 'aria-current="page"' : ""}><span class="nav-icon" aria-hidden="true">${PAGES[page].icon}</span><span class="nav-label">${PAGES[page].title}</span>${PAGES[page].badge ? `<span class="nav-count" id="callback-count">${pending}</span>` : ""}</button>`;
  const orgPages = Object.keys(PAGES).filter((page) => PAGES[page].group === "org" && PAGES[page].allowed());
  const adminPagesList = Object.keys(PAGES).filter((page) => PAGES[page].group === "admin" && PAGES[page].allowed());
  document.querySelector("#workspace-label").textContent = currentOrganization ? currentOrganization.name : "Aucune structure";
  document.querySelector("#nav-list").innerHTML = `${orgPages.map(navButton).join("")}${adminPagesList.length ? `<div class="nav-section">Administration</div>${adminPagesList.map(navButton).join("")}` : ""}`;
  const initials = user.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
  document.querySelector("#profile").innerHTML = `<span class="avatar" aria-hidden="true">${escapeHtml(initials)}</span><span class="profile-text"><strong>${escapeHtml(user.name)}</strong><small>${ROLE_LABELS[user.role]}</small></span><span class="profile-actions"><button class="profile-button" data-nav="compte" title="Mon compte" aria-label="Mon compte">◉</button><button class="profile-button" data-action="logout" title="Se déconnecter" aria-label="Se déconnecter">⏻</button></span>`;
  orgSwitcher.hidden = user.role !== "super_admin" || !session.organizations.length;
  orgSelect.innerHTML = session.organizations.map((org) => `<option value="${escapeAttr(org.id)}" ${org.id === organizationId ? "selected" : ""} ${org.active ? "" : "disabled"}>${escapeHtml(org.name)}${org.active ? "" : " (désactivée)"}</option>`).join("");
  breadcrumbOrg.textContent = currentOrganization?.name ?? "Administration";
}

function setSaveStatus(status, message = "") {
  clearTimeout(saveStatusTimer);
  saveStatus.dataset.state = status;
  saveStatus.textContent = { saving: "Enregistrement…", saved: "Enregistré", error: message || "Non enregistré" }[status] ?? "";
  if (status === "saved") saveStatusTimer = setTimeout(() => { saveStatus.dataset.state = ""; saveStatus.textContent = ""; }, 2500);
}

/**
 * Enregistre le parcours et les extensions sur le serveur. Les modifications sont appliquées
 * tout de suite à l'écran ; en cas de refus, la configuration du serveur est rechargée.
 */
function saveState() {
  if (!organizationId || !canDo("config:write")) return false;
  const target = organizationId;
  const snapshot = { config: structuredClone(state.config), endpoints: structuredClone(state.endpoints) };
  setSaveStatus("saving");
  configSaveChain = configSaveChain
    .then(() => api.put(`/api/orgs/${target}/config`, snapshot))
    .then(() => setSaveStatus("saved"))
    .catch(async (error) => {
      setSaveStatus("error");
      showToast(`Enregistrement refusé : ${error.message}`, "error");
      if (error.status !== 401 && target === organizationId) {
        await loadOrganizationState().catch(() => {});
        render();
      }
    });
  return true;
}

function navigate(page) {
  const target = PAGES[page]?.allowed() ? page : firstAllowedPage(page);
  if (simulator) closeSimulator(false);
  if (target !== activePage) templatePages.reset();
  activePage = target;
  document.querySelectorAll(".nav-link").forEach((button) => {
    const current = button.dataset.nav === target;
    button.classList.toggle("active", current);
    if (current) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  breadcrumb.textContent = PAGES[target].title;
  document.title = `${PAGES[target].title} — Jaabi`;
  render();
}

function render() {
  if (!session) return;
  purgeExpired(state);
  const count = document.querySelector("#callback-count");
  if (count) count.textContent = state.callbacks.filter((item) => item.status === "pending").length;
  const page = PAGES[activePage]?.allowed() ? activePage : firstAllowedPage(activePage);
  const readOnlyNotice = PAGES[page].config && !canDo("config:write")
    ? `<div class="notice notice-neutral readonly-notice"><span class="notice-icon">i</span><div><strong>Lecture seule</strong><p>Votre rôle permet de consulter ce parcours et de le tester, sans le modifier.</p></div></div>`
    : "";
  const html = PAGES[page].render();
  pageContent.innerHTML = readOnlyNotice ? html.replace(/(<\/section>)/, `$1${readOnlyNotice}`) : html;
  applyBarSizes(pageContent);
  applyPermissions(pageContent);
  if (lastRenderedPage !== page) {
    lastRenderedPage = page;
    pageContent.classList.remove("page-enter");
    void pageContent.offsetWidth;
    pageContent.classList.add("page-enter");
    animateCounters(pageContent);
  }
}

/** L'interface masque ce que le rôle ne permet pas ; le serveur refuse de toute façon. */
function applyPermissions(root) {
  if (!canDo("config:write")) {
    for (const id of CONFIG_FORMS) {
      root.querySelector(`#${id}`)?.querySelectorAll("input, select, textarea, button").forEach((element) => { element.disabled = true; });
    }
    root.querySelectorAll('[data-action="apply-template"], [data-action="edit-endpoint"], [data-action="delete-endpoint"], [data-action="delete-holiday"], [data-action="reset-holidays"], [data-action="cancel-endpoint-edit"], #import-file')
      .forEach((element) => { element.disabled = true; });
  }
  const hide = (selector) => root.querySelectorAll(selector).forEach((element) => element.remove());
  if (!canDo("audio:write")) hide('[data-action="delete-audio"]');
  if (!canDo("callbacks:update")) hide('[data-action="complete-callback"]');
  if (!canDo("callbacks:delete")) hide('[data-action="delete-callback"]');
  if (!canDo("activity:delete")) hide('[data-action="clear-data"]');
  if (!canDo("org:read")) hide('[data-action="start-simulation"]');
}

/** Les dimensions des barres sont appliquées en JavaScript : aucun attribut style= n’est requis (compatible CSP). */
function applyBarSizes(root) {
  root.querySelectorAll("[data-bar-height]").forEach((element) => {
    element.style.height = `${Number(element.dataset.barHeight)}%`;
  });
  root.querySelectorAll("[data-bar-width]").forEach((element) => {
    element.style.width = `${Number(element.dataset.barWidth)}%`;
  });
}

function renderEndpoints() {
  const endpoints = state.endpoints;
  const editing = editingEndpointId ? endpoints.find((item) => item.id === editingEndpointId) : null;
  return `
    <section class="page-heading"><div><h1>Extensions &amp; postes</h1><p class="muted">Préparez les profils des softphones et documentez les postes analogiques raccordés derrière une passerelle.</p></div><button class="button button-secondary" data-action="export-config">↓ Exporter les paramètres</button></section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Configuration descriptive, sans provisionnement</strong><p>Aucun compte n’est créé sur un PBX et aucun appareil n’est contacté. Un softphone devra être configuré manuellement avec des identifiants créés sur une infrastructure PBX sécurisée. Un téléphone analogique nécessite un port FXS réel derrière sa passerelle.</p></div></div>
    <div class="endpoint-layout">
      <section class="panel endpoint-editor"><div class="panel-heading"><div><h2>${editing ? "Modifier un poste" : "Ajouter un poste ou une extension"}</h2><p>Numéro d’extension interne de 3 à 6 chiffres</p></div>${editing ? `<button class="text-button" data-action="cancel-endpoint-edit">Annuler</button>` : ""}</div>
        <form id="endpoint-form" class="form-stack">
          <div class="endpoint-form-row"><label>Numéro d’extension<input name="extension" inputmode="numeric" pattern="[0-9]{3,6}" minlength="3" maxlength="6" placeholder="2001" required value="${escapeAttr(editing?.extension ?? "")}"></label><label>Nom du poste ou de l’agent<input name="label" maxlength="60" placeholder="Accueil principal" required value="${escapeAttr(editing?.label ?? "")}"></label></div>
          <label>Type de terminal<select name="type" ${editing ? "disabled" : ""}><option value="softphone" ${editing?.type === "softphone" ? "selected" : ""}>Softphone SIP</option><option value="analog" ${editing?.type === "analog" ? "selected" : ""}>Téléphone analogique via passerelle</option></select></label>
          <div class="analog-fields ${editing?.type === "analog" ? "" : "hidden"}"><label>Nom / emplacement de la passerelle FXS<input name="gateway" maxlength="60" placeholder="Passerelle accueil · baie réseau" value="${escapeAttr(editing?.gateway ?? "")}"></label><label>Port FXS de la passerelle<input name="port" maxlength="30" placeholder="FXS 1" value="${escapeAttr(editing?.port ?? "")}"></label><p class="field-hint">Ces champs décrivent un raccordement sur site. L’interface analogique n’est pas pilotée à distance.</p></div>
          <div class="endpoint-form-actions"><span class="field-hint">Aucun mot de passe SIP n’est saisi ni conservé dans le SVI.</span><button class="button button-primary" type="submit">${editing ? "Enregistrer les modifications" : "Ajouter l’extension"}</button></div>
        </form>
      </section>
      <section class="panel pbx-settings"><div class="panel-heading"><div><h2>Profil PBX de référence</h2><p>Valeurs à reprendre lors d’un paramétrage manuel et sécurisé.</p></div><span class="subtle-badge">Non connecté</span></div>
        <form id="pbx-form" class="form-stack"><label>Serveur ou domaine PBX<input name="pbxHost" maxlength="253" placeholder="pbx.exemple.mali" value="${escapeAttr(state.config.pbxHost)}"><span class="field-hint">Nom d’hôte uniquement, sans protocole ni secret. Laisser vide si le PBX n’est pas encore attribué.</span></label><div class="endpoint-form-row"><label>Port SIP<input name="sipPort" type="number" min="1" max="65535" required value="${state.config.sipPort}"></label><label>Transport<select name="sipTransport"><option value="udp" ${state.config.sipTransport === "udp" ? "selected" : ""}>UDP</option><option value="tcp" ${state.config.sipTransport === "tcp" ? "selected" : ""}>TCP</option><option value="tls" ${state.config.sipTransport === "tls" ? "selected" : ""}>TLS · si pris en charge</option></select></label></div><div class="endpoint-form-actions"><span></span><button class="button button-secondary" type="submit">Enregistrer le profil</button></div></form>
      </section>
    </div>
    <section class="panel asterisk-panel"><div class="panel-heading"><div><h2>Brouillon de configuration Asterisk</h2><p>Généré à partir du menu, des horaires, des jours fériés, des langues et des extensions. Sans aucun mot de passe.</p></div><span class="subtle-badge">À relire par un intégrateur</span></div><div class="asterisk-actions"><button class="button button-secondary" data-action="export-asterisk" data-id="extensions">↓ extensions.conf</button><button class="button button-secondary" data-action="export-asterisk" data-id="pjsip">↓ pjsip.conf</button><p class="field-hint">Les destinations dont le texte correspond au nom ou au numéro d’une extension sont reliées à ce poste; les autres restent à définir (A_DEFINIR). Le fichier liste aussi l’emplacement de chaque annonce audio, par langue.</p></div></section>
    <section class="panel endpoint-list-panel"><div class="panel-heading"><div><h2>Extensions configurées <span class="count-chip">${endpoints.length}</span></h2><p>Fiches partagées par les comptes de la structure ; l’état en ligne des postes n’est pas mesuré.</p></div></div>${endpoints.length ? `<div class="table-scroll"><table><thead><tr><th>Extension</th><th>Poste</th><th>Terminal</th><th>Raccordement</th><th>État</th><th>Actions</th></tr></thead><tbody>${endpoints.map((endpoint) => `<tr><td class="phone-cell">${escapeHtml(endpoint.extension)}</td><td>${escapeHtml(endpoint.label)}</td><td><span class="endpoint-type ${endpoint.type}">${endpoint.type === "softphone" ? "Softphone SIP" : "Téléphone analogique"}</span></td><td>${endpoint.type === "softphone" ? escapeHtml(state.config.pbxHost || "Serveur PBX à définir") : `${escapeHtml(endpoint.gateway)} · ${escapeHtml(endpoint.port)} (FXS)`}</td><td><span class="callback-status pending">Non provisionné</span></td><td class="table-actions"><button class="small-action" data-action="export-endpoint" data-id="${escapeAttr(endpoint.id)}">Exporter</button><button class="small-action" data-action="edit-endpoint" data-id="${escapeAttr(endpoint.id)}">Modifier</button><button class="delete-action" data-action="delete-endpoint" data-id="${escapeAttr(endpoint.id)}" aria-label="Supprimer l’extension ${escapeAttr(endpoint.extension)}">×</button></td></tr>`).join("")}</tbody></table></div>` : emptyState("Aucune extension", "Ajoutez un profil de softphone ou décrivez un poste analogique raccordé à une passerelle FXS.")}</section>`;
}

function renderAudioLibrary() {
  if (!state.config.languages.includes(audioLanguage)) audioLanguage = "fr";
  const slots = promptSlots(state.config);
  const multiLanguage = state.config.languages.length > 1;
  const assetOptions = (selectedId) => `<option value="">Aucun fichier audio</option>${state.audioAssets.map((asset) => `<option value="${escapeAttr(asset.id)}" ${selectedId === asset.id ? "selected" : ""}>${escapeHtml(asset.fileName)}</option>`).join("")}`;
  const languageMenuRow = multiLanguage && audioLanguage === "fr"
    ? `<div class="audio-assignment"><span><strong>Choix de la langue</strong><small>Annonce commune : « Pour le français, tapez 1… »</small>${audioPlayerFor(state.config.languageMenuPrompt, "Écouter le choix de la langue")}</span><label class="sr-only" for="audio-prompt-language-menu">Fichier pour le choix de la langue</label><select id="audio-prompt-language-menu" name="__language-menu">${assetOptions(state.config.languageMenuPrompt)}</select></div>`
    : "";
  return `
    <section class="page-heading"><div><h1>Messages audio</h1><p class="muted">Téléversez, écoutez et associez vos propres annonces aux étapes du menu vocal, langue par langue.</p></div><button class="button button-secondary" data-action="export-config">↓ Exporter les paramètres</button></section>
    <div class="notice notice-demo"><span class="notice-icon">i</span><div><strong>Fichiers audio locaux et explicites</strong><p>Les messages sont enregistrés sur le serveur, dans la bibliothèque de la structure, et partagés avec ses comptes. Importez uniquement des annonces approuvées et non sensibles. Sans fichier, le simulateur lit le texte en français avec la voix du navigateur; les langues nationales nécessitent des enregistrements validés par des locuteurs natifs.</p></div></div>
    <div class="audio-layout"><section class="panel audio-upload-panel"><div class="panel-heading"><div><h2>Ajouter un message</h2><p>WAV, MP3, OGG, AAC, M4A ou WebM · 10 Mo max.</p></div><span class="settings-icon">♫</span></div><form id="audio-upload-form" class="audio-upload-form"><label class="upload-dropzone"><span class="upload-icon">↑</span><strong>Choisir un fichier audio</strong><small>Le contenu réel du fichier est vérifié avant l’enregistrement.</small><input type="file" name="audioFile" accept="audio/*,.wav,.mp3,.ogg,.oga,.aac,.m4a,.webm,.weba" required></label><button class="button button-primary" type="submit">Téléverser le message</button><p class="field-hint">Limite : 100 fichiers. Les formats et la durée doivent être vérifiés avant tout déploiement sur un PBX.</p></form></section>
      <section class="panel audio-assign-panel"><div class="panel-heading"><div><h2>Associer aux annonces</h2><p>${multiLanguage ? "Choisissez la langue, puis un fichier pour chaque annonce." : "Choisissez un fichier ou laissez l’annonce sans audio."}</p></div></div>
        ${multiLanguage ? `<div class="language-tabs" role="tablist" aria-label="Langue des annonces">${state.config.languages.map((code) => `<button type="button" role="tab" class="language-tab ${code === audioLanguage ? "active" : ""}" aria-selected="${code === audioLanguage}" data-action="audio-language" data-id="${code}">${escapeHtml(languageLabel(code))}</button>`).join("")}</div>` : ""}
        <form id="audio-assign-form" class="audio-assignment-list">${languageMenuRow}${slots.map(({ slot, label, hint }) => `<div class="audio-assignment"><span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(hint)}</small>${audioPlayerFor(promptAssetId(state.config, audioLanguage, slot), `Écouter · ${label}`)}</span><label class="sr-only" for="audio-prompt-${slot}">Fichier pour ${escapeHtml(label)}</label><select id="audio-prompt-${slot}" name="${slot}">${assetOptions(promptAssetId(state.config, audioLanguage, slot))}</select></div>`).join("")}<div class="endpoint-form-actions"><span class="field-hint">${multiLanguage ? `Langue : ${escapeHtml(languageLabel(audioLanguage))}` : ""}</span><button class="button button-primary" type="submit">Enregistrer les associations</button></div></form></section></div>
    <section class="panel audio-library-panel"><div class="panel-heading"><div><h2>Fichiers audio <span class="count-chip">${state.audioAssets.length}</span></h2><p>Bibliothèque de la structure : absente de l’export JSON.</p></div></div>${state.audioAssets.length ? `<div class="audio-assets-list">${state.audioAssets.map((asset) => `<article class="audio-asset-row"><span class="audio-asset-icon">♫</span><div class="audio-asset-info"><strong>${escapeHtml(asset.fileName)}</strong><small>${escapeHtml(asset.mimeType)} · ${formatBytes(asset.size)} · ajouté le ${formatDate(asset.uploadedAt)}</small></div><audio controls preload="none" src="${audioUrl(asset.id)}" aria-label="Écouter ${escapeAttr(asset.fileName)}"></audio><a class="audio-download" href="${audioUrl(asset.id)}" download="${escapeAttr(asset.fileName)}">Télécharger</a><button class="delete-action" data-action="delete-audio" data-id="${escapeAttr(asset.id)}" aria-label="Supprimer le fichier audio ${escapeAttr(asset.fileName)}">×</button></article>`).join("")}</div>` : emptyState("Aucun fichier audio", "Téléversez une annonce approuvée pour l’écouter et l’associer au menu.")}</section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Le SaaS ne diffuse pas ces fichiers dans des appels</strong><p>L’export contient les noms et associations de fichiers, pas leur contenu audio. Le brouillon Asterisk (page Extensions &amp; postes) indique où installer chaque fichier sur le PBX; le codage, le niveau sonore et la recette téléphonique restent à traiter sur l’infrastructure réelle.</p></div></div>`;
}

function renderArchitecture() {
  const options = [
    {
      id: "local-fxo",
      title: "PBX local + FXO",
      tag: "Référence pilote",
      intro: "Ligne analogique → port FXO → PBX/SVI local → postes",
      internet: "Le menu et le routage local peuvent continuer sans Internet si la ligne et les équipements sont alimentés. L’administration distante et la supervision s’interrompent.",
      needs: "Accès physique à la ligne, PBX ou passerelle FXO, plan de secours électrique et essais sur site.",
      tone: "recommended",
    },
    {
      id: "operator-forward",
      title: "Renvoi opérateur",
      tag: "À confirmer",
      intro: "Numéro existant → renvoi réseau → SVI hébergé",
      internet: "Le service hébergé dépend de son accès réseau. Le renvoi peut être indisponible ou facturé et doit être confirmé par l’opérateur.",
      needs: "Accord écrit sur le renvoi, numéro de destination, tarif, présentation du numéro et procédure de panne.",
      tone: "",
    },
    {
      id: "existing-pbx",
      title: "PBX existant",
      tag: "Audit requis",
      intro: "Ligne existante → standard existant avec auto-attendant ou interface compatible",
      internet: "Dépend du fonctionnement local du standard existant; les fonctions de supervision distante peuvent être interrompues.",
      needs: "Modèle, ports, licences, documentation et méthode de retour arrière validés avant intégration.",
      tone: "",
    },
    {
      id: "hybrid",
      title: "Hybride FXO + SIP",
      tag: "Évolution",
      intro: "PBX local → ligne FXO de secours + trunk SIP opérateur",
      internet: "La voie FXO locale peut rester disponible sans WAN. La voie SIP et ses appels dépendent du transport fourni par l’opérateur.",
      needs: "Trunk et canaux contractuels, règles de bascule testées, SBC ou frontière sécurisée, restrictions d’accès.",
      tone: "",
    },
    {
      id: "cloud-sip",
      title: "SVI cloud / SIP",
      tag: "Selon le site",
      intro: "Ligne livrée en SIP ou renvoyée par l’opérateur → PBX hébergé",
      internet: "Un site analogique non renvoyé et non raccordé à une passerelle ne peut pas être piloté par Internet seul. Le cloud dépend du WAN et de l’opérateur.",
      needs: "SIP ou renvoi réellement fourni, réseau mesuré, contrat d’hébergement, solution de secours et plan de sortie.",
      tone: "",
    },
  ];
  const selected = options.find((option) => option.id === selectedArchitecture) ?? options[0];
  return `
    <section class="page-heading"><div><h1>Une ligne classique n’est pas une ligne IP</h1><p class="muted">L’accès Internet, à lui seul, ne transforme pas une ligne analogique et ne connecte pas un SVI.</p></div><span class="subtle-badge">Choix à valider par site</span></section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Aucun raccordement n’est provisionné</strong><p>Le dépôt ne contient ni contrat opérateur, ni renvoi, ni PBX, ni trunk SIP. Ces scénarios sont des options d’architecture, pas des services déjà disponibles.</p></div></div>
    <section class="panel architecture-reference"><div class="panel-heading"><div><h2>Référence recommandée pour un pilote sur ligne analogique</h2><p>Traitement local des appels; Internet réservé à l’administration et à la supervision.</p></div><span class="subtle-badge">Menu local sans WAN</span></div>
      <div class="architecture-flow" aria-label="Flux d’architecture recommandé"><div class="architecture-node"><span class="architecture-node-icon">☏</span><strong>Réseau opérateur</strong><small>Ligne analogique<br>1 voie par ligne, en général</small></div><span class="architecture-arrow">→</span><div class="architecture-node fxo-node"><span class="port-label">FXO</span><strong>PBX / SVI local</strong><small>Menu et routage<br>sur le site</small></div><span class="architecture-arrow">→</span><div class="architecture-node"><span class="architecture-node-icon">⌂</span><strong>Postes agents</strong><small>Téléphones IP sur LAN<br>ou téléphone via FXS</small></div></div>
      <div class="internet-lane"><span class="internet-symbol">◎</span><div><strong>Internet · voie distincte</strong><small>Administration distante, mises à jour et supervision seulement. Si le WAN tombe, le menu local peut continuer; l’accès distant s’arrête.</small></div></div>
    </section>
    <div class="architecture-heading"><div><h2>Comparer les scénarios</h2><p>Sélectionnez une option pour consulter ses prérequis et ses limites.</p></div></div>
    <div class="architecture-options">${options.map((option) => `<button class="architecture-option ${option.tone} ${selected.id === option.id ? "selected" : ""}" data-action="select-architecture" data-id="${option.id}"><span class="architecture-option-head"><strong>${escapeHtml(option.title)}</strong><span class="option-tag">${escapeHtml(option.tag)}</span></span><span>${escapeHtml(option.intro)}</span></button>`).join("")}</div>
    <section class="panel architecture-detail"><div class="panel-heading"><div><h2>${escapeHtml(selected.title)}</h2><p>${escapeHtml(selected.intro)}</p></div><span class="subtle-badge">Étude requise</span></div><div class="architecture-detail-grid"><div><span class="detail-label">Dépendance Internet</span><p>${escapeHtml(selected.internet)}</p></div><div><span class="detail-label">À valider avant déploiement</span><p>${escapeHtml(selected.needs)}</p></div></div></section>
    <section class="panel interface-panel"><div class="panel-heading"><div><h2>Ne pas confondre les interfaces</h2><p>Le type de port détermine ce qui peut y être raccordé.</p></div></div><div class="interface-grid"><article><span class="interface-badge fxo-badge">FXO</span><strong>Entrée de ligne</strong><p>Reçoit la ligne analogique fournie par l’opérateur; raccorde celle-ci au PBX/SVI. C’est l’interface de référence pour une ligne PSTN classique.</p></article><article><span class="interface-badge fxs-badge">FXS</span><strong>Sortie vers téléphone</strong><p>Fournit une ligne à un téléphone analogique ou un fax. Ce n’est pas le port pour raccorder directement la ligne opérateur.</p></article><article><span class="interface-badge ata-badge">ATA</span><strong>Adaptateur de terminal</strong><p>Relie un téléphone analogique à un compte SIP via un port FXS. Un ATA seul ne convertit pas une ligne opérateur entrante et ne crée pas un SVI.</p></article><article><span class="interface-badge sip-badge">SIP</span><strong>Trunk opérateur</strong><p>Accès téléphonique IP contractuel avec capacité en canaux. La présence d’Internet ne prouve ni l’existence d’un trunk ni son autorisation.</p></article></div></section>
    <div class="continuity-grid"><section class="panel"><div class="panel-heading"><div><h2>Continuité et énergie</h2><p>La résilience ne se limite pas à la connexion Internet.</p></div></div><ul class="check-list"><li><span>✓</span>Prévoir une UPS pour PBX, passerelle FXO et équipements réseau critiques.</li><li><span>✓</span>Vérifier si la ligne analogique est alimentée par un ONT ou un équipement actif.</li><li><span>✓</span>Documenter le téléphone, numéro ou chemin de secours réellement testé.</li><li><span>✓</span>Si le WAN tombe, différencier le menu local de la supervision distante.</li></ul></section><section class="panel"><div class="panel-heading"><div><h2>Recette téléphonique</h2><p>À effectuer sur site avant toute mise en service.</p></div></div><ul class="check-list"><li><span>✓</span>Tester appels entrants, DTMF, absence de saisie et répétition du menu.</li><li><span>✓</span>Vérifier transfert, audio bidirectionnel et raccrochage avec un agent.</li><li><span>✓</span>Simuler saturation de ligne, panne Internet, panne PBX et retour arrière.</li><li><span>✓</span>Restreindre le SIP aux réseaux opérateur ou tunnel approuvé; aucun port public ouvert.</li></ul></section></div>`;
}

function guidedSteps() {
  const defaults = createInitialState().config;
  const customized = state.config.organization !== defaults.organization ||
    state.config.services.some((service, index) => service.label !== defaults.services[index].label);
  return [
    { done: customized, title: "Donner un nom et un menu au parcours", hint: "Partez d’un modèle : mairie, INPS, impôts…", link: "parcours" },
    { done: Boolean(promptAssetId(state.config, "fr", "greeting")), title: "Ajouter le message d’accueil enregistré", hint: "Sinon, le simulateur lit le texte avec une voix de synthèse.", link: "audio" },
    { done: state.calls.length > 0, title: "Appeler le parcours dans le simulateur", hint: "Composez les touches comme un usager.", action: "start-simulation" },
    { done: state.endpoints.length > 0, title: "Déclarer le poste de l’agent", hint: "Il reçoit les appels transférés par la touche 0.", link: "extensions" },
  ];
}

function renderGuide() {
  if (!canDo("config:write")) return "";
  const steps = guidedSteps();
  const done = steps.filter((step) => step.done).length;
  const complete = done === steps.length;
  return `<section class="panel guide-panel ${complete ? "guide-complete" : ""}" aria-labelledby="guide-title">
    <div class="guide-head"><div><h2 id="guide-title">${complete ? "Le parcours est prêt pour la démonstration" : "Démarrage guidé"}</h2><p>${complete ? "Lancez le simulateur devant votre interlocuteur : il compose les touches comme un vrai usager." : `${done} étape${done > 1 ? "s" : ""} sur ${steps.length}. Chaque étape rend la démonstration plus parlante.`}</p></div><div class="guide-meter" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${done}" aria-label="Progression du démarrage guidé"><span data-bar-width="${(done / steps.length) * 100}"></span></div></div>
    <ol class="guide-steps">${steps.map((step) => `<li class="${step.done ? "is-done" : ""}"><span class="guide-check" aria-hidden="true">${step.done ? "✓" : ""}</span><span class="guide-text"><strong>${step.title}</strong><small>${step.hint}</small></span>${step.done ? `<span class="sr-only">Fait</span>` : step.action ? `<button class="small-action" data-action="${step.action}">Appeler</button>` : `<button class="small-action" data-page-link="${step.link}">Ouvrir</button>`}</li>`).join("")}</ol>
  </section>`;
}

function renderHome() {
  const metrics = getMetrics(state);
  const max = Math.max(1, ...metrics.daily.map((day) => day.count));
  const name = escapeHtml(state.config.organization);
  const firstName = escapeHtml(session.user.name.split(/\s+/)[0]);
  const languages = state.config.languages.map((code) => languageLabel(code).split(" ")[0]).join(", ");
  return `
    <section class="page-heading home-heading">
      <div><h1>Bonjour ${firstName}</h1><p class="muted">Voici l’accueil téléphonique de ${name}.</p></div>
      <button class="button button-primary button-call" data-action="start-simulation"><span class="call-icon" aria-hidden="true">✆</span> Appeler le parcours</button>
    </section>
    ${renderGuide()}
    <div class="kpi-grid">
      ${metricCard("Appels simulés", metrics.total, `${metrics.today} aujourd’hui`, "↗")}
      ${metricCard("Rappels à traiter", metrics.callbacks, "En attente d’un agent", "◷")}
      ${metricCard("Transferts", metrics.outcomes.transferred, "Vers un service ou un agent", "⇢")}
      ${metricCard("Taux de transfert", `${metrics.transferRate}%`, "Sur les 7 derniers jours", "◉")}
    </div>
    <div class="dashboard-grid">
      <section class="panel activity-panel">
        <div class="panel-heading"><div><h2>Activité des 7 derniers jours</h2><p>Appels simulés, sans numéro d’appelant</p></div></div>
        ${metrics.total ? `<div class="chart" role="img" aria-label="Graphique des appels simulés sur les sept derniers jours">${metrics.daily.map((day) => `<div class="chart-column"><span class="chart-value">${day.count || ""}</span><div class="chart-bar-wrap"><div class="chart-bar" data-bar-height="${Math.max(3, (day.count / max) * 100)}"></div></div><span class="chart-label">${escapeHtml(day.label)}</span></div>`).join("")}</div>` : `<div class="empty-chart"><span class="empty-chart-icon" aria-hidden="true">✆</span><strong>Pas encore d’appel</strong><span>Appelez le parcours pour voir les premiers chiffres.</span></div>`}
      </section>
      <section class="panel quick-panel">
        <div class="panel-heading"><div><h2>Votre parcours vocal</h2><p>${escapeHtml(languages)}${currentTemplateName() ? `, modèle ${escapeHtml(currentTemplateName())}` : ""}</p></div></div>
        <div class="flow-preview"><div class="flow-node"><span class="flow-node-icon" aria-hidden="true">◖</span><span><strong>Message d’accueil</strong><small>${escapeHtml(truncate(state.config.greeting, 73))}</small></span></div><div class="flow-connector"></div><div class="flow-node"><span class="flow-node-icon alt" aria-hidden="true">⌘</span><span><strong>Menu à 3 choix</strong><small>${escapeHtml(truncate(state.config.services.map((service) => service.label).join(", "), 73))}</small></span></div><div class="flow-connector"></div><div class="flow-node"><span class="flow-node-icon warm" aria-hidden="true">0</span><span><strong>Agent humain</strong><small>Toujours accessible par la touche 0</small></span></div></div>
        <button class="text-button" data-page-link="parcours">Modifier le parcours</button>
      </section>
    </div>
    <div class="bottom-grid">
      <section class="panel"><div class="panel-heading"><div><h2>Demandes de rappel récentes</h2><p>Le numéro sert uniquement au rappel demandé</p></div><button class="text-button" data-page-link="rappels">Tout voir</button></div>${renderRecentCallbacks()}</section>
      <section class="panel privacy-panel"><div class="privacy-lock" aria-hidden="true">⌑</div><div><h2>Confidentialité</h2><p>Les conversations ne sont jamais enregistrées. Les numéros de rappel sont chiffrés sur le serveur et effacés au bout de 30 jours ; les rapports ne contiennent aucun numéro.</p><span class="privacy-tag">Enregistrement des appels désactivé</span></div></section>
    </div>`;
}

function renderFlow() {
  return `
    <section class="page-heading"><div><h1>Un accueil simple, un agent toujours accessible</h1><p class="muted">Partez d’un modèle ou configurez le menu, ses sous-menus et les langues proposées.</p></div><button class="button button-primary" data-action="start-simulation">▷ Lancer une simulation</button></section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Routage fictif</strong><p>Les transferts affichent une confirmation de test seulement. Aucun numéro, trunk SIP ou agent téléphonique n’est configuré.</p></div></div>
    ${renderTemplatePanel()}
    <div class="flow-layout">
      <section class="panel flow-editor"><div class="panel-heading"><div><h2>Configuration du menu</h2><p>3 choix, un niveau de sous-menu au maximum, et une sortie agent dédiée</p></div><span class="subtle-badge">${state.config.languages.length > 1 ? `${state.config.languages.length} langues` : "Français"}</span></div>
        <form id="flow-form" class="form-stack">
          <label>Nom de l’organisation<input name="organization" required maxlength="80" value="${escapeAttr(state.config.organization)}"></label>
          <label>Message d’accueil<textarea name="greeting" required maxlength="240" rows="3">${escapeHtml(state.config.greeting)}</textarea><span class="field-hint">Court et clair · ${state.config.greeting.length}/240 caractères</span></label>
          ${renderMenuEditor(state.config.services)}
          <div class="form-actions"><span class="field-hint">Aucun contenu sensible ou médical dans le menu.</span><button class="button button-primary" type="submit">Enregistrer le parcours</button></div>
        </form>
      </section>
      <aside class="flow-side-stack">
        <section class="panel flow-side"><div class="panel-heading"><div><h2>Langues proposées</h2><p>Avec plusieurs langues, l’appelant choisit d’abord sa langue.</p></div></div><form id="languages-form" class="language-list">${LANGUAGES.map((language) => `<label class="language-option"><input type="checkbox" name="languages" value="${language.code}" ${state.config.languages.includes(language.code) ? "checked" : ""} ${language.code === "fr" ? "disabled" : ""}><span>${escapeHtml(language.label)}</span></label>`).join("")}<p class="field-hint">Les annonces de chaque langue doivent être enregistrées et validées par des locuteurs natifs.</p><button class="button button-secondary" type="submit">Enregistrer les langues</button></form></section>
        <section class="panel flow-side"><div class="panel-heading"><div><h2>Règles du parcours</h2><p>Garde-fous du MVP</p></div></div><ul class="check-list"><li><span>✓</span>Deux niveaux de menu au maximum</li><li><span>✓</span>Option agent disponible par 0</li><li><span>✓</span>* répète, # revient au menu précédent</li><li><span>✓</span>Agent proposé après 2 erreurs ou silences</li><li><span>✓</span>Enregistrement des appelants désactivé</li><li><span>✓</span>Pas de triage médical</li></ul><div class="mini-hours"><span class="mini-icon">◷</span><div><strong>Horaires annoncés</strong><small>${escapeHtml(state.config.openingTime)} – ${escapeHtml(state.config.closingTime)} · lundi au vendredi, hors jours fériés</small><button class="text-button" data-page-link="reglages">Modifier les horaires →</button></div></div><div class="flow-tip"><strong>Conseil</strong><p>Faites valider les messages et les destinations par le responsable métier avant toute mise en service réelle. <button type="button" class="text-button" data-page-link="audio">Gérer les messages audio →</button></p></div></section>
      </aside>
    </div>`;
}

function renderReports() {
  const metrics = getMetrics(state, new Date(), reportDays);
  const heatmap = getHeatmap(state, new Date(), reportDays);
  const satisfaction = getSatisfaction(state, new Date(), reportDays);
  const max = Math.max(1, ...metrics.daily.map((day) => day.count));
  const totalOutcomes = Math.max(1, metrics.total);
  const items = [
    ["Information diffusée", metrics.outcomes.information, "green"],
    ["Transfert simulé", metrics.outcomes.transferred, "blue"],
    ["Rappel demandé", metrics.outcomes.callback, "gold"],
    ["Appel interrompu", metrics.outcomes.abandoned, "muted"],
    ["Hors horaires", metrics.outcomes.closed, "muted"],
  ];
  const weekdays = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
  const optionRows = Object.entries(metrics.byOption).sort((a, b) => b[1] - a[1]);
  const optionLabel = (option) => {
    if (option === "0") return "0 · Agent";
    if (option === "invalide") return "Saisie invalide ou silence";
    if (option === "aucune") return "Aucun choix (fermé)";
    const found = findOption(state.config, option);
    return `${option} · ${found ? found.label : "option supprimée"}`;
  };
  return `
    <section class="page-heading"><div><h1>Rapports d’activité</h1><p class="muted">Indicateurs des appels simulés de la structure, sans numéro d’appelant ni enregistrement.</p></div><div class="heading-actions"><label class="period-select">Période<select id="report-period">${[7, 14, 30].map((days) => `<option value="${days}" ${reportDays === days ? "selected" : ""}>${days} derniers jours</option>`).join("")}</select></label><button class="button button-secondary" data-action="export-csv" ${metrics.total ? "" : "disabled"}>↓ Exporter en CSV</button></div></section>
    <div class="kpi-grid report-kpis">${metricCard("Appels simulés", metrics.total, `Sur les ${reportDays} derniers jours`, "◫")}${metricCard("Satisfaction", satisfaction.average === null ? "—" : `${formatRating(satisfaction.average)}/5`, satisfaction.responses ? `${satisfaction.responses} note${satisfaction.responses > 1 ? "s" : ""}, ${satisfaction.rate} % de réponse` : "Aucune note sur la période", "☆")}${metricCard("Rappels demandés", metrics.outcomes.callback, `Sur ${reportDays} jours`, "↗")}${metricCard("Taux de transfert", `${metrics.transferRate}%`, "Sur la période", "⇢")}</div>
    <div class="reports-grid"><section class="panel"><div class="panel-heading"><div><h2>Volume journalier</h2><p>${reportDays} derniers jours · données agrégées</p></div></div>${metrics.total ? `<div class="chart report-chart ${reportDays > 7 ? "chart-dense" : ""}">${metrics.daily.map((day) => `<div class="chart-column"><span class="chart-value">${day.count || ""}</span><div class="chart-bar-wrap"><div class="chart-bar" data-bar-height="${Math.max(3, (day.count / max) * 100)}"></div></div><span class="chart-label">${escapeHtml(day.label)}</span></div>`).join("")}</div>` : emptyState("Aucun appel simulé", "Les indicateurs apparaîtront après vos premiers tests.")}</section>
      <section class="panel"><div class="panel-heading"><div><h2>Issue des appels</h2><p>Répartition des sessions simulées</p></div></div><div class="outcome-list">${items.map(([label, count, color]) => `<div class="outcome-item"><span class="outcome-dot ${color}"></span><span>${label}</span><strong>${count}</strong><div class="outcome-track"><span class="${color}" data-bar-width="${(count / totalOutcomes) * 100}"></span></div></div>`).join("")}</div></section></div>
    ${renderSatisfactionPanels(satisfaction, optionLabel)}
    <div class="reports-grid"><section class="panel"><div class="panel-heading"><div><h2>Heures de pointe</h2><p>${heatmap.peak ? `Pic : ${weekdays[heatmap.peak.day]} ${heatmap.peak.hour} h (${heatmap.peak.count} appel${heatmap.peak.count > 1 ? "s" : ""})` : "Jour de la semaine × heure de l’appel"}</p></div><span class="subtle-badge">Dimensionnement des lignes</span></div>${metrics.total ? `<div class="heatmap" role="img" aria-label="Carte des appels simulés par jour de la semaine et par heure"><span></span>${Array.from({ length: 24 }, (_, hour) => `<span class="heat-hour">${hour % 3 === 0 ? hour : ""}</span>`).join("")}${heatmap.levels.map((row, day) => `<span class="heat-day">${weekdays[day]}</span>${row.map((level, hour) => `<span class="heat-cell heat-${level}" title="${weekdays[day]} ${hour} h : ${heatmap.counts[day][hour]} appel(s)"></span>`).join("")}`).join("")}</div>` : emptyState("Aucune donnée", "La carte apparaîtra après vos premières simulations.")}</section>
      <section class="panel"><div class="panel-heading"><div><h2>Choix des appelants</h2><p>Touches choisies sur la période</p></div></div>${optionRows.length ? `<div class="table-scroll"><table><thead><tr><th>Option</th><th>Appels</th></tr></thead><tbody>${optionRows.map(([option, count]) => `<tr><td>${escapeHtml(optionLabel(option))}</td><td>${count}</td></tr>`).join("")}</tbody></table></div>` : emptyState("Aucun choix", "Lancez une simulation pour alimenter ce tableau.")}</section></div>
    <div class="notice notice-neutral"><span class="notice-icon">i</span><div><strong>Ces rapports ne sont pas des statistiques de production</strong><p>Les appels réels, la disponibilité opérateur et les SLA nécessitent une intégration téléphonique et une mesure validée sur site. L’export CSV ne contient aucun numéro d’appelant.</p></div></div>`;
}

function renderSettings() {
  const year = new Date().getFullYear();
  return `
    <section class="page-heading"><div><h1>Réglages</h1><p class="muted">Horaires, jours fériés, délais, import de configuration et limites de traitement des données.</p></div></section>
    <div class="settings-grid"><section class="panel settings-panel"><div class="panel-heading"><div><h2>Horaires d’ouverture</h2><p>Lundi au vendredi, hors jours fériés</p></div><span class="settings-icon">◷</span></div><form id="hours-form" class="hours-form"><label>Ouverture<input type="time" name="openingTime" required value="${escapeAttr(state.config.openingTime)}"></label><span class="hours-dash">—</span><label>Fermeture<input type="time" name="closingTime" required value="${escapeAttr(state.config.closingTime)}"></label><button class="button button-primary" type="submit">Enregistrer</button></form></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Délai sans saisie</h2><p>Temps laissé à l’appelant pour taper un choix</p></div><span class="settings-icon">⌛</span></div><form id="timeout-form" class="hours-form"><label>Secondes<input type="number" name="menuTimeoutSeconds" min="${MENU_TIMEOUT_RANGE.min}" max="${MENU_TIMEOUT_RANGE.max}" required value="${state.config.menuTimeoutSeconds}"></label><span class="field-hint">Après deux silences, l’appel est proposé à un agent.</span><button class="button button-primary" type="submit">Enregistrer</button></form></section>
      <section class="panel settings-panel survey-panel"><div class="panel-heading"><div><h2>Enquête de satisfaction</h2><p>Proposée en fin d’appel, après une information, un transfert ou une demande de rappel</p></div><span class="settings-icon">☆</span></div><form id="survey-form" class="form-stack"><label class="check-row"><input type="checkbox" name="enabled" ${state.config.survey.enabled ? "checked" : ""}><span>Demander une note de 1 à 5 à l’appelant</span></label><label>Question posée<textarea name="question" required minlength="10" maxlength="200" rows="2">${escapeHtml(state.config.survey.question)}</textarea></label><span class="field-hint">L’appelant tape sa note sur le clavier, ou # pour passer. Aucune donnée personnelle n’est associée à la note.</span><button class="button button-primary" type="submit">Enregistrer</button></form></section>
      <section class="panel settings-panel holidays-panel"><div class="panel-heading"><div><h2>Jours fériés <span class="count-chip">${state.config.holidays.length}</span></h2><p>Le service est annoncé fermé ces jours-là. Les fêtes musulmanes de 2027 sont des dates prévisionnelles : confirmez-les selon l’annonce officielle et ajoutez celles des années suivantes. « Rétablir la liste du Mali » charge la liste à jour.</p></div><button class="text-button" data-action="reset-holidays">Rétablir la liste du Mali</button></div>
        ${state.config.holidays.length ? `<ul class="holiday-list">${state.config.holidays.map((holiday) => `<li><span><strong>${escapeHtml(holiday.label)}</strong><small>${escapeHtml(describeHolidayDate(holiday, year))}</small></span><button class="delete-action" data-action="delete-holiday" data-id="${escapeAttr(holiday.id)}" aria-label="Retirer ${escapeAttr(holiday.label)}">×</button></li>`).join("")}</ul>` : emptyState("Aucun jour férié", "Ajoutez les jours de fermeture de l’administration.")}
        <form id="holiday-form" class="holiday-form"><label>Nom<input name="label" maxlength="60" required placeholder="Tabaski"></label><label>Date<input type="date" name="date" required></label><label>Répétition<select name="kind"><option value="date">Cette date uniquement</option><option value="fixed">Chaque année</option></select></label><button class="button button-secondary" type="submit">Ajouter</button></form></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Importer une configuration</h2><p>Fichier exporté depuis Jaabi (svi-mali-parametres.json)</p></div><span class="settings-icon">↥</span></div><label class="upload-dropzone import-dropzone"><span class="upload-icon">↑</span><strong>Choisir un fichier JSON</strong><small>Remplace le parcours, les horaires, les langues, les jours fériés, le profil SIP et les extensions. Les rappels, statistiques et fichiers audio sont conservés.</small><input type="file" id="import-file" accept="application/json,.json"></label><button class="button button-secondary" data-action="export-config">↓ Exporter la configuration actuelle</button></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Enregistrement des appels</h2><p>Le MVP ne propose pas de capture audio des appelants.</p></div><span class="record-off">DÉSACTIVÉ</span></div><div class="setting-row"><span class="setting-symbol lock-symbol">⌑</span><div><strong>Enregistrement des conversations</strong><small>Désactivé et non disponible dans ce prototype. Les annonces audio importées sont des fichiers statiques, distincts des appels.</small></div><span class="toggle-off" aria-label="Enregistrement des appels désactivé"><span></span></span></div></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Conservation des données</h2><p>Appliquée automatiquement par le serveur</p></div><span class="settings-icon">⌂</span></div><div class="retention-list"><div><span>Événements et rapports agrégés</span><strong>30 jours</strong></div><div><span>Rappels en attente</span><strong>30 jours</strong></div><div><span>Rappels clôturés</span><strong>7 jours</strong></div><div><span>Enregistrement audio</span><strong>Aucun</strong></div></div><button class="button button-danger-outline" data-action="clear-data">Effacer les statistiques et les rappels</button></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Connexion téléphonique</h2><p>Pré-requis à une exploitation réelle</p></div><span class="status-label status-off"><span class="status-dot"></span>Non connecté</span></div><ul class="integration-list"><li><span>Numéro ou renvoi opérateur</span><b>Non provisionné</b></li><li><span>Trunk SIP / PBX</span><b>Non configuré</b></li><li><span>Postes des agents</span><b>Non raccordés</b></li><li><span>Comptes et rôles</span><b>Actifs</b></li></ul><p class="integration-footnote">Ne saisissez aucun mot de passe SIP dans le SVI. La mise en service téléphonique nécessite un audit, un opérateur agréé et une infrastructure sécurisée.</p></section></div>
    <div class="notice notice-neutral"><span class="notice-icon">i</span><div><strong>Protection des données</strong><p>Accès par compte nominatif et par rôle, numéros chiffrés, journal d’activité. Avant d’utiliser de vrais numéros d’usagers, faites valider le traitement auprès de l’APDP.</p></div></div>`;
}

function renderRecentCallbacks() {
  const recent = state.callbacks.slice(0, 3);
  if (!recent.length) return emptyState("Aucune demande de rappel", "Les demandes créées en simulation apparaîtront ici.");
  return `<div class="recent-list">${recent.map((item) => `<div class="recent-row"><span class="callback-avatar">↗</span><div class="recent-detail"><strong>${escapeHtml(maskPhone(item.phone))}</strong><small>${escapeHtml(reasonLabel(item.reason))} · ${formatDate(item.createdAt)}</small></div><span class="callback-status ${item.status}">${item.status === "pending" ? "À traiter" : "Terminée"}</span></div>`).join("")}</div>`;
}

/** Modèles actifs, groupés par type ; un clic rattache la structure affichée. */
function formatRating(value) {
  return value.toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Satisfaction des appelants : note moyenne, répartition des notes, qualité par service. */
function renderSatisfactionPanels(satisfaction, optionLabel) {
  const enabled = state.config.survey.enabled;
  const note = enabled ? "" : `<p class="field-hint">L’enquête est désactivée dans les réglages : aucune nouvelle note n’est demandée.</p>`;
  if (!satisfaction.responses) {
    return `<section class="panel satisfaction-panel"><div class="panel-heading"><div><h2>Satisfaction des appelants</h2><p>Note de 1 à 5 tapée en fin d’appel</p></div></div>${note}${emptyState("Aucune note sur la période", enabled ? "Terminez un appel simulé et donnez une note pour alimenter cet indicateur." : "Activez l’enquête dans les réglages pour recueillir des notes.")}</section>`;
  }
  const top = Math.max(1, ...satisfaction.distribution);
  const labels = ["Pas satisfait", "Peu satisfait", "Moyen", "Satisfait", "Très satisfait"];
  const level = (value) => (value >= 4 ? "good" : value >= 3 ? "fair" : "poor");
  return `<div class="reports-grid"><section class="panel satisfaction-panel"><div class="panel-heading"><div><h2>Satisfaction des appelants</h2><p>${satisfaction.responses} note${satisfaction.responses > 1 ? "s" : ""} sur ${satisfaction.eligible} appel${satisfaction.eligible > 1 ? "s" : ""} pouvant être notés (${satisfaction.rate} % de réponse)</p></div></div>${note}
      <div class="satisfaction-summary"><div class="satisfaction-score ${level(satisfaction.average)}"><strong>${formatRating(satisfaction.average)}</strong><span>sur 5</span></div><p><strong>${satisfaction.satisfied} %</strong> des appelants qui ont noté sont satisfaits ou très satisfaits (note 4 ou 5).</p></div>
      <div class="rating-bars">${[5, 4, 3, 2, 1].map((value) => { const count = satisfaction.distribution[value - 1]; return `<div class="rating-bar"><span>${value} · ${labels[value - 1]}</span><div class="outcome-track"><span class="${level(value)}" data-bar-width="${(count / top) * 100}"></span></div><strong>${count}</strong></div>`; }).join("")}</div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Qualité par service</h2><p>Note moyenne selon le choix fait dans le menu, de la plus basse à la plus haute</p></div></div><div class="table-scroll"><table><thead><tr><th>Option</th><th>Notes</th><th>Moyenne</th></tr></thead><tbody>${satisfaction.byOption.map((row) => `<tr><td>${escapeHtml(optionLabel(row.option))}</td><td>${row.responses}</td><td><span class="rating-pill ${level(row.average)}">${formatRating(row.average)}/5</span></td></tr>`).join("")}</tbody></table></div><p class="field-hint">Avec peu de notes, une moyenne reste fragile : lisez-la avec le nombre de notes.</p></section></div>`;
}

function renderTemplatePanel() {
  const linked = currentOrganization?.template;
  const groups = groupTemplates(templates.filter((template) => template.active));
  const intro = linked
    ? `Cette structure suit le modèle ${escapeHtml(linked.name)} (${escapeHtml(categoryLabel(linked.category))})${linked.active ? "" : " ; ce modèle est désactivé et n’est plus proposé aux autres structures"}. `
    : "";
  const manage = session?.user.role === "super_admin" ? `<button type="button" class="small-action" data-page-link="modeles">Gérer les modèles</button>` : "";
  return `<section class="panel template-panel"><div class="panel-heading"><div><h2>Modèles de parcours</h2><p>${intro}Un clic rattache la structure à un modèle et charge son accueil, ses horaires et son menu. Le nom de la structure, les langues, jours fériés, extensions et fichiers audio sont conservés. Textes à faire valider par l’administration.</p></div>${manage}</div>
    ${groups.length ? groups.map((group) => `<div class="template-group-block"><h3 class="template-group-title">${escapeHtml(group.label)}</h3><div class="template-grid">${group.templates.map((template) => {
      const current = template.id === currentOrganization?.templateId;
      return `<button type="button" class="template-card ${current ? "is-current" : ""}" data-action="apply-template" data-id="${escapeAttr(template.id)}" ${current ? 'aria-current="true"' : ""} ${canDo("config:write") ? "" : "disabled"}><strong>${escapeHtml(template.name)}</strong><span>${escapeHtml(template.description)}</span>${current ? `<em class="template-current">Modèle actuel</em>` : ""}</button>`;
    }).join("")}</div></div>`).join("") : emptyState("Aucun modèle actif", "Un super-administrateur peut en créer depuis la page Modèles de parcours.")}</section>`;
}

function currentTemplateName() {
  return currentOrganization?.template?.name ?? "";
}

async function applyOrganizationTemplate(template) {
  try {
    await api.post(`/api/orgs/${organizationId}/template`, { templateId: template.id });
    await loadOrganizationState();
    render();
    showToast(`Modèle « ${template.name} » appliqué. Pensez à faire valider les textes.`);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function handleClick(event) {
  const modal = event.target.closest(".sim-modal, .confirm-modal");
  if (modal && !event.target.closest("button[data-action]")) return;
  const pageLink = event.target.closest("[data-page-link]");
  if (pageLink) return navigate(pageLink.dataset.pageLink);
  const navLink = event.target.closest("[data-nav]");
  if (navLink) return navigate(navLink.dataset.nav);
  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const { action, id } = button.dataset;
  if (action === "logout") return void logout();
  if (action === "retry-boot") return void boot();
  if (adminPages.actions.includes(action)) return void adminPages.handleClick(action, button);
  if (templatePages.actions.includes(action)) return void templatePages.handleClick(action, button);
  if (callbacksPage.actions.includes(action)) return void callbacksPage.handleClick(action, button);
  if (action === "start-simulation") startSimulator();
  if (action === "cancel-endpoint-edit") {
    editingEndpointId = null;
    render();
  }
  if (action === "edit-endpoint") {
    editingEndpointId = id;
    render();
    document.querySelector("#endpoint-form [name=extension]")?.focus();
  }
  if (action === "delete-endpoint") {
    if (window.confirm("Supprimer cette fiche de terminal de la configuration locale ?")) {
      removeEndpoint(state, id);
      saveState();
      render();
      showToast("Fiche de terminal supprimée.");
    }
  }
  if (action === "export-config") downloadJson(
    buildConfigurationExport(state),
    "svi-mali-parametres.json",
  );
  if (action === "export-endpoint") {
    try {
      const endpoint = state.endpoints.find((item) => item.id === id);
      downloadJson(
        buildEndpointExport(state, id),
        `svi-extension-${endpoint.extension}.json`,
      );
      showToast("Profil de préparation exporté, sans secret SIP.");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  if (action === "export-asterisk") {
    const draft = buildAsteriskDraft(state);
    if (id === "pjsip") downloadText(draft.pjsipConf, "pjsip.conf");
    else downloadText(draft.extensionsConf, "extensions.conf");
    showToast("Brouillon téléchargé : à relire et tester par un intégrateur.");
  }
  if (action === "export-csv") {
    downloadText(buildCallsCsv(state, new Date(), reportDays), `svi-appels-${reportDays}j.csv`, "text/csv");
  }
  if (action === "apply-template") {
    const template = templates.find((item) => item.id === id);
    if (template && window.confirm(`Rattacher cette structure au modèle « ${template.name} » ? L’accueil, les horaires et le menu seront remplacés ; le nom de la structure, les langues, jours fériés, extensions et fichiers audio sont conservés.`)) {
      void applyOrganizationTemplate(template);
    }
  }
  if (action === "audio-language") {
    audioLanguage = id;
    render();
    pageContent.querySelector(`[data-action="audio-language"][data-id="${id}"]`)?.focus();
  }
  if (action === "delete-holiday") {
    removeHoliday(state, id);
    saveState();
    render();
    showToast("Jour férié retiré.");
  }
  if (action === "reset-holidays") {
    if (window.confirm("Remplacer la liste par les jours fériés à date fixe du Mali et le lundi de Pâques ?")) {
      state.config.holidays = defaultHolidays();
      saveState();
      render();
      showToast("Liste des jours fériés du Mali rétablie.");
    }
  }
  if (action === "confirm-import") confirmImport();
  if (action === "cancel-import") {
    pendingImport = null;
    hideOverlay();
  }
  if (action === "delete-audio") void deleteAudioAssetFromLibrary(id);
  if (action === "select-architecture") {
    selectedArchitecture = id;
    render();
  }
  if (action === "sim-key") {
    keyFeedback(button.dataset.key);
    pressKey(button.dataset.key);
  }
  if (action === "sim-voice") toggleSimulatorVoice();
  if (action === "sim-close") closeSimulator(true);
  if (action === "sim-end") endCall();
  if (action === "sim-back") {
    if (simulator) simulator.direction = "back";
    showSimulatorHome();
  }
  if (action === "sim-open-anyway") {
    simulator.closedMode = false;
    simulator.pendingOutcome = null;
    showOpening();
  }
  if (action === "sim-closed-callback") showCallbackForm(button.dataset.key);
  if (action === "dismiss-about" || action === "cancel-clear") hideOverlay();
  if (action === "confirm-clear") void clearAllData();
  if (action === "delete-callback" && window.confirm("Supprimer définitivement cette demande de rappel ?")) {
    api.delete(`/api/orgs/${organizationId}/callbacks/${id}`)
      .then(() => {
        state.callbacks = state.callbacks.filter((item) => item.id !== id);
        render();
        showToast("Demande supprimée.");
      })
      .catch((error) => showToast(error.message, "error"));
  }
  if (action === "clear-data") confirmClearData();
}

function handleSubmit(event) {
  const form = event.target;
  const data = new FormData(form);
  if (callbacksPage.forms.includes(form.id)) {
    event.preventDefault();
    void callbacksPage.handleSubmit(form, data);
    return;
  }
  if (templatePages.forms.includes(form.id)) {
    event.preventDefault();
    void templatePages.handleSubmit(form, data);
    return;
  }
  if (adminPages.forms.includes(form.id)) {
    event.preventDefault();
    void adminPages.handleSubmit(form, data);
    return;
  }
  const attempt = (successMessage, apply) => {
    event.preventDefault();
    try {
      apply();
      saveState();
      render();
      showToast(successMessage);
    } catch (error) {
      showToast(error.message, "error");
    }
  };
  if (form.id === "flow-form") {
    attempt("Parcours vocal enregistré.", () => updateFlowConfig(state, {
      organization: data.get("organization"),
      greeting: data.get("greeting"),
      services: readMenuForm(data),
    }));
  }
  if (form.id === "languages-form") {
    attempt("Langues enregistrées.", () => updateLanguages(state, ["fr", ...data.getAll("languages")]));
  }
  if (form.id === "hours-form") {
    attempt("Horaires enregistrés.", () => updateOpeningHours(state, data.get("openingTime"), data.get("closingTime")));
  }
  if (form.id === "timeout-form") {
    attempt("Délai enregistré.", () => updateMenuTimeout(state, data.get("menuTimeoutSeconds")));
  }
  if (form.id === "survey-form") {
    attempt("Enquête de satisfaction enregistrée.", () => updateSurvey(state, { enabled: data.get("enabled") === "on", question: data.get("question") }));
  }
  if (form.id === "holiday-form") {
    attempt("Jour férié ajouté.", () => {
      const kind = data.get("kind");
      const date = String(data.get("date") ?? "");
      addHoliday(state, { kind, date: kind === "fixed" ? date.slice(5) : date, label: data.get("label") });
    });
  }
  if (form.id === "endpoint-form") {
    const current = editingEndpointId
      ? state.endpoints.find((item) => item.id === editingEndpointId)
      : null;
    attempt(current ? "Fiche de terminal mise à jour." : "Extension ajoutée.", () => {
      const values = {
        extension: data.get("extension"),
        label: data.get("label"),
        type: current?.type ?? data.get("type"),
        gateway: data.get("gateway"),
        port: data.get("port"),
      };
      if (current) updateEndpoint(state, current.id, values);
      else addEndpoint(state, values);
      editingEndpointId = null;
    });
  }
  if (form.id === "pbx-form") {
    attempt("Profil PBX enregistré localement; aucune connexion n’a été effectuée.", () => {
      const host = data.get("pbxHost").trim();
      if (host && !validatePbxHost(host)) {
        throw new TypeError("Saisissez un nom d’hôte PBX valide, sans protocole ni secret.");
      }
      state.config.pbxHost = host;
      state.config.sipPort = Number(data.get("sipPort"));
      state.config.sipTransport = data.get("sipTransport");
    });
  }
  if (form.id === "audio-upload-form") {
    event.preventDefault();
    void uploadAudioFile(form);
  }
  if (form.id === "audio-assign-form") {
    attempt("Associations audio enregistrées.", () => {
      for (const { slot } of promptSlots(state.config)) {
        assignAudioPrompt(state, audioLanguage, slot, data.get(slot) || null);
      }
      if (data.has("__language-menu")) assignLanguageMenuPrompt(state, data.get("__language-menu") || null);
    });
  }
  if (form.id === "callback-form") {
    event.preventDefault();
    const phone = data.get("phone");
    if (!validatePhone(phone)) {
      document.querySelector("#callback-phone-error").textContent =
        "Entrez 8 chiffres, avec +223 en option.";
      return;
    }
    const submit = form.querySelector("[type=submit]");
    const option = simulator.callbackKey ?? "3";
    if (!canDo("callbacks:create")) {
      recordSimulatorOutcome({ option, outcome: "rappel_demande" });
      finishSimulation("Test terminé. Votre rôle est en lecture seule : la demande n’a pas été enregistrée.");
      return;
    }
    submit.disabled = true;
    api.post(`/api/orgs/${organizationId}/callbacks`, { phone, reason: data.get("reason") })
      .then(({ callback }) => {
        state.callbacks.unshift(callback);
        simulator.pendingOutcome = { option, outcome: "rappel_demande" };
        finishSimulation("Votre demande de rappel est enregistrée. Elle apparaît dans « Demandes de rappel » pour les agents de la structure.");
      })
      .catch((error) => {
        if (submit.isConnected) submit.disabled = false;
        showToast(error.message, "error");
      });
  }
}

function handleChange(event) {
  const target = event.target;
  if (target.matches("#users-scope, #audit-scope, [data-user-role], [data-template-org]")) return void adminPages.handleChange(target);
  if (target.matches("#endpoint-form [name=type]")) {
    document.querySelector(".analog-fields")?.classList.toggle("hidden", target.value !== "analog");
  }
  if (target.matches("[data-option-action]")) syncMenuAction(target);
  if (target.matches("[data-callback-assign]")) return void callbacksPage.handleChange(target);
  if (target.matches("#report-period")) {
    reportDays = Number(target.value);
    render();
    pageContent.querySelector("#report-period")?.focus();
  }
  if (target.matches("#import-file")) void readImportFile(target);
}

function handleKeydown(event) {
  const dialog = overlayRoot.querySelector("[role=dialog]");
  if (event.key === "Escape" && dialog) {
    event.preventDefault();
    if (simulator) closeSimulator(true);
    else hideOverlay();
    return;
  }
  if (event.key === "Tab" && dialog) {
    trapFocus(event, dialog);
    return;
  }
  if (!simulator || !["menu", "language", "survey"].includes(simulator.screen)) return;
  if (/^[\d*#]$/.test(event.key)) {
    event.preventDefault();
    keyFeedback(event.key);
    pressKey(event.key);
  }
}

function trapFocus(event, dialog) {
  const focusable = [...dialog.querySelectorAll(FOCUSABLE)].filter((element) => element.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!dialog.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/** Ouvre une fenêtre modale, mémorise l’élément qui avait le focus et place le focus dans la fenêtre. */
function showOverlay(html, focusSelector) {
  if (!overlayRoot.innerHTML) {
    overlayReturnFocus = document.activeElement;
    const action = overlayReturnFocus?.dataset?.action;
    overlayReturnSelector = action ? `[data-action="${action}"]` : null;
  }
  overlayRoot.innerHTML = html;
  const dialog = overlayRoot.querySelector("[role=dialog]");
  const target = (focusSelector && overlayRoot.querySelector(focusSelector)) ||
    dialog?.querySelector(FOCUSABLE);
  target?.focus();
}

/** Ferme la fenêtre et rend le focus à l’élément d’origine (ou à son équivalent après un nouveau rendu). */
function hideOverlay() {
  overlayRoot.innerHTML = "";
  let target = overlayReturnFocus?.isConnected ? overlayReturnFocus : null;
  if (!target && overlayReturnSelector) target = pageContent.querySelector(overlayReturnSelector);
  if (!target) {
    target = pageContent.querySelector("h1");
    target?.setAttribute("tabindex", "-1");
  }
  target?.focus();
  overlayReturnFocus = null;
  overlayReturnSelector = null;
}

/* ------------------------------------------------------------------ */
/* Simulateur d'appel                                                  */
/* ------------------------------------------------------------------ */

function startSimulator() {
  const status = openingStatus(state.config, new Date());
  simulator = {
    screen: null,
    lang: "fr",
    level: null,
    invalid: 0,
    noInput: 0,
    pendingOutcome: null,
    recorded: false,
    callbackKey: null,
    closedMode: !status.open,
    status,
    startedAt: Date.now(),
    timeoutId: null,
    tickId: setInterval(updateDuration, 1000),
    token: 0,
  };
  showSimulatorHome();
}

function showSimulatorHome() {
  if (!simulator) return;
  if (simulator.closedMode) showClosedScreen();
  else if (simulator.screen === null) showOpening();
  else showMenu(simulator.level);
}

/** Début de l'appel pendant les horaires : choix de la langue s'il y en a plusieurs, sinon menu. */
function showOpening() {
  if (state.config.languages.length > 1) showLanguageScreen();
  else showMenu(null);
}

function elapsedLabel() {
  const seconds = Math.floor((Date.now() - (simulator?.startedAt ?? Date.now())) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function updateDuration() {
  const element = overlayRoot.querySelector("#sim-duration");
  if (element && simulator) element.textContent = elapsedLabel();
}

/**
 * Affiche un écran du simulateur dans le téléphone. Le téléphone (clavier, durée, voix) reste en place :
 * seul l'écran change, avec un glissement vers l'avant ou vers l'arrière.
 */
function simFrame({ label, body, result = true, focus }) {
  const direction = simulator?.direction ?? "forward";
  if (simulator) simulator.direction = "forward";
  const screen = `<div class="phone-screen-inner ${result ? "is-result" : "is-menu"} slide-${reducedMotion() ? "none" : direction}"><div class="phone-label"><span class="sim-live-dot" aria-hidden="true"></span><span>${label}</span></div>${body}</div>`;
  const phone = overlayRoot.querySelector(".phone");
  if (phone) {
    phone.querySelector(".phone-screen").innerHTML = screen;
    const target = (focus && phone.querySelector(focus)) || phone.querySelector(".phone-screen button, .phone-screen input") || phone.querySelector(".phone-key");
    target?.focus({ preventScroll: true });
    return;
  }
  showOverlay(`<div class="modal-backdrop sim-backdrop" data-action="sim-close"><section class="sim-modal phone" role="dialog" aria-modal="true" aria-labelledby="sim-title">
    <div class="phone-status"><span class="phone-duration" aria-label="Durée de l’appel"><span id="sim-duration">${elapsedLabel()}</span></span><span class="phone-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><button class="sim-voice-toggle" data-action="sim-voice" aria-pressed="${simVoice}" title="${simVoice ? "Couper le son" : "Activer le son"}">${simVoice ? "Son activé" : "Son coupé"}</button></div>
    <div class="phone-screen">${screen}</div>
    <div class="phone-keypad" role="group" aria-label="Clavier du téléphone">${KEYPAD.map(([key, letters]) => `<button class="phone-key" data-action="sim-key" data-key="${key}" aria-label="Touche ${key === "*" ? "étoile" : key === "#" ? "dièse" : key}"><b>${key}</b><small>${letters}</small></button>`).join("")}</div>
    <div class="phone-bottom"><button class="phone-hangup" data-action="sim-close" aria-label="Raccrocher et terminer le test"><span aria-hidden="true">✆</span></button><span class="phone-hint">Raccrocher</span></div>
  </section></div>`, focus);
}

/** Retour visuel et sonore d'une touche (tonalité DTMF si le son est activé). */
function keyFeedback(key) {
  if (simVoice) playDtmf(key);
  const button = overlayRoot.querySelector(`.phone-key[data-key="${CSS.escape(key)}"]`);
  if (!button) return;
  button.classList.remove("pressed");
  void button.offsetWidth;
  button.classList.add("pressed");
}

/** Lecteur de l'annonce de l'écran courant (marqué pour être joué automatiquement). */
function simPrompt(assetId, label) {
  if (!assetId) return "";
  const asset = state.audioAssets.find((item) => item.id === assetId);
  if (!asset) return "";
  const player = `<audio controls preload="auto" data-sim-prompt src="${audioUrl(assetId)}" aria-label="${escapeAttr(label)}"></audio>`;
  return `<div class="sim-audio-prompt"><span>${escapeHtml(label)} · ${escapeHtml(asset.fileName)}</span>${player}</div>`;
}

function missingLanguageNote(assetId) {
  if (simulator.lang === "fr" || assetId) return "";
  return `<p class="sim-language-note">Annonce en ${escapeHtml(languageLabel(simulator.lang))} non enregistrée : texte affiché en français.</p>`;
}

function stopAnnouncement() {
  if (simulator) simulator.token += 1;
  overlayRoot.querySelector(".phone")?.classList.remove("speaking");
  stopSpeaking();
  overlayRoot.querySelectorAll("audio").forEach((audio) => audio.pause());
}

/**
 * Joue l'annonce de l'écran : fichier audio associé s'il existe, sinon synthèse vocale en français.
 * `onDone` est appelé à la fin (ou tout de suite si la voix est coupée), pour démarrer le délai de saisie.
 */
function announce(text, onDone = () => {}) {
  stopAnnouncement();
  const token = simulator.token;
  const phone = overlayRoot.querySelector(".phone");
  const done = () => {
    if (!simulator || simulator.token !== token) return;
    phone?.classList.remove("speaking");
    onDone();
  };
  if (!simVoice) return done();
  phone?.classList.add("speaking");
  const audio = overlayRoot.querySelector("audio[data-sim-prompt]");
  if (audio) {
    audio.addEventListener("ended", done, { once: true });
    audio.play().catch(() => (simulator.lang === "fr" ? speak(text, done) : done()));
    return;
  }
  if (simulator.lang === "fr") speak(text, done);
  else done();
}

function armTimeout() {
  clearTimeout(simulator?.timeoutId);
  if (!simulator || !["menu", "language", "survey"].includes(simulator.screen)) return;
  simulator.timeoutId = setTimeout(handleNoInput, state.config.menuTimeoutSeconds * 1000);
}

function toggleSimulatorVoice() {
  simVoice = !simVoice;
  const button = overlayRoot.querySelector("[data-action=sim-voice]");
  if (button) {
    button.setAttribute("aria-pressed", String(simVoice));
    button.textContent = simVoice ? "Son activé" : "Son coupé";
    button.title = simVoice ? "Couper le son" : "Activer le son";
  }
  if (!simVoice) {
    stopAnnouncement();
    armTimeout();
  }
}

function showLanguageScreen() {
  simulator.screen = "language";
  const languages = state.config.languages;
  const text = languages.map((code, index) => `Pour le ${languageLabel(code).split(" ")[0].toLowerCase()}, tapez ${index + 1}.`).join(" ");
  simFrame({
    label: "Choix de la langue",
    result: false,
    focus: ".sim-option",
    body: `<div class="sim-body"><h2 id="sim-title">${escapeHtml(state.config.organization)}</h2>${simPrompt(state.config.languageMenuPrompt, "Choix de la langue")}<p class="sim-prompt">Choisissez votre langue :</p><div class="sim-options">${languages.map((code, index) => `<button class="sim-option" data-action="sim-key" data-key="${index + 1}"><span class="keycap">${index + 1}</span><span>${escapeHtml(languageLabel(code))}</span><span class="option-chevron">›</span></button>`).join("")}</div><p class="sim-hint">Sans choix, le français est utilisé.</p></div>`,
  });
  announce(text, armTimeout);
}

function menuSpeech(level) {
  const options = menuOptions(state.config, level);
  const choices = options.map((option) => `Pour ${option.label}, tapez ${option.key}.`).join(" ");
  if (level === null) {
    const agent = /tapez 0/i.test(state.config.greeting) ? "" : " Pour parler à un agent, tapez 0.";
    return `${state.config.greeting} ${choices}${agent}`;
  }
  const parent = findOption(state.config, level);
  return `${parent?.label ?? ""}. ${choices} Pour revenir au menu précédent, tapez dièse. Pour réécouter, tapez étoile.`;
}

function showMenu(level, notice = "") {
  if (!simulator) return;
  simulator.screen = "menu";
  simulator.level = level;
  const options = menuOptions(state.config, level);
  const parent = level === null ? null : findOption(state.config, level);
  const slot = level ?? "greeting";
  const assetId = promptAssetId(state.config, simulator.lang, slot);
  simFrame({
    label: level === null ? "Appel en cours" : `Sous-menu ${level}`,
    result: false,
    focus: ".sim-option",
    body: `<div class="sim-body">${simulator.lang !== "fr" ? `<p class="sim-language">${escapeHtml(languageLabel(simulator.lang))}</p>` : ""}<h2 id="sim-title">${escapeHtml(level === null ? state.config.organization : parent.label)}</h2>${level === null ? `<p class="sim-greeting">« ${escapeHtml(state.config.greeting)} »</p>` : ""}${simPrompt(assetId, level === null ? "Annonce d’accueil" : `Annonce du sous-menu ${level}`)}${missingLanguageNote(assetId)}<p class="sim-prompt ${notice ? "error-text" : ""}">${escapeHtml(notice || "Choisissez une option pour continuer :")}</p><div class="sim-options">${options.map((option) => `<button class="sim-option" data-action="sim-key" data-key="${option.key}"><span class="keycap">${option.key}</span><span>${escapeHtml(option.label)}${option.action === "sousmenu" ? " <small>· sous-menu</small>" : ""}</span><span class="option-chevron">›</span></button>`).join("")}<button class="sim-option agent-option" data-action="sim-key" data-key="0"><span class="keycap agent-key">0</span><span>Parler à un agent</span><span class="option-chevron">›</span></button></div><div class="sim-extra-keys"><button class="small-action" data-action="sim-key" data-key="*">* Réécouter</button>${level === null ? "" : `<button class="small-action" data-action="sim-key" data-key="#"># Menu précédent</button>`}</div><p class="sim-hint">Clavier : touches 0-9, * et # · Délai de saisie : ${state.config.menuTimeoutSeconds} s · Aucun appel réel.</p></div>`,
  });
  announce(notice ? `${notice} ${menuSpeech(level)}` : menuSpeech(level), armTimeout);
}

function pressKey(key) {
  if (!simulator) return;
  if (simulator.screen === "language") return chooseLanguage(key);
  if (simulator.screen === "survey") return rateCall(key);
  if (simulator.screen !== "menu") return;
  clearTimeout(simulator.timeoutId);
  const level = simulator.level;
  if (key === "*") return showMenu(level);
  if (key === "#") {
    simulator.direction = "back";
    return showMenu(null);
  }
  if (key === "0") return showTransfer(null, "0");
  const option = menuOptions(state.config, level).find((item) => item.key === key);
  if (!option) return handleInvalidKey();
  simulator.invalid = 0;
  simulator.noInput = 0;
  const path = level === null ? key : `${level}.${key}`;
  if (option.action === "sousmenu") showMenu(key);
  else if (option.action === "information") showInformation(option, path);
  else if (option.action === "transfert") showTransfer(option, path);
  else if (option.action === "rappel") showCallbackForm(path);
}

function chooseLanguage(key) {
  clearTimeout(simulator.timeoutId);
  const code = state.config.languages[Number(key) - 1];
  if (!code) return;
  simulator.lang = code;
  showMenu(null);
}

function hoursSentence() {
  return `Le service est ouvert du lundi au vendredi, de ${spokenTime(state.config.openingTime)} à ${spokenTime(state.config.closingTime)}.`;
}

function showInformation(option, path) {
  simulator.pendingOutcome = { option: path, outcome: outcomeForAction("information") };
  simulator.screen = "info";
  const message = option.message || hoursSentence();
  const assetId = promptAssetId(state.config, simulator.lang, path);
  simFrame({
    label: `Option ${path} : information`,
    focus: "[data-action=sim-back]",
    body: `<div class="result-content"><span class="result-icon info-result">i</span><h2 id="sim-title">${escapeHtml(option.label)}</h2><p>${escapeHtml(message)}</p>${simPrompt(assetId, `Annonce de l’option ${path}`)}${missingLanguageNote(assetId)}<div class="sim-callout">Message de démonstration · À faire confirmer par l’organisation.</div><div class="sim-actions"><button class="button button-primary" data-action="sim-end">${endCallLabel()}</button><button class="button button-secondary" data-action="sim-back">Retour au menu</button></div></div>`,
  });
  announce(message);
}

function showTransfer(option, path) {
  simulator.pendingOutcome = { option: path, outcome: outcomeForAction("transfert") };
  simulator.screen = "transfer";
  const destination = option ? option.destination : "un agent";
  const assetId = option ? promptAssetId(state.config, simulator.lang, path) : null;
  simFrame({
    label: "Transfert simulé",
    focus: "[data-action=sim-back]",
    body: `<div class="result-content"><span class="result-icon transfer-result">⇢</span><h2 id="sim-title">${option ? escapeHtml(option.label) : "Option agent"}</h2><p>Dans un déploiement réel, cet appel serait dirigé vers <strong>${escapeHtml(destination)}</strong>.</p>${option ? simPrompt(assetId, `Annonce de l’option ${path}`) : ""}<div class="sim-callout">Aucun poste ou numéro téléphonique n’est configuré. Le transfert n’a pas lieu.</div><div class="sim-actions"><button class="button button-primary" data-action="sim-end">${endCallLabel()}</button><button class="button button-secondary" data-action="sim-back">Retour au menu</button></div></div>`,
  });
  announce(`Veuillez patienter, nous transférons votre appel vers ${destination}.`);
}

function showCallbackForm(path) {
  simulator.screen = "callback";
  simulator.callbackKey = path;
  const assetId = promptAssetId(state.config, simulator.lang, path);
  simFrame({
    label: `Option ${escapeHtml(path)} : rappel`,
    focus: "#callback-phone",
    body: `<div class="result-content callback-form-content"><span class="result-icon callback-result">↗</span><h2 id="sim-title">Être rappelé</h2><p>Seules les informations nécessaires au rappel sont demandées. N’indiquez aucun détail sensible.</p>${simPrompt(assetId, `Annonce de l’option ${path}`)}<form id="callback-form" class="form-stack"><label>Numéro de téléphone<input id="callback-phone" name="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="70 12 34 56" required aria-describedby="callback-phone-error"><span id="callback-phone-error" class="field-error" aria-live="polite"></span></label><label>Motif général<select name="reason" required><option value="information">Demande d’information</option><option value="rendez-vous">Rendez-vous</option><option value="autre">Autre demande</option></select></label><p class="consent-note">En demandant ce rappel, vous acceptez que ce numéro soit utilisé uniquement pour vous recontacter au sujet de cette demande.</p><button class="button button-primary" type="submit">Confirmer ma demande</button></form><button class="text-button back-menu" data-action="sim-back">← Retour</button></div>`,
  });
  announce("Pour être rappelé, saisissez votre numéro de téléphone à huit chiffres.");
}

/** Écran affiché hors des horaires ou un jour férié : annonce de fermeture et, si configuré, demande de rappel. */
function showClosedScreen() {
  simulator.screen = "closed";
  simulator.pendingOutcome = { option: "aucune", outcome: "hors_horaires" };
  const callbackService = state.config.services.find((service) => service.action === "rappel");
  const reason = simulator.status.holiday
    ? `Aujourd’hui est un jour férié (${simulator.status.holiday}).`
    : "Nos services sont actuellement fermés.";
  const text = `${reason} ${hoursSentence()}${callbackService ? ` Pour être rappelé, tapez ${callbackService.key}.` : ""}`;
  simFrame({
    label: simulator.status.holiday ? "Jour férié" : "Hors horaires",
    body: `<div class="result-content"><span class="result-icon transfer-result">◷</span><h2 id="sim-title">Service fermé</h2><p>${escapeHtml(reason)} ${escapeHtml(state.config.organization)} est ouvert du lundi au vendredi, de ${escapeHtml(state.config.openingTime)} à ${escapeHtml(state.config.closingTime)}.</p>${simPrompt(promptAssetId(state.config, "fr", "closed"), "Annonce de fermeture")}<div class="sim-callout">L’heure actuelle est hors des horaires configurés. Le menu n’est pas proposé à l’appelant.</div>${callbackService ? `<button class="button button-primary" data-action="sim-closed-callback" data-key="${callbackService.key}">Demander un rappel</button>` : ""}<button class="text-button back-menu" data-action="sim-open-anyway">Tester le menu comme pendant les horaires →</button></div>`,
  });
  announce(text);
}

function handleInvalidKey() {
  simulator.invalid += 1;
  if (simulator.invalid >= 2) return showAgentFallback("Option non reconnue à deux reprises.");
  showMenu(simulator.level, "Option non reconnue. Réessayez, ou tapez 0 pour un agent.");
}

function handleNoInput() {
  if (!simulator) return;
  if (simulator.screen === "language") {
    simulator.lang = "fr";
    return showMenu(null);
  }
  if (simulator.screen === "survey") return finishCall(null);
  if (simulator.screen !== "menu") return;
  simulator.noInput += 1;
  if (simulator.noInput >= 2) return showAgentFallback("Aucun choix reçu à deux reprises.");
  showMenu(simulator.level, "Nous n’avons pas reçu votre choix.");
}

function showAgentFallback(reason) {
  simulator.invalid = 0;
  simulator.noInput = 0;
  simulator.pendingOutcome = { option: "invalide", outcome: "transfert_simule" };
  simulator.screen = "invalid";
  simFrame({
    label: "Aucun choix reçu",
    focus: "[data-action=sim-back]",
    body: `<div class="result-content"><span class="result-icon transfer-result">⇢</span><h2 id="sim-title">Besoin d’aide ?</h2><p>${escapeHtml(reason)} Dans un déploiement réel, l’appel serait proposé à un agent.</p><div class="sim-callout">Transfert humain simulé · aucun appel réel n’est effectué.</div><div class="sim-actions"><button class="button button-primary" data-action="sim-end">${endCallLabel()}</button><button class="button button-secondary" data-action="sim-back">Retour au menu</button></div></div>`,
  });
  announce("Nous allons vous mettre en relation avec un agent.");
}

function finishSimulation(message) {
  simulator.screen = "done";
  simFrame({
    label: "Demande enregistrée",
    body: `<div class="result-content"><span class="result-icon info-result">✓</span><h2 id="sim-title">Merci</h2><p>${escapeHtml(message)}</p><div class="sim-callout">Aucune ligne n’est raccordée : l’usager ne sera pas réellement rappelé par le simulateur.</div><button class="button button-primary" data-action="sim-end">${endCallLabel()}</button></div>`,
  });
  announce("Merci, votre demande de rappel est enregistrée.");
}

/* ---- Enquête de satisfaction en fin d'appel ---- */

function surveyOffered() {
  return Boolean(state.config.survey.enabled && simulator?.pendingOutcome && SURVEY_OUTCOMES.includes(simulator.pendingOutcome.outcome) && !simulator.recorded);
}

function endCallLabel() {
  return state.config.survey.enabled ? "Terminer l’appel" : "Raccrocher";
}

/** Fin d'appel demandée par l'appelant : enquête si elle est proposée, sinon raccroché. */
function endCall() {
  if (!simulator) return;
  if (surveyOffered()) showSurvey();
  else closeSimulator(false);
}

function showSurvey(notice = "") {
  simulator.screen = "survey";
  const question = state.config.survey.question;
  simFrame({
    label: "Enquête de satisfaction",
    result: false,
    focus: ".rating-key",
    body: `<div class="sim-body survey-body"><h2 id="sim-title">Votre avis</h2><p class="sim-greeting">« ${escapeHtml(question)} »</p>${notice ? `<p class="sim-prompt error-text">${escapeHtml(notice)}</p>` : ""}<div class="rating-keys" role="group" aria-label="Note de 1 à 5">${[1, 2, 3, 4, 5].map((note) => `<button class="rating-key" data-action="sim-key" data-key="${note}" aria-label="Note ${note} sur 5"><b>${note}</b><small>${["Pas satisfait", "Peu satisfait", "Moyen", "Satisfait", "Très satisfait"][note - 1]}</small></button>`).join("")}</div><button class="text-button back-menu" data-action="sim-key" data-key="#"># Passer sans noter</button><p class="sim-hint">Clavier : touches 1 à 5, ou # pour passer · Délai : ${state.config.menuTimeoutSeconds} s.</p></div>`,
  });
  announce(notice ? `${notice} ${question}` : `${question} Pour passer, tapez dièse.`, armTimeout);
}

function rateCall(key) {
  clearTimeout(simulator.timeoutId);
  if (key === "#") return finishCall(null);
  const note = Number(key);
  if (!Number.isInteger(note) || note < 1 || note > 5) return showSurvey("Tapez une note entre 1 et 5.");
  finishCall(note);
}

function finishCall(note) {
  if (note) simulator.pendingOutcome.satisfaction = note;
  recordSimulatorOutcome(simulator.pendingOutcome);
  simulator.screen = "done";
  simFrame({
    label: "Appel terminé",
    body: `<div class="result-content"><span class="result-icon info-result">${note ? "★" : "✓"}</span><h2 id="sim-title">Merci de votre appel</h2><p>${note ? `Note enregistrée : ${note} sur 5. Elle apparaît dans les rapports, sans aucun lien avec le numéro de l’appelant.` : "Appel terminé sans note."}</p><button class="button button-primary" data-action="sim-close">Raccrocher</button></div>`,
  });
  announce(note ? "Merci pour votre note. Au revoir." : "Merci de votre appel. Au revoir.");
}

function closeSimulator(recordAbandon) {
  if (simulator) {
    clearTimeout(simulator.timeoutId);
    clearInterval(simulator.tickId);
    stopAnnouncement();
  }
  if (simulator?.pendingOutcome) {
    recordSimulatorOutcome(simulator.pendingOutcome);
  } else if (recordAbandon && ["menu", "language"].includes(simulator?.screen) && !simulator.recorded) {
    recordSimulatorOutcome({ option: "invalide", outcome: "abandon" });
  }
  simulator = null;
  overlayRoot.innerHTML = "";
  render();
  hideOverlay();
}

/** Enregistre l'issue de l'appel simulé (une seule fois par appel) sur le serveur. */
function recordSimulatorOutcome(outcome) {
  if (!simulator || simulator.recorded) return;
  simulator.recorded = true;
  simulator.pendingOutcome = null;
  if (!canDo("calls:write")) return;
  recordCall(state, outcome);
  const target = organizationId;
  api.post(`/api/orgs/${target}/calls`, outcome).catch((error) => showToast(`Appel non enregistré : ${error.message}`, "error"));
}

function confirmClearData() {
  showOverlay(`<div class="modal-backdrop" data-action="cancel-clear"><section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><button class="modal-close" data-action="cancel-clear" aria-label="Fermer">×</button><span class="result-icon danger-result" aria-hidden="true">!</span><h2 id="confirm-title">Effacer les statistiques et les rappels ?</h2><p>Les appels simulés et toutes les demandes de rappel de « ${escapeHtml(currentOrganization?.name ?? "")} » seront supprimés définitivement, pour tous les comptes de la structure. Le parcours, l’audio et les comptes sont conservés.</p><div class="confirm-actions"><button class="button button-secondary" data-action="cancel-clear">Annuler</button><button class="button button-danger" data-action="confirm-clear">Effacer</button></div></section></div>`, ".confirm-actions .button-secondary");
}

async function clearAllData() {
  try {
    await api.delete(`/api/orgs/${organizationId}/activity`);
    state.calls = [];
    state.callbacks = [];
    overlayRoot.innerHTML = "";
    render();
    hideOverlay();
    showToast("Statistiques et rappels effacés.");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function showAbout() {
  showOverlay(`<div class="modal-backdrop" data-action="dismiss-about"><section class="confirm-modal about-modal" role="dialog" aria-modal="true" aria-labelledby="about-title"><button class="modal-close" data-action="dismiss-about" aria-label="Fermer">×</button>${LOGO_MARK.replace("brand-logo", "brand-logo about-mark")}<h2 id="about-title">Jaabi</h2><p>L’accueil vocal interactif pour les administrations maliennes : menu à touches, sous-menus, langues, annonces audio, demandes de rappel et rapports, par structure.</p><ul><li>Aucune ligne téléphonique n’est raccordée : les appels sont simulés.</li><li>Pas de diagnostic médical, de paiement ni de collecte sensible dans le menu.</li><li>Numéros de rappel chiffrés sur le serveur, conservés 30 jours au plus.</li><li>Chaque action sensible est inscrite au journal d’activité.</li></ul><button class="button button-primary" data-action="dismiss-about">Compris</button></section></div>`, ".about-modal .button-primary");
}

async function uploadAudioFile(formElement) {
  if (uploadInProgress) return;
  const file = new FormData(formElement).get("audioFile");
  if (!(file instanceof File) || !file.size) {
    showToast("Choisissez un fichier audio avant de téléverser.", "error");
    return;
  }
  if (state.audioAssets.length >= MAX_AUDIO_FILES) {
    showToast("La bibliothèque est limitée à 100 fichiers audio.", "error");
    return;
  }
  const submitButton = formElement.querySelector("[type=submit]");
  uploadInProgress = true;
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.classList.add("is-loading");
  }
  try {
    const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    validateAudioFile(file, header);
    const { asset } = await api.upload(`/api/orgs/${organizationId}/audio`, file, file.name);
    addAudioAsset(state, asset);
    formElement.reset();
    render();
    showToast("Message audio ajouté à la bibliothèque de la structure.");
  } catch (error) {
    if (!(error instanceof TypeError) && !(error instanceof ApiError)) console.error("Téléversement impossible.", error);
    showToast(error.message, "error");
  } finally {
    uploadInProgress = false;
    if (submitButton?.isConnected) {
      submitButton.disabled = false;
      submitButton.classList.remove("is-loading");
    }
  }
}

async function deleteAudioAssetFromLibrary(id) {
  const asset = state.audioAssets.find((item) => item.id === id);
  if (!asset || !window.confirm(`Supprimer « ${asset.fileName} » et ses associations ?`)) return;
  try {
    await api.delete(`/api/orgs/${organizationId}/audio/${id}`);
    removeAudioAsset(state, id);
    render();
    showToast("Fichier audio supprimé et associations retirées.");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function audioUrl(id) {
  return `/api/orgs/${encodeURIComponent(organizationId)}/audio/${encodeURIComponent(id)}`;
}

function audioPlayerFor(assetId, label) {
  if (!assetId) return "";
  const asset = state.audioAssets.find((item) => item.id === assetId);
  if (!asset) return "";
  return `<div class="sim-audio-prompt"><span>${escapeHtml(asset.fileName)}</span><audio controls preload="none" src="${audioUrl(assetId)}" aria-label="${escapeAttr(label)}"></audio></div>`;
}

/* ------------------------------------------------------------------ */
/* Import de configuration                                             */
/* ------------------------------------------------------------------ */

async function readImportFile(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) return showToast("Le fichier dépasse 1 Mo.", "error");
  try {
    const data = JSON.parse(await file.text());
    if (!["svi-mali-configuration-v1", "svi-mali-configuration-v2"].includes(data?.format)) {
      throw new TypeError("Ce fichier n’est pas un export de configuration Jaabi.");
    }
    pendingImport = data;
    const optionsCount = Array.isArray(data.menu) ? data.menu.length : 0;
    const endpointsCount = Array.isArray(data.endpoints) ? data.endpoints.length : 0;
    showOverlay(`<div class="modal-backdrop" data-action="cancel-import"><section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="import-title"><button class="modal-close" data-action="cancel-import" aria-label="Fermer">×</button><span class="result-icon info-result" aria-hidden="true">↥</span><h2 id="import-title">Importer cette configuration ?</h2><p><strong>${escapeHtml(String(data.organization ?? "Organisation sans nom").slice(0, 80))}</strong> : ${optionsCount ? `${optionsCount} options de menu` : "sans menu (export v1)"}, ${endpointsCount} extension(s).</p><p>Le parcours, les horaires, les langues, les jours fériés, le profil SIP et les extensions de « ${escapeHtml(currentOrganization?.name ?? "")} » seront remplacés. Les rappels, statistiques et fichiers audio sont conservés.</p><div class="confirm-actions"><button class="button button-secondary" data-action="cancel-import">Annuler</button><button class="button button-primary" data-action="confirm-import">Importer</button></div></section></div>`, ".confirm-actions .button-secondary");
  } catch (error) {
    showToast(error instanceof SyntaxError ? "Fichier JSON illisible." : error.message, "error");
  }
}

function confirmImport() {
  if (!pendingImport) return hideOverlay();
  try {
    const warnings = importConfiguration(state, pendingImport);
    pendingImport = null;
    saveState();
    overlayRoot.innerHTML = "";
    render();
    hideOverlay();
    showToast(warnings.length ? `Configuration importée. ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} avertissement(s))` : ""}` : "Configuration importée.", warnings.length ? "error" : "success");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function downloadText(text, fileName, type = "text/plain") {
  downloadBlob(text, fileName, `${type};charset=utf-8`);
}

function downloadJson(value, fileName) {
  downloadBlob(`${JSON.stringify(value, null, 2)}\n`, fileName, "application/json");
}

function maskPhone(phone) {
  return phone.replace(/\d(?=\d{2})/g, "•");
}


