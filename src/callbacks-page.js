import { api } from "./api.js";
import { CALLBACK_ATTEMPT_OUTCOMES, attemptOutcome } from "./domain.js";
import { escapeAttr, escapeHtml, emptyState, formatDate, formatDateTime, showToast } from "./ui.js";

const REASONS = { information: "Information", "rendez-vous": "Rendez-vous", autre: "Autre demande" };
export const reasonLabel = (reason) => REASONS[reason] ?? "Demande";

/**
 * Poste de travail des rappels : files « Mes rappels », « Non attribués », « À traiter » et
 * « Terminés », prise en charge, attribution, saisie d'un appel (résultat et note) et historique.
 */
export function createCallbacksPage(ctx) {
  let view = null;

  const user = () => ctx.user();
  const mine = (item) => item.assignedTo?.id === user().id;
  const canHandle = (item) => ctx.canDo("callbacks:update") && (ctx.canDo("callbacks:assign") || !item.assignedTo || mine(item));

  function views() {
    const items = ctx.state().callbacks;
    const pending = items.filter((item) => item.status === "pending");
    const list = [];
    if (ctx.canDo("callbacks:update")) list.push({ id: "mine", label: "Mes rappels", items: pending.filter(mine) });
    list.push({ id: "unassigned", label: "Non attribués", items: pending.filter((item) => !item.assignedTo) });
    list.push({ id: "pending", label: "Tous à traiter", items: pending });
    list.push({ id: "completed", label: "Terminés", items: items.filter((item) => item.status === "completed") });
    return list;
  }

  function defaultView(list) {
    if (ctx.canDo("callbacks:assign")) return "pending";
    return list.find((item) => item.id === "mine")?.items.length ? "mine" : "unassigned";
  }

  function render() {
    const list = views();
    if (!list.some((item) => item.id === view)) view = defaultView(list);
    const current = list.find((item) => item.id === view);
    const role = ctx.canDo("callbacks:assign")
      ? "Attribuez les demandes aux agents et suivez leurs tentatives."
      : "Prenez une demande libre, rappelez l’usager et notez le résultat de chaque appel.";
    return `
      <section class="page-heading"><div><h1>Demandes de rappel</h1><p class="muted">${role} Les numéros ne figurent pas dans les rapports.</p></div><button class="button button-secondary" data-action="start-simulation">＋ Créer par simulation</button></section>
      <div class="queue-tabs" role="tablist" aria-label="Files de rappels">${list.map((item) => `<button role="tab" class="queue-tab ${item.id === view ? "active" : ""}" aria-selected="${item.id === view}" data-action="callback-view" data-id="${item.id}">${escapeHtml(item.label)}<span class="queue-count">${item.items.length}</span></button>`).join("")}</div>
      <section class="panel table-panel">${current.items.length ? renderTable(current.items) : emptyFor(view)}</section>
      <div class="notice notice-demo"><span class="notice-icon">i</span><div><strong>Numéros et notes protégés</strong><p>Les numéros et les notes d’appel sont chiffrés sur le serveur et visibles seulement par les comptes autorisés de la structure. N’écrivez dans les notes que ce qui sert au rappel. Une demande et son historique sont effacés au bout de 30 jours, ou 7 jours après avoir été traitée.</p></div></div>`;
  }

  function emptyFor(id) {
    if (id === "mine") return emptyState("Aucun rappel à votre nom", "Prenez une demande dans « Non attribués ».");
    if (id === "unassigned") return emptyState("Toutes les demandes sont attribuées", "Les nouvelles demandes arriveront ici.");
    if (id === "completed") return emptyState("Aucune demande terminée", "Les demandes traitées restent ici 7 jours.");
    return emptyState("Aucun rappel en attente", "Utilisez la simulation pour créer une demande de test.");
  }

  function assigneeCell(item) {
    if (ctx.canDo("callbacks:assign") && item.status === "pending") {
      const people = ctx.assignees();
      const known = !item.assignedTo || people.some((person) => person.id === item.assignedTo.id);
      return `<select class="table-select" data-callback-assign="${escapeAttr(item.id)}" aria-label="Attribuer la demande du ${escapeAttr(formatDate(item.createdAt))}"><option value="">Personne</option>${known ? "" : `<option value="${escapeAttr(item.assignedTo.id)}" selected>${escapeHtml(item.assignedTo.name)}</option>`}${people.map((person) => `<option value="${escapeAttr(person.id)}" ${person.id === item.assignedTo?.id ? "selected" : ""}>${escapeHtml(person.name)}${person.id === user().id ? " (moi)" : ""}</option>`).join("")}</select>`;
    }
    if (!item.assignedTo) return `<span class="muted-cell">Personne</span>`;
    return mine(item) ? `<strong>Moi</strong>` : escapeHtml(item.assignedTo.name);
  }

  function attemptsCell(item) {
    if (!item.attempts) return `<span class="muted-cell">Aucune</span>`;
    const last = attemptOutcome(item.lastAttempt?.outcome);
    return `<span class="attempt-count">${item.attempts}</span>${last ? `<small class="attempt-last">${escapeHtml(last.label)}, ${escapeHtml(formatDateTime(item.lastAttempt.at))}</small>` : ""}`;
  }

  function actionsCell(item) {
    const actions = [];
    if (item.status === "pending") {
      if (!item.assignedTo && ctx.canDo("callbacks:update") && !ctx.canDo("callbacks:assign")) {
        actions.push(`<button class="small-action" data-action="callback-take" data-id="${escapeAttr(item.id)}">Prendre</button>`);
      }
      if (canHandle(item)) actions.push(`<button class="small-action primary-action" data-action="callback-attempt" data-id="${escapeAttr(item.id)}">Noter un appel</button>`);
      if (mine(item) && !ctx.canDo("callbacks:assign")) actions.push(`<button class="small-action" data-action="callback-release" data-id="${escapeAttr(item.id)}">Libérer</button>`);
      if (canHandle(item)) actions.push(`<button class="small-action" data-action="complete-callback" data-id="${escapeAttr(item.id)}">Terminer</button>`);
    } else if (canHandle(item)) {
      actions.push(`<button class="small-action" data-action="callback-reopen" data-id="${escapeAttr(item.id)}">Rouvrir</button>`);
    }
    actions.push(`<button class="small-action" data-action="callback-history" data-id="${escapeAttr(item.id)}">Historique</button>`);
    if (ctx.canDo("callbacks:delete")) actions.push(`<button class="delete-action" data-action="delete-callback" data-id="${escapeAttr(item.id)}" aria-label="Supprimer la demande de rappel">×</button>`);
    return actions.join("");
  }

  function renderTable(items) {
    return `<div class="table-scroll"><table class="callback-table"><thead><tr><th>Numéro</th><th>Motif</th><th>Reçue le</th><th>Attribuée à</th><th>Appels</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${items.map((item) => `<tr class="${mine(item) && item.status === "pending" ? "row-mine" : ""}"><td class="phone-cell"><a href="tel:${escapeAttr(item.phone)}">${escapeHtml(item.phone)}</a></td><td>${escapeHtml(reasonLabel(item.reason))}</td><td>${escapeHtml(formatDate(item.createdAt))}</td><td>${assigneeCell(item)}</td><td class="attempts-cell">${attemptsCell(item)}</td><td class="table-actions">${actionsCell(item)}</td></tr>`).join("")}</tbody></table></div>`;
  }

  /* ---- Fenêtres ---- */

  function openAttempt(item) {
    ctx.showOverlay(`<div class="modal-backdrop" data-action="callback-dismiss"><section class="confirm-modal callback-modal" role="dialog" aria-modal="true" aria-labelledby="attempt-title"><button class="modal-close" data-action="callback-dismiss" aria-label="Fermer">×</button>
      <h2 id="attempt-title">Appel au ${escapeHtml(item.phone)}</h2><p class="muted">${escapeHtml(reasonLabel(item.reason))}, demande reçue le ${escapeHtml(formatDate(item.createdAt))}${item.attempts ? `, ${item.attempts} appel${item.attempts > 1 ? "s" : ""} déjà noté${item.attempts > 1 ? "s" : ""}` : ""}.</p>
      <form id="attempt-form" data-id="${escapeAttr(item.id)}" class="form-stack"><fieldset class="outcome-choices"><legend>Résultat de l’appel</legend>${CALLBACK_ATTEMPT_OUTCOMES.map((outcome, index) => `<label class="outcome-choice"><input type="radio" name="outcome" value="${outcome.id}" ${index === 0 ? "required" : ""}><span>${escapeHtml(outcome.label)}</span>${outcome.closes ? `<small>termine la demande</small>` : ""}</label>`).join("")}</fieldset>
      <label>Note <small>(facultative, 500 caractères)</small><textarea name="note" maxlength="500" rows="3" placeholder="Exemple : rappeler après 15 h"></textarea></label>
      <div class="confirm-actions"><button type="button" class="button button-secondary" data-action="callback-dismiss">Annuler</button><button class="button button-primary" type="submit">Enregistrer l’appel</button></div></form></section></div>`, ".outcome-choice input");
  }

  async function openHistory(item) {
    try {
      const { events } = await api.get(`/api/orgs/${ctx.organizationId()}/callbacks/${encodeURIComponent(item.id)}/history`);
      const lines = [{ at: item.createdAt, text: "Demande reçue par le serveur vocal" }, ...events.map(describeEvent)];
      ctx.showOverlay(`<div class="modal-backdrop" data-action="callback-dismiss"><section class="confirm-modal callback-modal" role="dialog" aria-modal="true" aria-labelledby="history-title"><button class="modal-close" data-action="callback-dismiss" aria-label="Fermer">×</button>
        <h2 id="history-title">Historique du rappel</h2><p class="muted">${escapeHtml(item.phone)}, ${escapeHtml(reasonLabel(item.reason))}</p>
        <ol class="history-list">${lines.map((line) => `<li class="${line.kind ?? ""}"><time>${escapeHtml(formatDateTime(line.at))}</time><div><strong>${escapeHtml(line.text)}</strong>${line.note ? `<p class="history-note">${escapeHtml(line.note)}</p>` : ""}</div></li>`).join("")}</ol>
        <div class="confirm-actions"><button class="button button-primary" data-action="callback-dismiss">Fermer</button></div></section></div>`, ".confirm-actions .button-primary");
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  function describeEvent(event) {
    const by = event.by ?? "Compte supprimé";
    if (event.kind === "attempt") return { at: event.at, kind: "is-attempt", text: `${by} : ${attemptOutcome(event.outcome)?.label ?? "appel"}`, note: event.note };
    if (event.kind === "assigned") {
      if (!event.assignee) return { at: event.at, text: `${by} a libéré la demande` };
      return { at: event.at, text: event.assignee === event.by ? `${by} a pris la demande` : `${by} a attribué la demande à ${event.assignee}` };
    }
    return { at: event.at, kind: event.status === "completed" ? "is-done" : "", text: event.status === "completed" ? `${by} a terminé la demande` : `${by} a rouvert la demande` };
  }

  /* ---- Actions ---- */

  function replace(callback) {
    const items = ctx.state().callbacks;
    const index = items.findIndex((item) => item.id === callback.id);
    if (index >= 0) items[index] = callback;
  }

  async function patch(id, body, message) {
    const { callback } = await api.patch(`/api/orgs/${ctx.organizationId()}/callbacks/${encodeURIComponent(id)}`, body);
    replace(callback);
    ctx.refresh();
    if (message) showToast(message);
    return callback;
  }

  async function handleClick(action, button) {
    const item = ctx.state().callbacks.find((callback) => callback.id === button.dataset.id);
    try {
      if (action === "callback-view") {
        view = button.dataset.id;
        return ctx.refresh();
      }
      if (action === "callback-dismiss") return ctx.hideOverlay();
      if (!item) return;
      button.disabled = true;
      if (action === "callback-take") {
        await patch(item.id, { assignedTo: user().id }, "Demande prise en charge. Elle est dans « Mes rappels ».");
      }
      if (action === "callback-release") await patch(item.id, { assignedTo: null }, "Demande libérée pour les autres agents.");
      if (action === "complete-callback") await patch(item.id, { status: "completed" }, "Demande marquée comme terminée.");
      if (action === "callback-reopen") await patch(item.id, { status: "pending" }, "Demande rouverte.");
      if (action === "callback-attempt") openAttempt(item);
      if (action === "callback-history") await openHistory(item);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }

  async function handleSubmit(form, data) {
    if (form.id !== "attempt-form") return;
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    try {
      const { callback } = await api.post(`/api/orgs/${ctx.organizationId()}/callbacks/${encodeURIComponent(form.dataset.id)}/attempts`, {
        outcome: data.get("outcome"),
        note: data.get("note"),
      });
      replace(callback);
      ctx.hideOverlay();
      ctx.refresh();
      const outcome = attemptOutcome(data.get("outcome"));
      showToast(outcome?.closes ? "Appel enregistré. La demande est terminée." : "Appel enregistré.");
    } catch (error) {
      if (submit.isConnected) submit.disabled = false;
      showToast(error.message, "error");
    }
  }

  async function handleChange(target) {
    const id = target.dataset.callbackAssign;
    const item = ctx.state().callbacks.find((callback) => callback.id === id);
    if (!item) return;
    const person = ctx.assignees().find((entry) => entry.id === target.value);
    try {
      await patch(id, { assignedTo: target.value || null }, person ? `Demande attribuée à ${person.name}.` : "Demande remise dans « Non attribués ».");
    } catch (error) {
      target.value = item.assignedTo?.id ?? "";
      showToast(error.message, "error");
    }
  }

  return {
    render,
    handleClick,
    handleSubmit,
    handleChange,
    actions: ["callback-view", "callback-dismiss", "callback-take", "callback-release", "complete-callback", "callback-reopen", "callback-attempt", "callback-history"],
    forms: ["attempt-form"],
  };
}
