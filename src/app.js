import {
  AUDIO_PROMPT_KEYS,
  DEFAULT_CONFIG,
  MAX_AUDIO_FILES,
  STORAGE_KEY,
  addAudioAsset,
  addCallback,
  addEndpoint,
  assignAudioPrompt,
  buildConfigurationExport,
  buildEndpointExport,
  createInitialState,
  getMetrics,
  isOpenAt,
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
  validatePbxHost,
  validatePhone,
} from "./domain.js";
import {
  clearAudioFiles,
  deleteAudioFile,
  getAudioFile,
  listAudioFileIds,
  saveAudioFile,
} from "./audio-store.js";

const ACTION_LABELS = {
  information: "Diffuser une information",
  transfert: "Transférer (simulé)",
  rappel: "Proposer un rappel",
};
const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), audio[controls], [tabindex]:not([tabindex='-1'])";

const pageContent = document.querySelector("#page-content");
const overlayRoot = document.querySelector("#overlay-root");
const breadcrumb = document.querySelector("#breadcrumb-current");
const titles = {
  accueil: "Vue d’ensemble",
  parcours: "Parcours vocal",
  extensions: "Extensions & postes",
  audio: "Messages audio",
  architecture: "Architecture téléphonique",
  rappels: "Demandes de rappel",
  rapports: "Rapports",
  reglages: "Réglages",
};

let stateLoadedFromStorage = false;
let state = loadState();
let activePage = "accueil";
let simulator = null;
let selectedArchitecture = "local-fxo";
let editingEndpointId = null;
let audioBlobs = new Map();
let audioObjectUrls = [];
let audioFilesReady = false;
let uploadInProgress = false;
let overlayReturnFocus = null;
let overlayReturnSelector = null;
let toastTimer;

document.querySelector("#current-year").textContent = new Date().getFullYear();
document.querySelectorAll(".nav-link").forEach((button) => {
  button.addEventListener("click", () => navigate(button.dataset.page));
});
document.querySelector(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  navigate("accueil");
});
document.querySelector("#help-button").addEventListener("click", showAbout);
document.addEventListener("click", handleClick, true);
document.addEventListener("submit", handleSubmit);
document.addEventListener("change", handleChange);
document.addEventListener("keydown", handleKeydown);

render();
void restoreAudioFiles();

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    const loaded = normalizeState(saved ? JSON.parse(saved) : createInitialState());
    stateLoadedFromStorage = Boolean(saved);
    return loaded;
  } catch (error) {
    console.error("Impossible de lire les données de démonstration.", error);
    return createInitialState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (error) {
    console.error("Impossible d’enregistrer les données de démonstration.", error);
    showToast("Enregistrement impossible dans ce navigateur.", "error");
    return false;
  }
}

function navigate(page) {
  if (!titles[page]) return;
  if (simulator) closeSimulator(false);
  activePage = page;
  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle("active", button.dataset.page === page);
  });
  breadcrumb.textContent = titles[page];
  document.title = `${titles[page]} — SVI Mali`;
  render();
}

function render() {
  if (purgeExpired(state)) saveState();
  document.querySelector("#callback-count").textContent =
    state.callbacks.filter((item) => item.status === "pending").length;
  const views = {
    accueil: renderHome,
    parcours: renderFlow,
    extensions: renderEndpoints,
    audio: renderAudioLibrary,
    architecture: renderArchitecture,
    rappels: renderCallbacks,
    rapports: renderReports,
    reglages: renderSettings,
  };
  revokeAudioObjectUrls();
  pageContent.innerHTML = views[activePage]();
  applyBarSizes(pageContent);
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
    <section class="page-heading"><div><p class="eyebrow">COMPTES ET POSTES</p><h1>Extensions &amp; postes</h1><p class="muted">Préparez les profils des softphones et documentez les postes analogiques raccordés derrière une passerelle.</p></div><button class="button button-secondary" data-action="export-config">↓ Exporter les paramètres</button></section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Configuration descriptive, sans provisionnement</strong><p>Aucun compte n’est créé sur un PBX et aucun appareil n’est contacté. Un softphone devra être configuré manuellement avec des identifiants créés sur une infrastructure PBX sécurisée. Un téléphone analogique nécessite un port FXS réel derrière sa passerelle.</p></div></div>
    <div class="endpoint-layout">
      <section class="panel endpoint-editor"><div class="panel-heading"><div><h2>${editing ? "Modifier un poste" : "Ajouter un poste ou une extension"}</h2><p>Numéro d’extension interne de 3 à 6 chiffres</p></div>${editing ? `<button class="text-button" data-action="cancel-endpoint-edit">Annuler</button>` : ""}</div>
        <form id="endpoint-form" class="form-stack">
          <div class="endpoint-form-row"><label>Numéro d’extension<input name="extension" inputmode="numeric" pattern="[0-9]{3,6}" minlength="3" maxlength="6" placeholder="2001" required value="${escapeAttr(editing?.extension ?? "")}"></label><label>Nom du poste ou de l’agent<input name="label" maxlength="60" placeholder="Accueil principal" required value="${escapeAttr(editing?.label ?? "")}"></label></div>
          <label>Type de terminal<select name="type" ${editing ? "disabled" : ""}><option value="softphone" ${editing?.type === "softphone" ? "selected" : ""}>Softphone SIP</option><option value="analog" ${editing?.type === "analog" ? "selected" : ""}>Téléphone analogique via passerelle</option></select></label>
          <div class="analog-fields ${editing?.type === "analog" ? "" : "hidden"}"><label>Nom / emplacement de la passerelle FXS<input name="gateway" maxlength="60" placeholder="Passerelle accueil · baie réseau" value="${escapeAttr(editing?.gateway ?? "")}"></label><label>Port FXS de la passerelle<input name="port" maxlength="30" placeholder="FXS 1" value="${escapeAttr(editing?.port ?? "")}"></label><p class="field-hint">Ces champs décrivent un raccordement sur site. L’interface analogique n’est pas pilotée à distance.</p></div>
          <div class="endpoint-form-actions"><span class="field-hint">Pas de mot de passe ni de secret SIP dans le navigateur.</span><button class="button button-primary" type="submit">${editing ? "Enregistrer les modifications" : "Ajouter l’extension"}</button></div>
        </form>
      </section>
      <section class="panel pbx-settings"><div class="panel-heading"><div><h2>Profil PBX de référence</h2><p>Valeurs à reprendre lors d’un paramétrage manuel et sécurisé.</p></div><span class="subtle-badge">Non connecté</span></div>
        <form id="pbx-form" class="form-stack"><label>Serveur ou domaine PBX<input name="pbxHost" maxlength="253" placeholder="pbx.exemple.mali" value="${escapeAttr(state.config.pbxHost)}"><span class="field-hint">Nom d’hôte uniquement, sans protocole ni secret. Laisser vide si le PBX n’est pas encore attribué.</span></label><div class="endpoint-form-row"><label>Port SIP<input name="sipPort" type="number" min="1" max="65535" required value="${state.config.sipPort}"></label><label>Transport<select name="sipTransport"><option value="udp" ${state.config.sipTransport === "udp" ? "selected" : ""}>UDP</option><option value="tcp" ${state.config.sipTransport === "tcp" ? "selected" : ""}>TCP</option><option value="tls" ${state.config.sipTransport === "tls" ? "selected" : ""}>TLS · si pris en charge</option></select></label></div><div class="endpoint-form-actions"><span></span><button class="button button-secondary" type="submit">Enregistrer le profil</button></div></form>
      </section>
    </div>
    <section class="panel endpoint-list-panel"><div class="panel-heading"><div><h2>Extensions configurées <span class="count-chip">${endpoints.length}</span></h2><p>Les profils restent sur cet appareil; les états en ligne ne sont pas mesurés.</p></div></div>${endpoints.length ? `<div class="table-scroll"><table><thead><tr><th>Extension</th><th>Poste</th><th>Terminal</th><th>Raccordement</th><th>État</th><th>Actions</th></tr></thead><tbody>${endpoints.map((endpoint) => `<tr><td class="phone-cell">${escapeHtml(endpoint.extension)}</td><td>${escapeHtml(endpoint.label)}</td><td><span class="endpoint-type ${endpoint.type}">${endpoint.type === "softphone" ? "Softphone SIP" : "Téléphone analogique"}</span></td><td>${endpoint.type === "softphone" ? escapeHtml(state.config.pbxHost || "Serveur PBX à définir") : `${escapeHtml(endpoint.gateway)} · ${escapeHtml(endpoint.port)} (FXS)`}</td><td><span class="callback-status pending">Non provisionné</span></td><td class="table-actions"><button class="small-action" data-action="export-endpoint" data-id="${escapeAttr(endpoint.id)}">Exporter</button><button class="small-action" data-action="edit-endpoint" data-id="${escapeAttr(endpoint.id)}">Modifier</button><button class="delete-action" data-action="delete-endpoint" data-id="${escapeAttr(endpoint.id)}" aria-label="Supprimer l’extension ${escapeAttr(endpoint.extension)}">×</button></td></tr>`).join("")}</tbody></table></div>` : emptyState("Aucune extension", "Ajoutez un profil de softphone ou décrivez un poste analogique raccordé à une passerelle FXS.")}</section>`;
}

function renderAudioLibrary() {
  const prompts = [
    ["greeting", "Accueil principal", "Message d’accueil et instructions du menu"],
    ["1", "Option 1 · Informations", "Annonce associée au premier choix"],
    ["2", "Option 2 · Services", "Annonce associée au deuxième choix"],
    ["3", "Option 3 · Demande de rappel", "Consigne générale de rappel, sans détail sensible"],
    ["closed", "Fermeture / hors horaires", "Annonce à valider par le responsable métier"],
  ];
  const assignmentId = (key) => state.config.audioPrompts[key] ?? "";
  return `
    <section class="page-heading"><div><p class="eyebrow">BIBLIOTHÈQUE DE MESSAGES</p><h1>Messages audio</h1><p class="muted">Téléversez, écoutez et associez vos propres annonces aux étapes du menu vocal.</p></div><button class="button button-secondary" data-action="export-config">↓ Exporter les paramètres</button></section>
    <div class="notice notice-demo"><span class="notice-icon">i</span><div><strong>Fichiers audio locaux et explicites</strong><p>Les messages sont enregistrés dans le stockage local de ce navigateur, jamais dans le dépôt GitHub. Importez uniquement des annonces approuvées et non sensibles. Les enregistrements des appelants restent désactivés et cette application ne capture pas d’appels.</p></div></div>
    <div class="audio-layout"><section class="panel audio-upload-panel"><div class="panel-heading"><div><h2>Ajouter un message</h2><p>WAV, MP3, OGG, AAC, M4A ou WebM · 10 Mo max.</p></div><span class="settings-icon">♫</span></div><form id="audio-upload-form" class="audio-upload-form"><label class="upload-dropzone"><span class="upload-icon">↑</span><strong>Choisir un fichier audio</strong><small>La lecture est disponible avant l’export des paramètres.</small><input type="file" name="audioFile" accept="audio/*,.wav,.mp3,.ogg,.oga,.aac,.m4a,.webm,.weba" required></label><button class="button button-primary" type="submit">Téléverser le message</button><p class="field-hint">Limite : 100 fichiers. Les formats et la durée doivent être vérifiés avant tout déploiement sur un PBX.</p></form></section>
      <section class="panel audio-assign-panel"><div class="panel-heading"><div><h2>Associer aux annonces</h2><p>Choisissez un fichier ou laissez l’annonce sans audio.</p></div></div><form id="audio-assign-form" class="audio-assignment-list">${prompts.map(([key, label, description]) => `<div class="audio-assignment"><span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(description)}</small>${assignedAudioPlayer(key, `Écouter · ${label}`)}</span><label class="sr-only" for="audio-prompt-${key}">Fichier pour ${escapeHtml(label)}</label><select id="audio-prompt-${key}" name="${key}"><option value="">Aucun fichier audio</option>${state.audioAssets.map((asset) => `<option value="${escapeAttr(asset.id)}" ${assignmentId(key) === asset.id ? "selected" : ""}>${escapeHtml(asset.fileName)}</option>`).join("")}</select></div>`).join("")}<div class="endpoint-form-actions"><span></span><button class="button button-primary" type="submit">Enregistrer les associations</button></div></form></section></div>
    <section class="panel audio-library-panel"><div class="panel-heading"><div><h2>Fichiers audio <span class="count-chip">${state.audioAssets.length}</span></h2><p>Stockés uniquement dans ce navigateur · absents de l’export JSON.</p></div></div>${state.audioAssets.length ? `<div class="audio-assets-list">${state.audioAssets.map((asset) => `<article class="audio-asset-row"><span class="audio-asset-icon">♫</span><div class="audio-asset-info"><strong>${escapeHtml(asset.fileName)}</strong><small>${escapeHtml(asset.mimeType)} · ${formatBytes(asset.size)} · ajouté le ${formatDate(asset.uploadedAt)}</small></div>${audioBlobs.has(asset.id) ? `<audio controls preload="none" src="${createAudioObjectUrl(asset.id)}" aria-label="Écouter ${escapeAttr(asset.fileName)}"></audio><a class="audio-download" href="${createAudioObjectUrl(asset.id)}" download="${escapeAttr(asset.fileName)}">Télécharger</a>` : `<span class="audio-missing">Fichier local absent</span>`}<button class="delete-action" data-action="delete-audio" data-id="${escapeAttr(asset.id)}" aria-label="Supprimer le fichier audio ${escapeAttr(asset.fileName)}">×</button></article>`).join("")}</div>` : emptyState("Aucun fichier audio", "Téléversez une annonce approuvée pour l’écouter et l’associer au menu.")}</section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Le SaaS ne diffuse pas ces fichiers dans des appels</strong><p>L’export contient les noms et associations de fichiers, pas leur contenu audio. Le transfert vers le PBX, le codage, la langue, le niveau sonore et la recette téléphonique doivent être traités et testés séparément sur l’infrastructure réelle.</p></div></div>`;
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
    <section class="page-heading"><div><p class="eyebrow">RACCORDEMENT TÉLÉPHONIQUE</p><h1>Une ligne classique n’est pas une ligne IP</h1><p class="muted">L’accès Internet, à lui seul, ne transforme pas une ligne analogique et ne connecte pas un SVI.</p></div><span class="subtle-badge">Choix à valider par site</span></section>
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

function renderHome() {
  const metrics = getMetrics(state);
  const max = Math.max(1, ...metrics.daily.map((day) => day.count));
  const name = escapeHtml(state.config.organization);
  return `
    <section class="page-heading">
      <div><p class="eyebrow">TABLEAU DE BORD</p><h1>Bonjour, équipe 👋</h1><p class="muted">Voici l’activité de votre accueil téléphonique.</p></div>
      <button class="button button-primary" data-action="start-simulation"><span>＋</span> Tester le parcours</button>
    </section>
    <div class="notice notice-demo"><span class="notice-icon">i</span><div><strong>Environnement de démonstration</strong><p>Aucun appel ni transfert téléphonique réel. Les données restent dans ce navigateur et servent uniquement à tester le parcours.</p></div></div>
    <div class="kpi-grid">
      ${metricCard("Appels simulés", metrics.total, `${metrics.today} aujourd’hui`, "↗")}
      ${metricCard("Demandes de rappel", metrics.callbacks, "En attente d’un agent", "◷")}
      ${metricCard("Transferts simulés", metrics.outcomes.transferred, "Vers un service ou un agent", "⇢")}
      ${metricCard("Taux de transfert", `${metrics.transferRate}%`, "Sur les appels simulés", "◉")}
    </div>
    <div class="dashboard-grid">
      <section class="panel activity-panel">
        <div class="panel-heading"><div><h2>Activité des 7 derniers jours</h2><p>Appels de démonstration, sans identifiant d’appelant</p></div><span class="subtle-badge">Agrégé</span></div>
        ${metrics.total ? `<div class="chart" role="img" aria-label="Graphique des appels simulés sur les sept derniers jours">${metrics.daily.map((day) => `<div class="chart-column"><span class="chart-value">${day.count || ""}</span><div class="chart-bar-wrap"><div class="chart-bar" data-bar-height="${Math.max(3, (day.count / max) * 100)}"></div></div><span class="chart-label">${escapeHtml(day.label)}</span></div>`).join("")}</div>` : `<div class="empty-chart"><span class="empty-chart-icon">▥</span><strong>Pas encore d’activité</strong><span>Lancez une simulation pour voir les premiers indicateurs.</span></div>`}
      </section>
      <section class="panel quick-panel">
        <div class="panel-heading"><div><h2>Votre parcours vocal</h2><p>${name} · Français</p></div><span class="status-label"><span class="status-dot"></span>Prêt à tester</span></div>
        <div class="flow-preview"><div class="flow-node"><span class="flow-node-icon">◖</span><span><strong>Message d’accueil</strong><small>${escapeHtml(truncate(state.config.greeting, 73))}</small></span></div><div class="flow-connector"></div><div class="flow-node"><span class="flow-node-icon alt">⌘</span><span><strong>Menu à 3 choix</strong><small>${escapeHtml(truncate(state.config.services.map((service) => service.label).join(", "), 73))}</small></span></div><div class="flow-connector"></div><div class="flow-node"><span class="flow-node-icon warm">↗</span><span><strong>Agent humain</strong><small>Option 0 · Transfert simulé</small></span></div></div>
        <button class="text-button" data-page-link="parcours">Configurer le parcours <span>→</span></button>
      </section>
    </div>
    <div class="bottom-grid">
      <section class="panel"><div class="panel-heading"><div><h2>Demandes de rappel récentes</h2><p>Numéro utilisé uniquement pour le rappel demandé</p></div><button class="text-button" data-page-link="rappels">Tout voir →</button></div>${renderRecentCallbacks()}</section>
      <section class="panel privacy-panel"><div class="privacy-lock">⌑</div><div><h2>Confidentialité intégrée</h2><p>Aucun appelant n’est enregistré. Les annonces approuvées sont importées séparément; les rapports sont agrégés et n’incluent aucun numéro.</p><span class="privacy-tag">ENREGISTREMENT DES APPELS DÉSACTIVÉ</span></div></section>
    </div>`;
}

function renderFlow() {
  return `
    <section class="page-heading"><div><p class="eyebrow">CONCEPTION DU PARCOURS</p><h1>Un accueil simple, un agent toujours accessible</h1><p class="muted">Configurez le message d’accueil et les destinations de démonstration.</p></div><button class="button button-primary" data-action="start-simulation">▷ Lancer une simulation</button></section>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Routage fictif</strong><p>Les transferts affichent une confirmation de test seulement. Aucun numéro, trunk SIP ou agent téléphonique n’est configuré.</p></div></div>
    <div class="flow-layout">
      <section class="panel flow-editor"><div class="panel-heading"><div><h2>Configuration du menu</h2><p>3 choix maximum et une sortie agent dédiée</p></div><span class="subtle-badge">Français</span></div>
        <form id="flow-form" class="form-stack">
          <label>Nom de l’organisation<input name="organization" required maxlength="80" value="${escapeAttr(state.config.organization)}"></label>
          <label>Message d’accueil<textarea name="greeting" required maxlength="240" rows="3">${escapeHtml(state.config.greeting)}</textarea><span class="field-hint">Court et clair · ${state.config.greeting.length}/240 caractères</span></label>
          <div class="service-list">${state.config.services.map((service) => `<div class="service-row"><span class="keycap">${service.key}</span><div class="service-fields"><label>Libellé<input name="label-${service.key}" required maxlength="48" value="${escapeAttr(service.label)}"></label><label>Destination de démonstration<input name="destination-${service.key}" required maxlength="48" value="${escapeAttr(service.destination)}"></label><label>Action à l’appui<select name="action-${service.key}">${Object.entries(ACTION_LABELS).map(([value, text]) => `<option value="${value}" ${service.action === value ? "selected" : ""}>${text}</option>`).join("")}</select></label></div></div>`).join("")}<div class="service-row"><span class="keycap agent-key">0</span><div class="service-fixed"><strong>Parler à un agent</strong><small>Sortie humaine toujours affichée · transfert simulé</small></div><span class="always-on">TOUJOURS ACTIF</span></div></div>
          <div class="form-actions"><span class="field-hint">Aucun contenu sensible ou médical dans le menu.</span><button class="button button-primary" type="submit">Enregistrer le parcours</button></div>
        </form>
      </section>
      <aside class="panel flow-side"><div class="panel-heading"><div><h2>Règles du parcours</h2><p>Garde-fous du MVP</p></div></div><ul class="check-list"><li><span>✓</span>Un seul niveau de menu</li><li><span>✓</span>Option agent disponible par 0</li><li><span>✓</span>Enregistrement des appelants désactivé</li><li><span>✓</span>Motif de rappel non sensible</li><li><span>✓</span>Pas de triage médical</li></ul><div class="mini-hours"><span class="mini-icon">◷</span><div><strong>Horaires annoncés</strong><small>${escapeHtml(state.config.openingTime)} – ${escapeHtml(state.config.closingTime)} · lundi au vendredi</small><button class="text-button" data-page-link="reglages">Modifier les horaires →</button></div></div><div class="flow-tip"><strong>Conseil</strong><p>Faites valider les messages et les destinations par le responsable métier avant toute mise en service réelle. <button type="button" class="text-button" data-page-link="audio">Gérer les messages audio →</button></p></div></aside>
    </div>`;
}

function renderCallbacks() {
  const pending = state.callbacks.filter((item) => item.status === "pending");
  const completed = state.callbacks.filter((item) => item.status === "completed");
  return `
    <section class="page-heading"><div><p class="eyebrow">SUIVI DES USAGERS</p><h1>Demandes de rappel</h1><p class="muted">Les numéros ne sont collectés qu’à la demande de l’appelant et ne figurent pas dans les rapports.</p></div><button class="button button-secondary" data-action="start-simulation">＋ Créer par simulation</button></section>
    <div class="notice notice-demo"><span class="notice-icon">i</span><div><strong>Traitement local uniquement</strong><p>Ces demandes sont stockées dans le navigateur, sans notification à un agent. Elles expirent après 30 jours; les demandes clôturées sont supprimées après 7 jours.</p></div></div>
    <section class="panel table-panel"><div class="panel-heading"><div><h2>À traiter <span class="count-chip">${pending.length}</span></h2><p>Les détails sont visibles uniquement sur cet appareil.</p></div></div>${pending.length ? renderCallbackTable(pending) : emptyState("Aucun rappel en attente", "Utilisez la simulation pour créer une demande de test.")}</section>
    ${completed.length ? `<section class="panel table-panel completed-panel"><div class="panel-heading"><div><h2>Terminées <span class="count-chip">${completed.length}</span></h2><p>Supprimées automatiquement après 7 jours.</p></div></div>${renderCallbackTable(completed)}</section>` : ""}`;
}

function renderReports() {
  const metrics = getMetrics(state);
  const max = Math.max(1, ...metrics.daily.map((day) => day.count));
  const totalOutcomes = Math.max(1, metrics.total);
  const items = [
    ["Information diffusée", metrics.outcomes.information, "green"],
    ["Transfert simulé", metrics.outcomes.transferred, "blue"],
    ["Rappel demandé", metrics.outcomes.callback, "gold"],
    ["Appel interrompu", metrics.outcomes.abandoned, "muted"],
    ["Hors horaires", metrics.outcomes.closed, "muted"],
  ];
  return `
    <section class="page-heading"><div><p class="eyebrow">MESURE DE L’ACCUEIL</p><h1>Rapports d’activité</h1><p class="muted">Indicateurs issus des simulations sur cet appareil, sans numéro d’appelant ni enregistrement.</p></div><span class="subtle-badge">Rétention : 30 jours</span></section>
    <div class="kpi-grid report-kpis">${metricCard("Appels simulés", metrics.total, "Sur les 30 derniers jours", "◫")}${metricCard("Aujourd’hui", metrics.today, "Appels simulés", "◷")}${metricCard("Rappels demandés", metrics.outcomes.callback, "Historique conservé 30 jours", "↗")}${metricCard("Taux de transfert", `${metrics.transferRate}%`, "Sur les simulations", "⇢")}</div>
    <div class="reports-grid"><section class="panel"><div class="panel-heading"><div><h2>Volume journalier</h2><p>Sept derniers jours · données agrégées</p></div></div>${metrics.total ? `<div class="chart report-chart">${metrics.daily.map((day) => `<div class="chart-column"><span class="chart-value">${day.count || ""}</span><div class="chart-bar-wrap"><div class="chart-bar" data-bar-height="${Math.max(3, (day.count / max) * 100)}"></div></div><span class="chart-label">${escapeHtml(day.label)}</span></div>`).join("")}</div>` : emptyState("Aucun appel simulé", "Les indicateurs apparaîtront après vos premiers tests.")}</section>
      <section class="panel"><div class="panel-heading"><div><h2>Issue des appels</h2><p>Répartition des sessions simulées</p></div></div><div class="outcome-list">${items.map(([label, count, color]) => `<div class="outcome-item"><span class="outcome-dot ${color}"></span><span>${label}</span><strong>${count}</strong><div class="outcome-track"><span class="${color}" data-bar-width="${(count / totalOutcomes) * 100}"></span></div></div>`).join("")}</div></section></div>
    <div class="notice notice-neutral"><span class="notice-icon">i</span><div><strong>Ces rapports ne sont pas des statistiques de production</strong><p>Les appels réels, la disponibilité opérateur et les SLA nécessitent une intégration téléphonique et une mesure validée sur site.</p></div></div>`;
}

function renderSettings() {
  return `
    <section class="page-heading"><div><p class="eyebrow">PRÉFÉRENCES ET PROTECTION</p><h1>Réglages</h1><p class="muted">Configuration de la démonstration et limites de traitement des données.</p></div></section>
    <div class="settings-grid"><section class="panel settings-panel"><div class="panel-heading"><div><h2>Horaires d’ouverture</h2><p>Lundi au vendredi, pour l’annonce d’accueil</p></div><span class="settings-icon">◷</span></div><form id="hours-form" class="hours-form"><label>Ouverture<input type="time" name="openingTime" required value="${escapeAttr(state.config.openingTime)}"></label><span class="hours-dash">—</span><label>Fermeture<input type="time" name="closingTime" required value="${escapeAttr(state.config.closingTime)}"></label><button class="button button-primary" type="submit">Enregistrer</button></form></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Enregistrement des appels</h2><p>Le MVP ne propose pas de capture audio des appelants.</p></div><span class="record-off">DÉSACTIVÉ</span></div><div class="setting-row"><span class="setting-symbol lock-symbol">⌑</span><div><strong>Enregistrement des conversations</strong><small>Désactivé et non disponible dans ce prototype. Les annonces audio importées sont des fichiers statiques, distincts des appels.</small></div><span class="toggle-off" aria-label="Enregistrement des appels désactivé"><span></span></span></div></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Données de démonstration</h2><p>Stockées localement dans ce navigateur</p></div><span class="settings-icon">⌂</span></div><div class="retention-list"><div><span>Événements et rapports agrégés</span><strong>30 jours</strong></div><div><span>Rappels en attente</span><strong>30 jours</strong></div><div><span>Rappels clôturés</span><strong>7 jours</strong></div><div><span>Enregistrement audio</span><strong>Aucun</strong></div></div><button class="button button-danger-outline" data-action="clear-data">Effacer les données de démonstration</button></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h2>Connexion téléphonique</h2><p>Pré-requis à une exploitation réelle</p></div><span class="status-label status-off"><span class="status-dot"></span>Non connecté</span></div><ul class="integration-list"><li><span>Numéro ou renvoi opérateur</span><b>Non provisionné</b></li><li><span>Trunk SIP / PBX</span><b>Non configuré</b></li><li><span>Comptes agents</span><b>Non configurés</b></li><li><span>Authentification administrateur</span><b>Non incluse</b></li></ul><p class="integration-footnote">Ne saisissez aucun secret ni donnée client dans cette démonstration. La mise en service nécessite un audit, un opérateur agréé et une infrastructure sécurisée.</p></section></div>
    <div class="notice notice-warn"><span class="notice-icon">!</span><div><strong>Ne pas utiliser pour des données réelles</strong><p>Cette interface statique ne possède pas de compte utilisateur, serveur ou chiffrement côté serveur. Les données du navigateur ne sont pas protégées contre un autre utilisateur du même appareil.</p></div></div>`;
}

function renderRecentCallbacks() {
  const recent = state.callbacks.slice(0, 3);
  if (!recent.length) return emptyState("Aucune demande de rappel", "Les demandes créées en simulation apparaîtront ici.");
  return `<div class="recent-list">${recent.map((item) => `<div class="recent-row"><span class="callback-avatar">↗</span><div class="recent-detail"><strong>${escapeHtml(maskPhone(item.phone))}</strong><small>${escapeHtml(reasonLabel(item.reason))} · ${formatDate(item.createdAt)}</small></div><span class="callback-status ${item.status}">${item.status === "pending" ? "À traiter" : "Terminée"}</span></div>`).join("")}</div>`;
}

function renderCallbackTable(items) {
  return `<div class="table-scroll"><table><thead><tr><th>Numéro de rappel</th><th>Motif choisi</th><th>Reçu le</th><th>Statut</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${items.map((item) => `<tr><td class="phone-cell">${escapeHtml(item.phone)}</td><td>${escapeHtml(reasonLabel(item.reason))}</td><td>${formatDate(item.createdAt)}</td><td><span class="callback-status ${item.status}">${item.status === "pending" ? "À traiter" : "Terminée"}</span></td><td class="table-actions">${item.status === "pending" ? `<button class="small-action" data-action="complete-callback" data-id="${escapeAttr(item.id)}">Marquer terminée</button>` : ""}<button class="delete-action" data-action="delete-callback" data-id="${escapeAttr(item.id)}" aria-label="Supprimer la demande de rappel">×</button></td></tr>`).join("")}</tbody></table></div>`;
}

function metricCard(title, value, note, icon) {
  return `<article class="kpi-card"><div class="kpi-top"><span>${title}</span><span class="kpi-icon">${icon}</span></div><strong class="kpi-value">${value}</strong><span class="kpi-note">${note}</span></article>`;
}

function emptyState(title, message) {
  return `<div class="empty-state"><span class="empty-state-icon">◌</span><strong>${title}</strong><span>${message}</span></div>`;
}

function handleClick(event) {
  const modal = event.target.closest(".sim-modal, .confirm-modal");
  if (modal && !event.target.closest("button[data-action]")) return;
  const pageLink = event.target.closest("[data-page-link]");
  if (pageLink) return navigate(pageLink.dataset.pageLink);
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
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
  if (action === "delete-audio") void deleteAudioAssetFromLibrary(id);
  if (action === "select-architecture") {
    selectedArchitecture = id;
    render();
  }
  if (action === "sim-key") chooseMenu(button.dataset.key);
  if (action === "sim-close") closeSimulator(true);
  if (action === "sim-back") showSimulatorHome();
  if (action === "sim-open-anyway") {
    simulator.closedMode = false;
    simulator.pendingOutcome = null;
    showSimulatorMenu();
  }
  if (action === "sim-closed-callback") showCallbackForm(button.dataset.key);
  if (action === "dismiss-about" || action === "cancel-clear") hideOverlay();
  if (action === "confirm-clear") void clearAllData();
  if (action === "complete-callback") {
    updateCallbackStatus(state, id, "completed");
    saveState();
    render();
    showToast("Demande marquée comme terminée.");
  }
  if (action === "delete-callback") {
    state.callbacks = state.callbacks.filter((item) => item.id !== id);
    saveState();
    render();
    showToast("Demande supprimée.");
  }
  if (action === "clear-data") confirmClearData();
}

function handleSubmit(event) {
  if (event.target.id === "flow-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      updateFlowConfig(state, {
        organization: form.get("organization"),
        greeting: form.get("greeting"),
        services: DEFAULT_CONFIG.services.map((service) => ({
          key: service.key,
          label: form.get(`label-${service.key}`),
          destination: form.get(`destination-${service.key}`),
          action: form.get(`action-${service.key}`),
        })),
      });
      saveState();
      render();
      showToast("Parcours vocal enregistré.");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  if (event.target.id === "hours-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      updateOpeningHours(state, form.get("openingTime"), form.get("closingTime"));
      saveState();
      render();
      showToast("Horaires enregistrés.");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  if (event.target.id === "endpoint-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    const current = editingEndpointId
      ? state.endpoints.find((item) => item.id === editingEndpointId)
      : null;
    try {
      const values = {
        extension: form.get("extension"),
        label: form.get("label"),
        type: current?.type ?? form.get("type"),
        gateway: form.get("gateway"),
        port: form.get("port"),
      };
      if (current) updateEndpoint(state, current.id, values);
      else addEndpoint(state, values);
      editingEndpointId = null;
      saveState();
      render();
      showToast(current ? "Fiche de terminal mise à jour." : "Extension ajoutée.");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  if (event.target.id === "pbx-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    const host = form.get("pbxHost").trim();
    if (host && !validatePbxHost(host)) {
      return showToast("Saisissez un nom d’hôte PBX valide, sans protocole ni secret.", "error");
    }
    state.config.pbxHost = host;
    state.config.sipPort = Number(form.get("sipPort"));
    state.config.sipTransport = form.get("sipTransport");
    saveState();
    render();
    showToast("Profil PBX enregistré localement; aucune connexion n’a été effectuée.");
  }
  if (event.target.id === "audio-upload-form") {
    event.preventDefault();
    void uploadAudioFile(event.target);
  }
  if (event.target.id === "audio-assign-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      for (const promptKey of AUDIO_PROMPT_KEYS) {
        assignAudioPrompt(state, promptKey, form.get(promptKey) || null);
      }
      saveState();
      render();
      showToast("Associations audio enregistrées.");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  if (event.target.id === "callback-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    const phone = form.get("phone");
    if (!validatePhone(phone)) {
      document.querySelector("#callback-phone-error").textContent =
        "Entrez 8 chiffres, avec +223 en option.";
      return;
    }
    try {
      addCallback(state, { phone, reason: form.get("reason") });
      recordSimulatorOutcome({ option: simulator.callbackKey ?? "3", outcome: "rappel_demande" });
      saveState();
      finishSimulation("Votre demande de rappel est enregistrée sur cet appareil.");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
}

function handleChange(event) {
  if (event.target.matches("#endpoint-form [name=type]")) {
    document.querySelector(".analog-fields")?.classList.toggle(
      "hidden",
      event.target.value !== "analog",
    );
  }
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
  if (!simulator || simulator.screen !== "menu") return;
  if (/^\d$/.test(event.key)) chooseMenu(event.key);
}

/** Garde le focus clavier à l’intérieur de la fenêtre ouverte. */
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

function startSimulator() {
  simulator = {
    screen: "menu",
    invalid: 0,
    pendingOutcome: null,
    recorded: false,
    callbackKey: null,
    closedMode: !isOpenAt(state.config),
  };
  showSimulatorHome();
}

function showSimulatorHome() {
  if (!simulator) return;
  if (simulator.closedMode) showClosedScreen();
  else showSimulatorMenu();
}

function simFrame({ label, body, footer, result = true, focus }) {
  showOverlay(`<div class="modal-backdrop" data-action="sim-close"><section class="sim-modal${result ? " result-modal" : ""}" role="dialog" aria-modal="true" aria-labelledby="sim-title"><div class="sim-header"><div><span class="sim-live-dot"></span><span>${label}</span></div><button class="modal-close" data-action="sim-close" aria-label="Fermer">×</button></div>${body}<div class="sim-footer">${footer}</div></section></div>`, focus);
}

function showSimulatorMenu() {
  if (!simulator) return;
  simulator.screen = "menu";
  simFrame({
    label: "SIMULATION LOCALE",
    result: false,
    focus: ".sim-option",
    body: `<div class="sim-body"><p class="eyebrow">APPEL ENTRANT · TEST</p><h2 id="sim-title">${escapeHtml(state.config.organization)}</h2><p class="sim-greeting">« ${escapeHtml(state.config.greeting)} »</p>${assignedAudioPlayer("greeting", "Écouter l’annonce d’accueil")}<p class="sim-prompt">Choisissez une option pour continuer :</p><div class="sim-options">${state.config.services.map((service) => `<button class="sim-option" data-action="sim-key" data-key="${service.key}"><span class="keycap">${service.key}</span><span>${escapeHtml(service.label)}</span><span class="option-chevron">›</span></button>`).join("")}<button class="sim-option agent-option" data-action="sim-key" data-key="0"><span class="keycap agent-key">0</span><span>Parler à un agent</span><span class="option-chevron">›</span></button></div><p class="sim-hint">Clavier : touches numériques · Aucun appel réel n’est effectué.</p></div>`,
    footer: `<span>◖ &nbsp;Durée simulée : 00:00</span><button class="text-button hangup-button" data-action="sim-close">Terminer le test</button>`,
  });
}

/** Écran affiché hors des horaires d’ouverture : annonce de fermeture et, si configuré, demande de rappel. */
function showClosedScreen() {
  simulator.screen = "closed";
  simulator.pendingOutcome = { option: "aucune", outcome: "hors_horaires" };
  const callbackService = state.config.services.find((service) => service.action === "rappel");
  simFrame({
    label: "HORS HORAIRES",
    body: `<div class="result-content"><span class="result-icon transfer-result">◷</span><h2 id="sim-title">Service fermé</h2><p>${escapeHtml(state.config.organization)} est ouvert du lundi au vendredi, de ${escapeHtml(state.config.openingTime)} à ${escapeHtml(state.config.closingTime)}.</p>${assignedAudioPlayer("closed", "Écouter l’annonce de fermeture")}<div class="sim-callout">L’heure de cet appareil est hors des horaires configurés. Le menu n’est pas proposé à l’appelant.</div>${callbackService ? `<button class="button button-primary" data-action="sim-closed-callback" data-key="${callbackService.key}">Demander un rappel</button>` : ""}<button class="text-button back-menu" data-action="sim-open-anyway">Tester le menu comme pendant les horaires →</button></div>`,
    footer: `<span>◖ &nbsp;Résultat enregistré sans donnée d’appelant</span><button class="text-button hangup-button" data-action="sim-close">Terminer</button>`,
  });
}

function chooseMenu(key) {
  if (!simulator || simulator.screen !== "menu") return;
  if (key === "0") return showTransfer(null);
  const service = state.config.services.find((item) => item.key === key);
  if (!service) return handleInvalidKey();
  simulator.invalid = 0;
  if (service.action === "information") showInformation(service);
  else if (service.action === "transfert") showTransfer(service);
  else if (service.action === "rappel") showCallbackForm(service.key);
}

function showInformation(service) {
  simulator.pendingOutcome = { option: service.key, outcome: outcomeForAction("information") };
  simulator.screen = "info";
  simFrame({
    label: `OPTION ${service.key} · INFORMATION`,
    focus: "[data-action=sim-back]",
    body: `<div class="result-content"><span class="result-icon info-result">i</span><h2 id="sim-title">${escapeHtml(service.label)}</h2><p>Le service d’accueil est ouvert du lundi au vendredi, de ${escapeHtml(state.config.openingTime)} à ${escapeHtml(state.config.closingTime)}.</p>${assignedAudioPlayer(service.key, `Écouter l’annonce de l’option ${service.key}`)}<div class="sim-callout">Message de démonstration · Les horaires doivent être confirmés par l’organisation.</div><button class="button button-primary" data-action="sim-back">Retour au menu</button></div>`,
    footer: `<span>◖ &nbsp;Résultat enregistré sans donnée d’appelant</span><button class="text-button hangup-button" data-action="sim-close">Terminer</button>`,
  });
}

function showTransfer(service) {
  simulator.pendingOutcome = { option: service?.key ?? "0", outcome: outcomeForAction("transfert") };
  simulator.screen = "transfer";
  simFrame({
    label: "TRANSFERT SIMULÉ",
    focus: "[data-action=sim-back]",
    body: `<div class="result-content"><span class="result-icon transfer-result">⇢</span><h2 id="sim-title">${service ? escapeHtml(service.label) : "Option agent"}</h2><p>Dans un déploiement réel, cet appel serait dirigé vers <strong>${service ? escapeHtml(service.destination) : "un agent"}</strong>.</p>${service ? assignedAudioPlayer(service.key, `Écouter l’annonce de l’option ${service.key}`) : ""}<div class="sim-callout">Aucun poste ou numéro téléphonique n’est configuré. Le transfert n’a pas lieu.</div><button class="button button-primary" data-action="sim-back">Retour au menu</button></div>`,
    footer: `<span>◖ &nbsp;Résultat enregistré sans donnée d’appelant</span><button class="text-button hangup-button" data-action="sim-close">Terminer</button>`,
  });
}

function showCallbackForm(key) {
  simulator.screen = "callback";
  simulator.callbackKey = key;
  simFrame({
    label: `OPTION ${escapeHtml(key)} · DEMANDE DE RAPPEL`,
    focus: "#callback-phone",
    body: `<div class="result-content callback-form-content"><span class="result-icon callback-result">↗</span><h2 id="sim-title">Être rappelé</h2><p>Seules les informations nécessaires au rappel sont demandées. N’indiquez aucun détail sensible.</p>${assignedAudioPlayer(key, `Écouter l’annonce de l’option ${key}`)}<form id="callback-form" class="form-stack"><label>Numéro de téléphone<input id="callback-phone" name="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="70 12 34 56" required aria-describedby="callback-phone-error"><span id="callback-phone-error" class="field-error" aria-live="polite"></span></label><label>Motif général<select name="reason" required><option value="information">Demande d’information</option><option value="rendez-vous">Rendez-vous</option><option value="autre">Autre demande</option></select></label><p class="consent-note">En demandant ce rappel, vous acceptez que ce numéro soit utilisé uniquement pour vous recontacter au sujet de cette demande.</p><button class="button button-primary" type="submit">Confirmer ma demande</button></form><button class="text-button back-menu" data-action="sim-back">← Retour</button></div>`,
    footer: `<span>◖ &nbsp;Le numéro ne sera pas ajouté aux rapports</span><button class="text-button hangup-button" data-action="sim-close">Annuler</button>`,
  });
}

function handleInvalidKey() {
  simulator.invalid += 1;
  if (simulator.invalid >= 2) {
    simulator.invalid = 0;
    simulator.pendingOutcome = { option: "invalide", outcome: "transfert_simule" };
    simulator.screen = "invalid";
    simFrame({
      label: "AUCUNE OPTION SÉLECTIONNÉE",
      focus: "[data-action=sim-back]",
      body: `<div class="result-content"><span class="result-icon transfer-result">⇢</span><h2 id="sim-title">Besoin d’aide ?</h2><p>Après deux erreurs, l’appel serait proposé à un agent dans un déploiement réel.</p><div class="sim-callout">Transfert humain simulé · aucun appel réel n’est effectué.</div><button class="button button-primary" data-action="sim-back">Retour au menu</button></div>`,
      footer: `<span>◖ &nbsp;Aucun appelant n’est enregistré</span><button class="text-button hangup-button" data-action="sim-close">Terminer</button>`,
    });
  } else {
    const prompt = overlayRoot.querySelector(".sim-prompt");
    prompt.textContent = "Option non reconnue. Vous pouvez réessayer ou choisir 0 pour un agent.";
    prompt.classList.add("error-text");
  }
}

function finishSimulation(message) {
  simulator.screen = "done";
  simFrame({
    label: "DEMANDE ENREGISTRÉE",
    body: `<div class="result-content"><span class="result-icon info-result">✓</span><h2 id="sim-title">Merci</h2><p>${escapeHtml(message)}</p><div class="sim-callout">Aucun agent ne sera averti par cette démonstration.</div><button class="button button-primary" data-action="sim-close">Terminer</button></div>`,
    footer: `<span>◖ &nbsp;Numéro stocké localement</span><span>Fin du test</span>`,
  });
}

function closeSimulator(recordAbandon) {
  if (simulator?.pendingOutcome) {
    recordSimulatorOutcome(simulator.pendingOutcome);
  } else if (recordAbandon && simulator?.screen === "menu" && !simulator.recorded) {
    recordCall(state, { option: "invalide", outcome: "abandon" });
    saveState();
  }
  simulator = null;
  overlayRoot.innerHTML = "";
  render();
  hideOverlay();
}

function recordSimulatorOutcome(outcome) {
  if (!simulator || simulator.recorded) return;
  recordCall(state, outcome);
  simulator.recorded = true;
  simulator.pendingOutcome = null;
  saveState();
}

function confirmClearData() {
  showOverlay(`<div class="modal-backdrop" data-action="cancel-clear"><section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><button class="modal-close" data-action="cancel-clear" aria-label="Fermer">×</button><span class="result-icon danger-result">!</span><h2 id="confirm-title">Effacer toutes les données ?</h2><p>Les simulations, rappels, profils, associations et fichiers audio de ce navigateur seront supprimés définitivement.</p><div class="confirm-actions"><button class="button button-secondary" data-action="cancel-clear">Annuler</button><button class="button button-danger" data-action="confirm-clear">Effacer les données</button></div></section></div>`, ".confirm-actions .button-secondary");
}

async function clearAllData() {
  try {
    await clearAudioFiles();
    localStorage.removeItem(STORAGE_KEY);
    state = createInitialState();
    audioBlobs.clear();
    audioFilesReady = true;
    overlayRoot.innerHTML = "";
    render();
    hideOverlay();
    showToast("Données et fichiers audio de démonstration effacés.");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function showAbout() {
  showOverlay(`<div class="modal-backdrop" data-action="dismiss-about"><section class="confirm-modal about-modal" role="dialog" aria-modal="true" aria-labelledby="about-title"><button class="modal-close" data-action="dismiss-about" aria-label="Fermer">×</button><span class="brand-mark about-mark">s</span><h2 id="about-title">SVI Mali · démonstration</h2><p>Prototype d’accueil vocal interactif pour administrations maliennes : menu DTMF, orientation, profils d’extensions, annonces audio locales, demandes de rappel minimales et indicateurs agrégés.</p><ul><li>Pas de trunk ou d’opérateur téléphonique connecté.</li><li>Pas de diagnostic médical, paiement ou collecte sensible.</li><li>Enregistrement des appels désactivé; annonces audio statiques conservées localement.</li><li>Profils téléphoniques descriptifs, sans provisionnement d’appareil ou de PBX.</li></ul><button class="button button-primary" data-action="dismiss-about">Compris</button></section></div>`, ".about-modal .button-primary");
}

function showToast(message, type = "success") {
  let toast = document.querySelector(".toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    document.body.append(toast);
  }
  toast.classList.toggle("toast-error", type === "error");
  toast.textContent = message;
  toast.classList.add("toast-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("toast-visible"), 2800);
}

async function restoreAudioFiles() {
  try {
    const records = await Promise.all(state.audioAssets.map((asset) => getAudioFile(asset.id)));
    records.forEach((record, index) => {
      if (!(record?.blob instanceof Blob)) return;
      const { mimeType } = state.audioAssets[index];
      // Les fichiers enregistrés avant ce correctif peuvent avoir conservé un type non audio : on le force.
      audioBlobs.set(record.id, record.blob.type === mimeType ? record.blob : new Blob([record.blob], { type: mimeType }));
    });
    await removeOrphanAudioFiles();
  } catch (error) {
    console.error("Impossible de restaurer les fichiers audio locaux.", error);
    showToast(error.message, "error");
  } finally {
    audioFilesReady = true;
    if (activePage === "audio") render();
  }
}

/**
 * Supprime de IndexedDB les fichiers qui ne figurent plus dans la configuration.
 * Ne s’exécute que si la configuration a bien été relue depuis le navigateur, pour ne jamais
 * effacer la bibliothèque après un échec de lecture.
 */
async function removeOrphanAudioFiles() {
  if (!stateLoadedFromStorage || uploadInProgress) return;
  const known = new Set(state.audioAssets.map((asset) => asset.id));
  const orphanIds = (await listAudioFileIds()).filter((id) => !known.has(id));
  for (const id of orphanIds) {
    if (uploadInProgress) return;
    await deleteAudioFile(id);
  }
  if (orphanIds.length) console.info(`${orphanIds.length} fichier(s) audio orphelin(s) supprimé(s).`);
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
  if (submitButton) submitButton.disabled = true;
  try {
    const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const mimeType = validateAudioFile(file, header);
    const asset = await saveAudioFile(file, mimeType);
    try {
      addAudioAsset(state, asset);
    } catch (error) {
      await deleteAudioFile(asset.id);
      throw error;
    }
    if (!saveState()) {
      removeAudioAsset(state, asset.id);
      await deleteAudioFile(asset.id);
      return;
    }
    audioBlobs.set(asset.id, asset.blob);
    audioFilesReady = true;
    formElement.reset();
    render();
    showToast("Message audio téléversé dans ce navigateur.");
  } catch (error) {
    // Les refus de validation (TypeError) sont attendus : seuls les incidents techniques sont journalisés.
    if (!(error instanceof TypeError)) console.error("Impossible de téléverser le fichier audio.", error);
    showToast(error.message, "error");
  } finally {
    uploadInProgress = false;
    if (submitButton?.isConnected) submitButton.disabled = false;
  }
}

async function deleteAudioAssetFromLibrary(id) {
  const asset = state.audioAssets.find((item) => item.id === id);
  if (!asset || !window.confirm(`Supprimer « ${asset.fileName} » et ses associations ?`)) return;
  try {
    await deleteAudioFile(id);
    removeAudioAsset(state, id);
    audioBlobs.delete(id);
    saveState();
    render();
    showToast("Fichier audio supprimé et associations retirées.");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function createAudioObjectUrl(id) {
  const blob = audioBlobs.get(id);
  if (!blob) return "";
  const url = URL.createObjectURL(blob);
  audioObjectUrls.push(url);
  return url;
}

function revokeAudioObjectUrls() {
  audioObjectUrls.forEach((url) => URL.revokeObjectURL(url));
  audioObjectUrls = [];
}

function assignedAudioPlayer(promptKey, label) {
  const assetId = state.config.audioPrompts[promptKey];
  if (!assetId) return "";
  const asset = state.audioAssets.find((item) => item.id === assetId);
  if (!asset) return "";
  const source = audioBlobs.has(assetId)
    ? `<audio controls preload="none" src="${createAudioObjectUrl(assetId)}" aria-label="${escapeAttr(label)}"></audio>`
    : `<span class="audio-missing">${audioFilesReady ? "Fichier absent de ce navigateur" : "Chargement du fichier audio…"}</span>`;
  return `<div class="sim-audio-prompt"><span>${escapeHtml(label)} · ${escapeHtml(asset.fileName)}</span>${source}</div>`;
}

function downloadJson(value, fileName) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatBytes(size) {
  if (size < 1024) return `${size} o`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} Ko`;
  return `${(size / (1024 * 1024)).toFixed(1)} Mo`;
}

function maskPhone(phone) {
  return phone.replace(/\d(?=\d{2})/g, "•");
}

function reasonLabel(reason) {
  return { information: "Information", "rendez-vous": "Rendez-vous", autre: "Autre demande" }[reason] ?? "Demande";
}

function formatDate(value) {
  return new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function truncate(value, limit) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function escapeAttr(value) {
  return escapeHtml(value);
}
