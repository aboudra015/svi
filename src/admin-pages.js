import { api } from "./api.js";
import { ORG_ROLES, ROLE_LABELS } from "./permissions.js";
import { groupTemplates } from "./templates.js";
import { emptyState, escapeAttr, escapeHtml, formatDateTime, generatePassword, showToast } from "./ui.js";

/**
 * Pages d'administration : structures (super-administrateur), utilisateurs, journal d'audit, compte personnel.
 * `ctx` fournit l'accès à la session et au reste de l'application.
 */

const AUDIT_LABELS = {
  "setup.super_admin": "Création du super-administrateur",
  "auth.login": "Connexion",
  "auth.logout": "Déconnexion",
  "auth.login_failed": "Échec de connexion",
  "auth.login_locked": "Tentative sur compte verrouillé",
  "auth.account_locked": "Compte verrouillé (5 échecs)",
  "auth.password_changed": "Mot de passe changé",
  "auth.totp_enabled": "Double authentification activée",
  "auth.totp_disabled": "Double authentification désactivée",
  "org.created": "Structure créée",
  "org.updated": "Structure modifiée",
  "org.template": "Modèle de parcours appliqué",
  "template.created": "Modèle créé",
  "template.updated": "Modèle modifié",
  "template.disabled": "Modèle désactivé",
  "template.enabled": "Modèle réactivé",
  "template.applied_linked": "Structures mises à jour depuis un modèle",
  "user.created": "Compte créé",
  "user.updated": "Compte modifié",
  "config.updated": "Parcours ou réglages enregistrés",
  "audio.uploaded": "Fichier audio ajouté",
  "audio.deleted": "Fichier audio supprimé",
  "callback.created": "Demande de rappel créée",
  "callback.status": "Rappel mis à jour",
  "callback.deleted": "Rappel supprimé",
  "activity.cleared": "Statistiques et rappels effacés",
};

export function createAdminPages(ctx) {
  const cache = { orgs: null, users: null, usersScope: undefined, audit: null, auditScope: undefined, totp: null, loading: new Set() };

  async function load(key, loader) {
    if (cache.loading.has(key)) return;
    cache.loading.add(key);
    try {
      await loader();
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      cache.loading.delete(key);
      ctx.refresh();
    }
  }

  const loading = `<div class="loading-block" role="status"><span class="spinner" aria-hidden="true"></span>Chargement…</div>`;

  function invalidate() {
    cache.orgs = null;
    cache.users = null;
    cache.audit = null;
  }

  /* ---------------- Structures ---------------- */
  function renderStructures() {
    if (!cache.orgs) {
      void load("orgs", async () => { cache.orgs = (await api.get("/api/orgs")).organizations; });
      return pageHeading("Structures", "Chaque administration dispose de son propre parcours, de ses comptes et de ses statistiques.") + loading;
    }
    const current = ctx.organizationId();
    return `${pageHeading("Structures", "Chaque administration dispose de son propre parcours, de ses comptes et de ses statistiques.")}
      <section class="panel"><div class="panel-heading"><div><h2>Ajouter une structure</h2><p>Rattachez-la à un modèle : son parcours (accueil, horaires, menu) est prêt dès la création, à son nom. Textes à faire valider par l’administration.</p></div></div>
        <form id="org-create-form" class="inline-form org-form"><label>Nom de la structure<input name="name" required minlength="2" maxlength="120" placeholder="Mairie de la Commune III"></label><label>Modèle de parcours<select name="templateId" required><option value="" disabled selected>Choisir un modèle</option>${templateOptions(null)}<option value="__blank">Parcours vierge</option></select></label><button class="button button-primary" type="submit">Créer la structure</button></form></section>
      <section class="panel"><div class="panel-heading"><div><h2>Structures <span class="count-chip">${cache.orgs.length}</span></h2><p>Ouvrez une structure pour voir et modifier son parcours, ses rappels et ses rapports.</p></div></div>
        ${cache.orgs.length ? `<div class="table-scroll"><table><thead><tr><th>Structure</th><th>Modèle</th><th>Comptes</th><th>Appels (30 j)</th><th>Rappels en attente</th><th>État</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${cache.orgs.map((org) => `<tr class="${org.id === current ? "row-current" : ""}"><td><strong>${escapeHtml(org.name)}</strong>${org.id === current ? ` <span class="subtle-badge">affichée</span>` : ""}</td><td><select class="table-select" data-template-org="${escapeAttr(org.id)}" aria-label="Modèle de parcours de ${escapeAttr(org.name)}">${org.template_id ? "" : `<option value="" selected>Aucun</option>`}${templateOptions(org.template_id)}</select></td><td>${org.users}</td><td>${org.calls}</td><td>${org.pending_callbacks}</td><td><span class="state-pill ${org.active ? "on" : "off"}">${org.active ? "Active" : "Désactivée"}</span></td><td class="table-actions"><button class="small-action" data-action="org-open" data-id="${escapeAttr(org.id)}" ${org.active ? "" : "disabled"}>Ouvrir</button><button class="small-action" data-action="org-rename" data-id="${escapeAttr(org.id)}">Renommer</button><button class="small-action ${org.active ? "danger-text" : ""}" data-action="org-toggle" data-id="${escapeAttr(org.id)}">${org.active ? "Désactiver" : "Réactiver"}</button></td></tr>`).join("")}</tbody></table></div>` : emptyState("Aucune structure", "Créez la première structure ci-dessus.")}</section>`;
  }

  /** Modèles actifs groupés par type ; un modèle désactivé encore suivi reste affiché, non choisissable. */
  function templateOptions(selectedId) {
    const all = ctx.templates();
    const selected = all.find((template) => template.id === selectedId);
    const retired = selected && !selected.active
      ? `<option value="${escapeAttr(selected.id)}" selected disabled>${escapeHtml(selected.name)} (désactivé)</option>`
      : "";
    return retired + groupTemplates(all.filter((template) => template.active)).map((group) => `<optgroup label="${escapeAttr(group.label)}">${group.templates.map((template) => `<option value="${escapeAttr(template.id)}" ${template.id === selectedId ? "selected" : ""}>${escapeHtml(template.name)}</option>`).join("")}</optgroup>`).join("");
  }

  /* ---------------- Utilisateurs ---------------- */
  function usersScope() {
    const user = ctx.user();
    if (user.role !== "super_admin") return user.organizationId;
    return cache.usersScope === undefined ? ctx.organizationId() : cache.usersScope;
  }

  function assignableRoles(scope) {
    const user = ctx.user();
    if (user.role === "super_admin") return scope === null ? ["super_admin"] : ORG_ROLES;
    return ORG_ROLES;
  }

  function renderUsers() {
    const user = ctx.user();
    const scope = usersScope();
    if (!cache.users || cache.users.scope !== scope) {
      void load("users", async () => {
        const query = scope === null ? "" : `?organizationId=${encodeURIComponent(scope)}`;
        const { users } = await api.get(`/api/users${query}`);
        cache.users = { scope, list: scope === null ? users.filter((item) => item.role === "super_admin") : users };
      });
      return pageHeading("Utilisateurs", "Comptes et rôles d’accès au SVI.") + loading;
    }
    const orgs = ctx.organizations();
    const scopeName = scope === null ? "Super-administrateurs" : orgs.find((org) => org.id === scope)?.name ?? "Structure";
    const roles = assignableRoles(scope);
    const scopeSelect = user.role === "super_admin"
      ? `<label class="period-select">Afficher<select id="users-scope"><option value="__super" ${scope === null ? "selected" : ""}>Super-administrateurs</option>${orgs.map((org) => `<option value="${escapeAttr(org.id)}" ${org.id === scope ? "selected" : ""}>${escapeHtml(org.name)}</option>`).join("")}</select></label>`
      : "";
    return `${pageHeading("Utilisateurs", `Comptes de ${escapeHtml(scopeName)}. Chaque personne reçoit un mot de passe provisoire à changer à la première connexion.`, scopeSelect)}
      <div class="role-legend">${roles.map((role) => `<div class="role-card role-${role}"><strong>${ROLE_LABELS[role]}</strong><span>${roleDescription(role)}</span></div>`).join("")}</div>
      <section class="panel"><div class="panel-heading"><div><h2>Ajouter un compte</h2><p>Le mot de passe provisoire est à remettre par un canal sûr (en main propre, SMS séparé de l’e-mail).</p></div></div>
        <form id="user-create-form" class="user-form">
          <label>Nom complet<input name="name" required maxlength="80" placeholder="Aminata Traoré"></label>
          <label>Adresse e-mail<input name="email" type="email" required maxlength="254" placeholder="a.traore@exemple.ml"></label>
          <label>Rôle<select name="role">${roles.map((role) => `<option value="${role}">${ROLE_LABELS[role]}</option>`).join("")}</select></label>
          <label>Mot de passe provisoire<span class="password-row"><input name="password" required minlength="12" maxlength="200" value="${escapeAttr(generatePassword())}" autocomplete="off"><button type="button" class="small-action" data-action="regen-password">Générer</button></span></label>
          <button class="button button-primary" type="submit">Créer le compte</button>
        </form></section>
      <section class="panel"><div class="panel-heading"><div><h2>Comptes <span class="count-chip">${cache.users.list.length}</span></h2><p>Désactiver un compte le déconnecte immédiatement.</p></div></div>
        ${cache.users.list.length ? `<div class="table-scroll"><table><thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>Double auth.</th><th>Dernière connexion</th><th>État</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${cache.users.list.map((item) => userRow(item, roles)).join("")}</tbody></table></div>` : emptyState("Aucun compte", "Créez le premier compte de cette structure ci-dessus.")}</section>`;
  }

  function userRow(item, roles) {
    const self = item.id === ctx.user().id;
    const roleCell = self || item.role === "super_admin"
      ? `<span class="role-pill role-${item.role}">${ROLE_LABELS[item.role]}</span>`
      : `<label class="sr-only" for="role-${item.id}">Rôle de ${escapeHtml(item.name)}</label><select class="role-select" id="role-${item.id}" data-user-role="${escapeAttr(item.id)}">${roles.map((role) => `<option value="${role}" ${role === item.role ? "selected" : ""}>${ROLE_LABELS[role]}</option>`).join("")}</select>`;
    return `<tr><td><strong>${escapeHtml(item.name)}</strong>${self ? ` <span class="subtle-badge">vous</span>` : ""}${item.mustChangePassword ? `<br><small class="muted">Mot de passe provisoire</small>` : ""}</td><td>${escapeHtml(item.email)}</td><td>${roleCell}</td><td>${item.totpEnabled ? "Activée" : "—"}</td><td>${item.lastLoginAt ? formatDateTime(item.lastLoginAt) : "Jamais"}</td><td><span class="state-pill ${item.active ? "on" : "off"}">${item.active ? "Actif" : "Désactivé"}</span></td><td class="table-actions">${self ? "" : `<button class="small-action" data-action="user-reset" data-id="${escapeAttr(item.id)}">Nouveau mot de passe</button><button class="small-action ${item.active ? "danger-text" : ""}" data-action="user-toggle" data-id="${escapeAttr(item.id)}">${item.active ? "Désactiver" : "Réactiver"}</button>`}</td></tr>`;
  }

  function roleDescription(role) {
    return {
      super_admin: "Toutes les structures, création des structures et des comptes.",
      org_admin: "Parcours, audio, extensions, comptes et rappels de sa structure.",
      supervisor: "Consulte le parcours, les rapports et les rappels, sans rien modifier.",
      agent: "Traite les demandes de rappel de sa structure.",
    }[role];
  }

  /* ---------------- Journal ---------------- */
  function renderAudit() {
    const user = ctx.user();
    const scope = user.role === "super_admin" ? (cache.auditScope === undefined ? "" : cache.auditScope) : user.organizationId;
    if (!cache.audit || cache.audit.scope !== scope) {
      void load("audit", async () => {
        const query = scope ? `?organizationId=${encodeURIComponent(scope)}` : "";
        cache.audit = { scope, entries: (await api.get(`/api/audit${query}`)).entries };
      });
      return pageHeading("Journal d’activité", "Qui a fait quoi, et quand.") + loading;
    }
    const orgs = ctx.organizations();
    const filter = user.role === "super_admin"
      ? `<label class="period-select">Structure<select id="audit-scope"><option value="">Toutes</option>${orgs.map((org) => `<option value="${escapeAttr(org.id)}" ${org.id === scope ? "selected" : ""}>${escapeHtml(org.name)}</option>`).join("")}</select></label>`
      : "";
    return `${pageHeading("Journal d’activité", "Connexions, modifications et accès sensibles des 12 derniers mois (200 derniers événements).", filter)}
      <section class="panel">${cache.audit.entries.length ? `<div class="table-scroll"><table class="audit-table"><thead><tr><th>Date</th><th>Événement</th><th>Compte</th>${user.role === "super_admin" ? "<th>Structure</th>" : ""}<th>Détails</th><th>Adresse IP</th></tr></thead><tbody>${cache.audit.entries.map((entry) => `<tr class="${/failed|locked/.test(entry.action) ? "row-alert" : ""}"><td>${formatDateTime(entry.createdAt)}</td><td>${escapeHtml(AUDIT_LABELS[entry.action] ?? entry.action)}</td><td>${escapeHtml(entry.email ?? "—")}</td>${user.role === "super_admin" ? `<td>${escapeHtml(entry.organization ?? "—")}</td>` : ""}<td class="audit-details">${escapeHtml(describeDetails(entry.details))}</td><td>${escapeHtml(entry.ip ?? "")}</td></tr>`).join("")}</tbody></table></div>` : emptyState("Aucun événement", "Les connexions et modifications apparaîtront ici.")}</section>`;
  }

  function describeDetails(details = {}) {
    const parts = [];
    if (details.email) parts.push(details.email);
    if (details.role) parts.push(ROLE_LABELS[details.role] ?? details.role);
    if (details.name) parts.push(details.name);
    if (details.fileName) parts.push(details.fileName);
    if (typeof details.structures === "number") parts.push(`${details.structures} structure${details.structures > 1 ? "s" : ""}`);
    if (details.status) parts.push(details.status === "completed" ? "terminé" : "à traiter");
    if (details.active === false) parts.push("désactivé");
    if (details.passwordReset) parts.push("mot de passe réinitialisé");
    if (details.reason) parts.push(details.reason);
    return parts.join(", ");
  }

  /* ---------------- Mon compte ---------------- */
  function renderAccount() {
    const user = ctx.user();
    const totp = cache.totp;
    return `${pageHeading("Mon compte", `${escapeHtml(user.name)} · ${escapeHtml(user.email)}`, `<span class="role-pill role-${user.role}">${ROLE_LABELS[user.role]}</span>`)}
      <div class="settings-grid">
        <section class="panel"><div class="panel-heading"><div><h2>Changer de mot de passe</h2><p>Les autres sessions ouvertes avec ce compte seront fermées.</p></div></div>
          <form id="account-password-form" class="form-stack"><input type="hidden" name="email" autocomplete="username" value="${escapeAttr(user.email)}"><label>Mot de passe actuel<input name="current" type="password" autocomplete="current-password" required></label><label>Nouveau mot de passe<input name="next" type="password" autocomplete="new-password" required minlength="12"></label><label>Confirmer<input name="confirm" type="password" autocomplete="new-password" required minlength="12"></label><p class="field-hint">12 caractères minimum, avec au moins trois types parmi : minuscules, majuscules, chiffres, symboles.</p><button class="button button-primary" type="submit">Changer le mot de passe</button></form></section>
        <section class="panel"><div class="panel-heading"><div><h2>Double authentification</h2><p>Un code à 6 chiffres, généré par une application sur votre téléphone, est demandé à chaque connexion.</p></div><span class="state-pill ${user.totpEnabled ? "on" : "off"}">${user.totpEnabled ? "Activée" : "Désactivée"}</span></div>
          ${user.totpEnabled
            ? `<form id="totp-disable-form" class="form-stack"><input type="hidden" name="email" autocomplete="username" value="${escapeAttr(user.email)}"><label>Mot de passe, pour confirmer<input name="password" type="password" autocomplete="current-password" required></label><button class="button button-danger-outline" type="submit">Désactiver la double authentification</button></form>`
            : totp
              ? `<ol class="totp-steps"><li>Installez Google Authenticator, Microsoft Authenticator ou une application équivalente.</li><li>Ajoutez un compte avec cette clé : <code class="totp-secret">${escapeHtml(totp.secret.replace(/(.{4})/g, "$1 ").trim())}</code></li><li>Saisissez le code affiché par l’application.</li></ol><form id="totp-enable-form" class="inline-form"><label>Code à 6 chiffres<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><button class="button button-primary" type="submit">Activer</button></form>`
              : `<p class="field-hint">${user.role === "super_admin" ? "Fortement recommandée pour le super-administrateur, qui a accès à toutes les structures." : "Recommandée pour protéger l’accès aux numéros de rappel."}</p><button class="button button-primary" data-action="totp-setup">Configurer la double authentification</button>`}
        </section>
      </div>`;
  }

  function pageHeading(title, intro, aside = "") {
    return `<section class="page-heading"><div><h1>${title}</h1><p class="muted">${intro}</p></div>${aside ? `<div class="heading-actions">${aside}</div>` : ""}</section>`;
  }

  /* ---------------- Actions ---------------- */
  async function handleClick(action, button) {
    const id = button.dataset.id;
    try {
      if (action === "org-open") {
        await ctx.switchOrganization(id);
        ctx.navigate("accueil");
      }
      if (action === "org-rename") {
        const org = cache.orgs.find((item) => item.id === id);
        const name = globalThis.prompt("Nouveau nom de la structure :", org?.name ?? "");
        if (name && name.trim() && name.trim() !== org.name) {
          await api.patch(`/api/orgs/${id}`, { name: name.trim() });
          invalidate();
          await ctx.reloadSession();
          showToast("Structure renommée.");
        }
      }
      if (action === "org-toggle") {
        const org = cache.orgs.find((item) => item.id === id);
        const message = org.active
          ? `Désactiver « ${org.name} » ? Ses comptes seront déconnectés et ne pourront plus se connecter. Les données sont conservées.`
          : `Réactiver « ${org.name} » ?`;
        if (globalThis.confirm(message)) {
          await api.patch(`/api/orgs/${id}`, { active: !org.active });
          invalidate();
          await ctx.reloadSession();
          showToast(org.active ? "Structure désactivée." : "Structure réactivée.");
        }
      }
      if (action === "regen-password") {
        const input = button.closest("form").querySelector("[name=password]");
        input.value = generatePassword();
        input.focus();
      }
      if (action === "user-reset") {
        const target = cache.users.list.find((item) => item.id === id);
        if (globalThis.confirm(`Attribuer un nouveau mot de passe provisoire à ${target.name} ? Ses sessions seront fermées et son compte déverrouillé.`)) {
          const password = generatePassword();
          await api.patch(`/api/users/${id}`, { password });
          cache.users = null;
          showCredentials(target.name, target.email, password);
        }
      }
      if (action === "user-toggle") {
        const target = cache.users.list.find((item) => item.id === id);
        if (!target.active || globalThis.confirm(`Désactiver le compte de ${target.name} ? Il sera déconnecté immédiatement.`)) {
          await api.patch(`/api/users/${id}`, { active: !target.active });
          cache.users = null;
          showToast(target.active ? "Compte désactivé." : "Compte réactivé.");
        }
      }
      if (action === "totp-setup") {
        cache.totp = await api.post("/api/auth/totp/setup");
      }
      ctx.refresh();
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  function showCredentials(name, email, password) {
    ctx.showOverlay(`<div class="modal-backdrop" data-action="dismiss-about"><section class="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="cred-title"><button class="modal-close" data-action="dismiss-about" aria-label="Fermer">×</button><span class="result-icon info-result" aria-hidden="true">✓</span><h2 id="cred-title">Accès de ${escapeHtml(name)}</h2><p>Remettez ces informations par un canal sûr. Le mot de passe devra être changé à la première connexion et ne sera plus affiché.</p><dl class="credentials"><dt>Adresse</dt><dd>${escapeHtml(location.origin)}</dd><dt>E-mail</dt><dd>${escapeHtml(email)}</dd><dt>Mot de passe provisoire</dt><dd><code>${escapeHtml(password)}</code></dd></dl><button class="button button-primary" data-action="dismiss-about">J’ai transmis ces informations</button></section></div>`, ".confirm-modal .button-primary");
  }

  async function handleSubmit(form, data) {
    try {
      if (form.id === "org-create-form") {
        const choice = data.get("templateId");
        const { organization } = await api.post("/api/orgs", { name: data.get("name"), templateId: choice === "__blank" ? null : choice });
        invalidate();
        await ctx.reloadSession();
        const template = ctx.templates().find((item) => item.id === organization.template_id);
        showToast(template ? `Structure « ${organization.name} » créée avec le modèle ${template.name}.` : `Structure « ${organization.name} » créée.`);
      }
      if (form.id === "user-create-form") {
        const scope = usersScope();
        const role = data.get("role");
        const { user } = await api.post("/api/users", {
          name: data.get("name"), email: data.get("email"), role, organizationId: role === "super_admin" ? null : scope,
          password: data.get("password"),
        });
        cache.users = null;
        showCredentials(user.name, user.email, data.get("password"));
      }
      if (form.id === "account-password-form") {
        if (data.get("next") !== data.get("confirm")) throw new Error("Les deux mots de passe ne correspondent pas.");
        await api.post("/api/auth/password", { currentPassword: data.get("current"), newPassword: data.get("next") });
        form.reset();
        showToast("Mot de passe changé. Les autres sessions ont été fermées.");
      }
      if (form.id === "totp-enable-form") {
        await api.post("/api/auth/totp/enable", { code: data.get("code") });
        cache.totp = null;
        await ctx.reloadSession();
        showToast("Double authentification activée.");
      }
      if (form.id === "totp-disable-form") {
        await api.post("/api/auth/totp/disable", { password: data.get("password") });
        await ctx.reloadSession();
        showToast("Double authentification désactivée.");
      }
      ctx.refresh();
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  async function handleChange(target) {
    if (target.dataset.templateOrg) {
      const org = cache.orgs?.find((item) => item.id === target.dataset.templateOrg);
      const template = ctx.templates().find((item) => item.id === target.value && item.active);
      if (!org || !template) return;
      if (!globalThis.confirm(`Rattacher « ${org.name} » au modèle ${template.name} ? L’accueil, les horaires et le menu de son parcours seront remplacés ; ses langues, extensions, fichiers audio et statistiques sont conservés.`)) {
        target.value = org.template_id ?? "";
        return;
      }
      try {
        await api.post(`/api/orgs/${encodeURIComponent(org.id)}/template`, { templateId: template.id });
        org.template_id = template.id;
        if (org.id === ctx.organizationId()) await ctx.reloadOrganization();
        showToast(`« ${org.name} » suit maintenant le modèle ${template.name}.`);
      } catch (error) {
        target.value = org.template_id ?? "";
        showToast(error.message, "error");
      }
      ctx.refresh();
      return;
    }
    if (target.id === "users-scope") {
      cache.usersScope = target.value === "__super" ? null : target.value;
      ctx.refresh();
    }
    if (target.id === "audit-scope") {
      cache.auditScope = target.value;
      ctx.refresh();
    }
    if (target.matches("[data-user-role]")) {
      try {
        await api.patch(`/api/users/${target.dataset.userRole}`, { role: target.value });
        cache.users = null;
        showToast("Rôle modifié.");
      } catch (error) {
        showToast(error.message, "error");
      }
      ctx.refresh();
    }
  }

  return {
    renderStructures, renderUsers, renderAudit, renderAccount, handleClick, handleSubmit, handleChange, invalidate,
    forms: ["org-create-form", "user-create-form", "account-password-form", "totp-enable-form", "totp-disable-form"],
    actions: ["org-open", "org-rename", "org-toggle", "regen-password", "user-reset", "user-toggle", "totp-setup"],
  };
}
