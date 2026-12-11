import { CHILD_ACTIONS, MENU_KEYS, SERVICE_ACTIONS } from "./domain.js";
import { escapeAttr, escapeHtml } from "./ui.js";

/**
 * Éditeur du menu vocal (3 choix, un niveau de sous-menu), partagé par le parcours d'une
 * structure et par les modèles de parcours.
 */

export const ACTION_LABELS = Object.freeze({
  information: "Diffuser une information",
  transfert: "Transférer (simulé)",
  rappel: "Proposer un rappel",
  sousmenu: "Ouvrir un sous-menu",
});

const actionOptions = (actions, selected) => actions.map((value) => `<option value="${value}" ${selected === value ? "selected" : ""}>${ACTION_LABELS[value]}</option>`).join("");
const messageField = (name, option, visible) => `<label class="message-field ${visible ? "" : "hidden"}">Message d’information <small>(facultatif)</small><textarea name="${name}" maxlength="240" rows="2" placeholder="Sans message, les horaires d’ouverture sont annoncés.">${escapeHtml(option?.message ?? "")}</textarea></label>`;

function childEditor(service, childKey) {
  const child = service.children?.find((item) => item.key === childKey);
  const prefix = `child-${service.key}-${childKey}`;
  return `<div class="child-editor"><span class="keycap child-key">${service.key}.${childKey}</span><div class="option-body"><div class="service-fields"><label>Libellé<input name="${prefix}-label" maxlength="48" value="${escapeAttr(child?.label ?? "")}" placeholder="Laisser vide si inutilisé"></label><label>Destination<input name="${prefix}-destination" maxlength="48" value="${escapeAttr(child?.destination ?? "")}"></label><label>Action à l’appui<select name="${prefix}-action" data-option-action="child">${actionOptions(CHILD_ACTIONS, child?.action ?? "information")}</select></label></div>${messageField(`${prefix}-message`, child, (child?.action ?? "information") === "information")}</div></div>`;
}

function serviceEditor(service) {
  return `<div class="service-row service-editor"><span class="keycap">${service.key}</span><div class="option-body"><div class="service-fields"><label>Libellé<input name="label-${service.key}" required maxlength="48" value="${escapeAttr(service.label)}"></label><label>Destination de démonstration<input name="destination-${service.key}" required maxlength="48" value="${escapeAttr(service.destination)}"></label><label>Action à l’appui<select name="action-${service.key}" data-option-action="service">${actionOptions(SERVICE_ACTIONS, service.action)}</select></label></div>${messageField(`message-${service.key}`, service, service.action === "information")}<div class="children-editor ${service.action === "sousmenu" ? "" : "hidden"}"><p class="field-hint">Choix du sous-menu : laissez un choix vide pour ne pas l’utiliser. Dans le sous-menu, # ramène au menu principal et * répète l’annonce.</p>${MENU_KEYS.map((childKey) => childEditor(service, childKey)).join("")}</div></div></div>`;
}

/** Les trois choix du menu, puis la sortie agent (0) toujours active. */
export function renderMenuEditor(services) {
  return `<div class="service-list">${services.map(serviceEditor).join("")}<div class="service-row"><span class="keycap agent-key">0</span><div class="service-fixed"><strong>Parler à un agent</strong><small>Sortie humaine toujours proposée, transfert simulé</small></div><span class="always-on">Toujours actif</span></div></div>`;
}

/** Relit les choix du menu saisis dans un formulaire produit par `renderMenuEditor`. */
export function readMenuForm(data) {
  return MENU_KEYS.map((key) => ({
    key,
    label: data.get(`label-${key}`),
    destination: data.get(`destination-${key}`),
    action: data.get(`action-${key}`),
    message: data.get(`message-${key}`),
    children: MENU_KEYS.map((childKey) => ({
      key: childKey,
      label: data.get(`child-${key}-${childKey}-label`),
      destination: data.get(`child-${key}-${childKey}-destination`),
      action: data.get(`child-${key}-${childKey}-action`),
      message: data.get(`child-${key}-${childKey}-message`),
    })),
  }));
}

/** Affiche ou masque le message et le sous-menu quand l'action d'un choix change. */
export function syncMenuAction(select) {
  const scope = select.closest(select.dataset.optionAction === "child" ? ".child-editor" : ".service-editor");
  const body = scope?.querySelector(":scope > .option-body");
  body?.querySelector(":scope > .message-field")?.classList.toggle("hidden", select.value !== "information");
  body?.querySelector(":scope > .children-editor")?.classList.toggle("hidden", select.value !== "sousmenu");
}
