import { api } from "./api.js";
import { createInitialState } from "./domain.js";
import { readMenuForm, renderMenuEditor } from "./menu-editor.js";
import { TEMPLATE_CATEGORIES, categoryLabel, validateTemplateInput } from "./templates.js";
import { escapeAttr, escapeHtml, formatDateTime, showToast } from "./ui.js";

/**
 * Page « Modèles de parcours » (super-administrateur) : modèles rangés par type, création,
 * modification, duplication, désactivation et mise à jour des structures rattachées.
 */
export function createTemplatePages(ctx) {
  /** Modèle en cours d'édition : { id: null | string, draft: { name, category, description, config } }. */
  let editing = null;
  let busy = false;

  const plural = (count, one, many) => `${count} ${count > 1 ? many : one}`;

  function draftFrom(template, name = template.name) {
    return { name, category: template.category, description: template.description, config: structuredClone(template.config) };
  }

  function blankDraft(category = "administratif") {
    const { config } = createInitialState();
    return {
      name: "",
      category,
      description: "",
      config: { organization: "Nom de la structure", greeting: config.greeting, openingTime: config.openingTime, closingTime: config.closingTime, services: config.services },
    };
  }

  function render() {
    return editing ? renderEditor() : renderList();
  }

  function renderList() {
    const templates = ctx.templates();
    const fromCurrent = ctx.currentConfig()
      ? `<button class="button button-secondary" data-action="template-from-current">Depuis le parcours affiché</button>`
      : "";
    return `<section class="page-heading"><div><h1>Modèles de parcours</h1><p class="muted">Rangés par type. Une structure créée à partir d’un modèle reçoit son accueil, ses horaires et son menu ; ses propres réglages restent à elle.</p></div><div class="heading-actions">${fromCurrent}<button class="button button-primary" data-action="template-new">Nouveau modèle</button></div></section>
      ${TEMPLATE_CATEGORIES.map((category) => {
        const items = templates.filter((template) => template.category === category.id)
          .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "fr"));
        return `<section class="panel template-group" aria-labelledby="group-${category.id}"><div class="panel-heading"><div><h2 id="group-${category.id}">${escapeHtml(category.label)} <span class="count-chip">${items.filter((item) => item.active).length}</span></h2></div><button class="small-action" data-action="template-new" data-id="${category.id}">Ajouter un modèle ${escapeHtml(category.label.toLowerCase())}</button></div>
          ${items.length ? `<div class="template-admin-grid">${items.map(templateCard).join("")}</div>` : `<p class="group-empty">Aucun modèle de ce type pour l’instant.</p>`}</section>`;
      }).join("")}`;
  }

  function templateCard(template) {
    const linked = template.structures ?? 0;
    return `<article class="template-admin-card ${template.active ? "" : "is-disabled"}">
      <div class="template-admin-head"><h3>${escapeHtml(template.name)}</h3>${template.active ? "" : `<span class="state-pill off">Désactivé</span>`}</div>
      <p>${escapeHtml(template.description || "Sans description")}</p>
      <p class="template-meta">${linked ? plural(linked, "structure rattachée", "structures rattachées") : "Aucune structure rattachée"}<br>Modifié le ${escapeHtml(formatDateTime(template.updatedAt))}</p>
      <div class="template-admin-actions">
        <button class="small-action" data-action="template-edit" data-id="${escapeAttr(template.id)}">Modifier</button>
        <button class="small-action" data-action="template-copy" data-id="${escapeAttr(template.id)}">Dupliquer</button>
        <button class="small-action ${template.active ? "danger-text" : ""}" data-action="template-toggle" data-id="${escapeAttr(template.id)}">${template.active ? "Désactiver" : "Réactiver"}</button>
        ${linked && template.active ? `<button class="small-action" data-action="template-propagate" data-id="${escapeAttr(template.id)}">Mettre à jour ${linked > 1 ? `les ${linked} structures` : "la structure"}</button>` : ""}
      </div></article>`;
  }

  function renderEditor() {
    const { draft, id } = editing;
    const current = id ? ctx.templates().find((template) => template.id === id) : null;
    const title = current ? `Modifier « ${current.name} »` : "Nouveau modèle";
    return `<section class="page-heading"><div><h1>${escapeHtml(title)}</h1><p class="muted">Les textes sont des exemples à faire valider par l’administration concernée. Pas de triage médical ni de collecte sensible dans le menu.</p></div></section>
      <form id="template-form" class="template-editor">
        <section class="panel"><div class="panel-heading"><div><h2>Identité du modèle</h2><p>Le type range le modèle dans les listes de choix des structures.</p></div></div>
          <div class="template-fields">
            <label>Nom du modèle<input name="name" required minlength="2" maxlength="60" value="${escapeAttr(draft.name)}" placeholder="Centre de santé communautaire"></label>
            <label>Type<select name="category" required>${TEMPLATE_CATEGORIES.map((category) => `<option value="${category.id}" ${category.id === draft.category ? "selected" : ""}>${escapeHtml(category.label)}</option>`).join("")}</select></label>
            <label class="span-2">Description courte<input name="description" maxlength="120" value="${escapeAttr(draft.description)}" placeholder="Consultations, vaccinations, rappel"></label>
          </div></section>
        <section class="panel"><div class="panel-heading"><div><h2>Accueil et horaires</h2><p>À la création d’une structure, son nom remplace le nom annoncé ci-dessous.</p></div></div>
          <div class="template-fields">
            <label class="span-2">Nom annoncé par défaut<input name="organization" required maxlength="80" value="${escapeAttr(draft.config.organization)}"></label>
            <label class="span-2">Message d’accueil<textarea name="greeting" required maxlength="240" rows="3">${escapeHtml(draft.config.greeting)}</textarea></label>
            <label>Ouverture<input name="openingTime" type="time" required value="${escapeAttr(draft.config.openingTime)}"></label>
            <label>Fermeture<input name="closingTime" type="time" required value="${escapeAttr(draft.config.closingTime)}"></label>
          </div></section>
        <section class="panel flow-editor"><div class="panel-heading"><div><h2>Menu vocal</h2><p>3 choix, un niveau de sous-menu au maximum, et la touche 0 vers un agent.</p></div></div>${renderMenuEditor(draft.config.services)}</section>
        ${current?.structures ? `<p class="field-hint editor-note">${plural(current.structures, "structure suit", "structures suivent")} ce modèle. Enregistrer ne change pas leur parcours : utilisez ensuite « Mettre à jour » depuis la liste.</p>` : ""}
        <div class="form-actions sticky-actions"><button type="button" class="button button-secondary" data-action="template-cancel">Annuler</button><button class="button button-primary" type="submit" ${busy ? "disabled" : ""}>${id ? "Enregistrer le modèle" : "Créer le modèle"}</button></div>
      </form>`;
  }

  function openEditor(id, draft) {
    editing = { id, draft };
    ctx.refresh();
    globalThis.scrollTo?.({ top: 0 });
    document.querySelector('#template-form [name="name"]')?.focus();
  }

  async function handleClick(action, button) {
    const id = button.dataset.id;
    const template = ctx.templates().find((item) => item.id === id);
    try {
      if (action === "template-new") return openEditor(null, blankDraft(id || "administratif"));
      if (action === "template-from-current") {
        const config = ctx.currentConfig();
        return openEditor(null, { ...blankDraft(), config: { organization: config.organization, greeting: config.greeting, openingTime: config.openingTime, closingTime: config.closingTime, services: structuredClone(config.services) } });
      }
      if (action === "template-cancel") {
        editing = null;
        return ctx.refresh();
      }
      if (!template) return;
      if (action === "template-edit") return openEditor(template.id, draftFrom(template));
      if (action === "template-copy") return openEditor(null, draftFrom(template, `${template.name} (copie)`.slice(0, 60)));
      if (action === "template-toggle") {
        const message = template.active
          ? `Désactiver le modèle « ${template.name} » ? Il ne sera plus proposé aux structures. ${template.structures ? "Les structures rattachées gardent leur parcours." : ""}`
          : `Réactiver le modèle « ${template.name} » ?`;
        if (!globalThis.confirm(message)) return;
        await api.patch(`/api/templates/${encodeURIComponent(template.id)}`, { active: !template.active });
        await ctx.reloadTemplates();
        showToast(template.active ? `Modèle « ${template.name} » désactivé.` : `Modèle « ${template.name} » réactivé.`);
      }
      if (action === "template-propagate") {
        if (!globalThis.confirm(`Remplacer l’accueil, les horaires et le menu de ${plural(template.structures, "structure", "structures")} par le modèle « ${template.name} » ? Leurs noms, langues, extensions et fichiers audio sont conservés.`)) return;
        const { updated } = await api.post(`/api/templates/${encodeURIComponent(template.id)}/apply-linked`);
        await ctx.reloadOrganization();
        showToast(`${plural(updated, "structure mise à jour", "structures mises à jour")}.`);
      }
      ctx.refresh();
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  async function handleSubmit(form, data) {
    if (form.id !== "template-form" || busy) return;
    const input = {
      name: data.get("name"),
      category: data.get("category"),
      description: data.get("description"),
      config: {
        organization: data.get("organization"),
        greeting: data.get("greeting"),
        openingTime: data.get("openingTime"),
        closingTime: data.get("closingTime"),
        services: readMenuForm(data),
      },
    };
    editing.draft = input;
    try {
      const clean = validateTemplateInput(input);
      busy = true;
      const { template } = editing.id
        ? await api.patch(`/api/templates/${encodeURIComponent(editing.id)}`, clean)
        : await api.post("/api/templates", clean);
      editing = null;
      await ctx.reloadTemplates();
      showToast(`Modèle « ${template.name} » enregistré dans ${categoryLabel(template.category)}.`);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      busy = false;
      ctx.refresh();
    }
  }

  return {
    render,
    handleClick,
    handleSubmit,
    reset: () => { editing = null; },
    forms: ["template-form"],
    actions: ["template-new", "template-from-current", "template-cancel", "template-edit", "template-copy", "template-toggle", "template-propagate"],
  };
}
