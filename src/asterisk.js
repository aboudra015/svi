import { describeHolidayDate, easterMonday } from "./holidays.js";
import { promptAssetId, promptSlots } from "./domain.js";

/**
 * Génère un BROUILLON de configuration Asterisk (extensions.conf et pjsip.conf) à partir du menu.
 *
 * Ce brouillon sert de point de départ à un intégrateur : il ne contient aucun mot de passe,
 * n'a été ni chargé ni testé sur un PBX, et doit être relu, adapté (trunk, pare-feu, codecs,
 * fichiers audio) puis validé par une recette sur site.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Nom de fichier son (sans extension) d'un emplacement d'annonce. */
export function soundName(slot) {
  if (slot === "greeting") return "accueil";
  if (slot === "closed") return "fermeture";
  return `option-${slot.replace(".", "-")}`;
}

export function buildAsteriskDraft(state, generatedAt = new Date()) {
  return {
    extensionsConf: buildExtensionsConf(state, generatedAt),
    pjsipConf: buildPjsipConf(state, generatedAt),
  };
}

function header(file, generatedAt) {
  return [
    `; ${file} — BROUILLON généré par SVI Mali le ${generatedAt.toISOString().slice(0, 16).replace("T", " ")} (UTC)`,
    "; À relire, adapter et tester par un intégrateur avant tout usage. Aucun mot de passe n'est inclus.",
    "; Rien n'a été déployé : ce fichier n'a été ni chargé ni testé sur un PBX.",
    "",
  ];
}

/** Neutralise un texte libre placé en commentaire (pas de retour à la ligne, pas de caractère de contrôle). */
function comment(text) {
  return String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

function resolveDestination(destination, endpoints) {
  const wanted = String(destination ?? "").trim().toLowerCase();
  const endpoint = endpoints.find((item) => item.extension === wanted || item.label.trim().toLowerCase() === wanted);
  return endpoint ? `PJSIP/${endpoint.extension}` : null;
}

function hasPrompt(config, slot) {
  return config.languages.some((language) => promptAssetId(config, language, slot));
}

function playbackLine(config, slot, app = "Playback") {
  const line = `${app}(svi/${soundName(slot)})`;
  return hasPrompt(config, slot) ? line : `${line} ; annonce non associée dans le SVI : enregistrer ce fichier ou retirer la ligne`;
}

function retryHandlers(lines, label, fallback) {
  for (const exten of ["i", "t"]) {
    lines.push(
      `exten => ${exten},1,Set(SVI_ERREURS=$[\${SVI_ERREURS} + 1])`,
      ` same => n,GotoIf($[\${SVI_ERREURS} >= 2]?${fallback})`,
      exten === "i" ? " same => n,Playback(option-is-invalid)" : " same => n,NoOp(Aucune saisie)",
      ` same => n,Goto(s,${label})`,
    );
  }
}

function optionContext(config, path, option, parentContext) {
  const context = `svi-option-${path.replace(".", "-")}`;
  const lines = [`; Option ${path} · ${comment(option.label)} → ${comment(option.destination)}`, `[${context}]`];
  if (option.action === "information") {
    if (option.message) lines.push(`; Texte : ${comment(option.message)}`);
    lines.push(`exten => s,1,${playbackLine(config, path)}`, ` same => n,Goto(${parentContext},s,annonce)`);
  } else if (option.action === "transfert") {
    const variable = `SVI_DEST_${path.replace(".", "_")}`;
    lines.push(
      `exten => s,1,${playbackLine(config, path)}`,
      ` same => n,Dial(\${${variable}},30)`,
      " same => n,Playback(vm-nobodyavail)",
      ` same => n,Goto(${parentContext},s,annonce)`,
    );
  } else if (option.action === "rappel") {
    lines.push(
      "; Saisie d'un numéro malien à 8 chiffres. Le numéro est transmis par un événement AMI (UserEvent)",
      "; à l'application de suivi des rappels ; il n'est pas écrit dans le CDR.",
      "exten => s,1,Set(SVI_ESSAIS=0)",
      ` same => n(saisie),Read(SVI_NUMERO,svi/${soundName(path)},8,,1,\${SVI_DELAI})`,
      ' same => n,GotoIf($[${REGEX("^[2-9][0-9]{7}$" ${SVI_NUMERO})}]?ok)',
      " same => n,Set(SVI_ESSAIS=$[${SVI_ESSAIS} + 1])",
      " same => n,GotoIf($[${SVI_ESSAIS} < 2]?saisie)",
      " same => n,Goto(svi-agent,s,1)",
      ` same => n(ok),UserEvent(SviRappel,Numero: \${SVI_NUMERO},Option: ${path})`,
      " same => n,Playback(auth-thankyou)",
      " same => n,Hangup()",
    );
    if (!hasPrompt(config, path)) lines.push(`; annonce svi/${soundName(path)} non associée dans le SVI`);
  }
  return lines;
}

function menuContext(config, context, slot, options, pathPrefix, parentContext) {
  const lines = [
    `[${context}]`,
    "exten => s,1,Set(SVI_ERREURS=0)",
    ` same => n(annonce),${playbackLine(config, slot, "Background")}`,
    " same => n,WaitExten(${SVI_DELAI})",
  ];
  for (const option of options) {
    lines.push(`exten => ${option.key},1,Goto(svi-option-${`${pathPrefix}${option.key}`.replace(".", "-")},s,1) ; ${comment(option.label)}`);
  }
  lines.push("exten => 0,1,Goto(svi-agent,s,1) ; agent", "exten => *,1,Goto(s,annonce) ; répéter");
  if (parentContext) lines.push(`exten => #,1,Goto(${parentContext},s,annonce) ; menu précédent`);
  retryHandlers(lines, "annonce", "svi-agent,s,1");
  return lines;
}

function buildExtensionsConf(state, generatedAt) {
  const { config, endpoints } = state;
  const lines = header("extensions.conf", generatedAt);
  const [closeHour, closeMinute] = config.closingTime.split(":").map(Number);
  const lastOpenMinute = closeHour * 60 + closeMinute - 1;
  const lastOpen = `${String(Math.floor(lastOpenMinute / 60)).padStart(2, "0")}:${String(lastOpenMinute % 60).padStart(2, "0")}`;
  const firstSoftphone = endpoints.find((endpoint) => endpoint.type === "softphone") ?? endpoints[0];

  lines.push(
    `; Organisation : ${comment(config.organization)}`,
    `; Accueil : ${comment(config.greeting)}`,
    "",
    "; Fichiers son à installer (convertis en WAV 8 kHz mono, ou au format natif du PBX) :",
    ...config.languages.flatMap((language) => promptSlots(config).map(({ slot, label }) => {
      const asset = state.audioAssets.find((item) => item.id === promptAssetId(config, language, slot));
      return `;   sounds/${language}/svi/${soundName(slot)}  ← ${asset ? comment(asset.fileName) : "(non associé)"}  [${comment(label)}]`;
    })),
  );
  if (config.languages.length > 1) {
    const asset = state.audioAssets.find((item) => item.id === config.languageMenuPrompt);
    lines.push(`;   sounds/fr/svi/langues  ← ${asset ? comment(asset.fileName) : "(non associé)"}  [Choix de la langue]`);
  }

  lines.push("", "[globals]", `SVI_DELAI=${config.menuTimeoutSeconds}`);
  lines.push(`SVI_AGENT=${firstSoftphone ? `PJSIP/${firstSoftphone.extension}` : "A_DEFINIR"} ; poste qui reçoit l'option 0`);
  const destinations = [];
  for (const service of config.services) {
    if (service.action === "transfert") destinations.push([service.key, service]);
    for (const child of service.children ?? []) {
      if (child.action === "transfert") destinations.push([`${service.key}.${child.key}`, child]);
    }
  }
  for (const [path, option] of destinations) {
    const target = resolveDestination(option.destination, endpoints);
    lines.push(`SVI_DEST_${path.replace(".", "_")}=${target ?? "A_DEFINIR"} ; ${comment(option.label)} → ${comment(option.destination)}`);
  }

  lines.push(
    "",
    "; ==== Point d'entrée : contexte à associer à la ligne entrante (port FXO ou trunk SIP) ====",
    "[svi-entree]",
    "exten => s,1,Answer()",
    " same => n,Set(CHANNEL(language)=fr)",
  );
  const year = generatedAt.getFullYear();
  for (const holiday of config.holidays) {
    if (holiday.kind === "fixed") {
      const [month, day] = holiday.date.split("-").map(Number);
      lines.push(` same => n,GotoIfTime(*,*,${day},${MONTHS[month - 1]}?svi-ferme,s,1) ; ${comment(holiday.label)}`);
    } else {
      const dates = holiday.kind === "date"
        ? [holiday.date]
        : [year, year + 1].map((y) => {
          const monday = easterMonday(y);
          return `${y}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
        });
      for (const date of dates) {
        lines.push(` same => n,GotoIf($["\${STRFTIME(\${EPOCH},,%Y-%m-%d)}" = "${date}"]?svi-ferme,s,1) ; ${comment(holiday.label)} (${comment(describeHolidayDate(holiday, Number(date.slice(0, 4))))})`);
      }
    }
  }
  lines.push(
    `; Ouvert du lundi au vendredi de ${config.openingTime} à ${config.closingTime} : la plage s'arrête à ${lastOpen}, la minute de fin étant incluse par GotoIfTime.`,
    ` same => n,GotoIfTime(${config.openingTime}-${lastOpen},mon-fri,*,*?svi-langue,s,1)`,
    " same => n,Goto(svi-ferme,s,1)",
    "",
  );

  lines.push("[svi-langue]");
  if (config.languages.length > 1) {
    lines.push(
      "exten => s,1,Set(SVI_ERREURS=0)",
      " same => n(annonce),Background(svi/langues)",
      " same => n,WaitExten(${SVI_DELAI})",
    );
    config.languages.forEach((language, index) => {
      lines.push(`exten => ${index + 1},1,Set(CHANNEL(language)=${language})`, " same => n,Goto(svi-menu,s,1)");
    });
    lines.push("exten => i,1,Goto(svi-menu,s,1) ; français par défaut", "exten => t,1,Goto(svi-menu,s,1) ; français par défaut");
  } else {
    lines.push("exten => s,1,Goto(svi-menu,s,1) ; une seule langue configurée");
  }
  lines.push("");

  lines.push(...menuContext(config, "svi-menu", "greeting", config.services, "", null), "");
  for (const service of config.services) {
    if (service.action === "sousmenu") {
      lines.push(`; Option ${service.key} · ${comment(service.label)} (sous-menu)`);
      lines.push(...menuContext(config, `svi-option-${service.key}`, service.key, service.children, `${service.key}.`, "svi-menu"), "");
      for (const child of service.children) {
        lines.push(...optionContext(config, `${service.key}.${child.key}`, child, `svi-option-${service.key}`), "");
      }
    } else {
      lines.push(...optionContext(config, service.key, service, "svi-menu"), "");
    }
  }

  const callbackService = config.services.find((service) => service.action === "rappel");
  lines.push(
    "[svi-agent]",
    "exten => s,1,Dial(${SVI_AGENT},30)",
    " same => n,Playback(vm-nobodyavail)",
    " same => n,Hangup()",
    "",
    "[svi-ferme]",
  );
  if (callbackService) {
    lines.push(
      `; L'annonce de fermeture doit indiquer : « pour être rappelé, tapez ${callbackService.key} ».`,
      `exten => s,1,${playbackLine(config, "closed", "Background")}`,
      " same => n,WaitExten(${SVI_DELAI})",
      " same => n,Hangup()",
      `exten => ${callbackService.key},1,Goto(svi-option-${callbackService.key},s,1)`,
      "exten => i,1,Hangup()",
      "exten => t,1,Hangup()",
    );
  } else {
    lines.push(`exten => s,1,${playbackLine(config, "closed")}`, " same => n,Hangup()");
  }
  lines.push(
    "",
    "; Appels entre postes internes (extensions de 3 à 6 chiffres)",
    "[svi-interne]",
    "exten => _XXX,1,Dial(PJSIP/${EXTEN},30)",
    "exten => _XXXX,1,Dial(PJSIP/${EXTEN},30)",
    "exten => _XXXXX,1,Dial(PJSIP/${EXTEN},30)",
    "exten => _XXXXXX,1,Dial(PJSIP/${EXTEN},30)",
    "",
  );
  return lines.join("\n");
}

function buildPjsipConf(state, generatedAt) {
  const { config, endpoints } = state;
  const transport = `transport-${config.sipTransport}`;
  const lines = header("pjsip.conf", generatedAt);
  lines.push(
    "; Sécurité : n'exposez pas ce port sur Internet. Limitez SIP au réseau local, aux adresses de l'opérateur",
    "; ou à un tunnel approuvé (pare-feu en refus par défaut, SBC si nécessaire).",
    "",
    `[${transport}]`,
    "type=transport",
    `protocol=${config.sipTransport}`,
    `bind=0.0.0.0:${config.sipPort}`,
  );
  if (config.sipTransport === "tls") {
    lines.push(
      "; TLS : renseigner le certificat et la clé du PBX",
      ";cert_file=/etc/asterisk/keys/pbx.crt",
      ";priv_key_file=/etc/asterisk/keys/pbx.key",
      "method=tlsv1_2",
    );
  }
  if (config.pbxHost) lines.push(`; Serveur annoncé aux postes : ${comment(config.pbxHost)}`);
  lines.push("");
  if (!endpoints.length) lines.push("; Aucune extension configurée dans le SVI.");
  for (const endpoint of endpoints) {
    const ext = endpoint.extension;
    lines.push(
      endpoint.type === "softphone"
        ? `; ${ext} · ${comment(endpoint.label)} (softphone SIP)`
        : `; ${ext} · ${comment(endpoint.label)} (téléphone analogique sur ${comment(endpoint.gateway)}, port ${comment(endpoint.port)}) :`,
    );
    if (endpoint.type === "analog") {
      lines.push("; configurer ce port FXS de la passerelle pour qu'il s'enregistre avec le compte ci-dessous.");
    }
    lines.push(
      `[${ext}]`,
      "type=endpoint",
      `transport=${transport}`,
      "context=svi-interne",
      "disallow=all",
      "allow=alaw,ulaw",
      `auth=${ext}-auth`,
      `aors=${ext}`,
      "direct_media=no",
      "",
      `[${ext}-auth]`,
      "type=auth",
      "auth_type=userpass",
      `username=${ext}`,
      "; password=  ← à générer sur le PBX (aléatoire, 20 caractères ou plus) et à remettre par un canal sûr",
      "",
      `[${ext}]`,
      "type=aor",
      "max_contacts=1",
      "remove_existing=yes",
      "",
    );
  }
  return lines.join("\n");
}
