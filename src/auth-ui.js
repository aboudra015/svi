import { api } from "./api.js";
import { KEYPAD, playDtmf } from "./phone.js";
import { escapeAttr, escapeHtml } from "./ui.js";

/**
 * Écrans d'accès : initialisation (premier super-administrateur), connexion avec double
 * authentification éventuelle, et changement obligatoire du mot de passe provisoire.
 */

const PASSWORD_RULE = "12 caractères minimum, avec au moins trois types parmi : minuscules, majuscules, chiffres, symboles.";

function shell(title, intro, form) {
  return `
    <div class="auth-layout">
      <section class="auth-hero" aria-hidden="true">
        <div class="auth-brand"><span class="brand-mark">s</span><span><strong>svi</strong><small>administrations maliennes</small></span></div>
        <div class="auth-keypad">${KEYPAD.map(([key, letters]) => `<span class="auth-key"><b>${key}</b><small>${letters}</small></span>`).join("")}</div>
        <p class="auth-hero-text">Un menu vocal clair, un agent toujours joignable par le 0.</p>
      </section>
      <section class="auth-panel">
        <div class="auth-card">
          <h1>${title}</h1>
          <p class="auth-intro">${intro}</p>
          ${form}
          <p class="auth-error" role="alert" aria-live="assertive"></p>
        </div>
      </section>
    </div>`;
}

function field(label, name, type = "text", extra = "") {
  return `<label class="auth-field">${label}<input name="${name}" type="${type}" ${extra} required></label>`;
}

function bind(root, onSubmit) {
  const form = root.querySelector("form");
  const error = root.querySelector(".auth-error");
  form.querySelector("input")?.focus();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    error.textContent = "";
    button.disabled = true;
    button.classList.add("is-loading");
    try {
      await onSubmit(new FormData(form), (message) => { error.textContent = message; });
    } catch (failure) {
      error.textContent = failure.message;
      root.querySelector(".auth-card")?.classList.remove("shake");
      void root.querySelector(".auth-card")?.offsetWidth;
      root.querySelector(".auth-card")?.classList.add("shake");
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.classList.remove("is-loading");
      }
    }
  });
}

/** Petit retour sonore et visuel : les touches du clavier décoratif s'allument quand on tape. */
function keypadEcho(root) {
  const keys = [...root.querySelectorAll(".auth-key")];
  root.addEventListener("input", (event) => {
    if (!event.target.matches("input")) return;
    const key = keys[Math.floor(Math.random() * keys.length)];
    key.classList.remove("lit");
    void key.offsetWidth;
    key.classList.add("lit");
  });
  void playDtmf;
}

export function renderSetup(root, onDone) {
  root.innerHTML = shell(
    "Créer le compte super-administrateur",
    "Première mise en service : ce compte gère toutes les structures. Le jeton d’initialisation vous a été remis avec le déploiement ; il ne sert qu’une fois.",
    `<form class="auth-form" novalidate>
      ${field("Jeton d’initialisation", "token", "password", 'autocomplete="off"')}
      ${field("Nom complet", "name", "text", 'autocomplete="name" maxlength="80"')}
      ${field("Adresse e-mail", "email", "email", 'autocomplete="username"')}
      ${field("Mot de passe", "password", "password", 'autocomplete="new-password"')}
      ${field("Confirmer le mot de passe", "confirm", "password", 'autocomplete="new-password"')}
      <p class="auth-hint">${PASSWORD_RULE}</p>
      <button class="button button-primary auth-submit" type="submit">Créer le compte</button>
    </form>`,
  );
  keypadEcho(root);
  bind(root, async (data) => {
    if (data.get("password") !== data.get("confirm")) throw new Error("Les deux mots de passe ne correspondent pas.");
    const { user } = await api.post("/api/setup", {
      token: data.get("token"), name: data.get("name"), email: data.get("email"), password: data.get("password"),
    });
    onDone(user);
  });
}

export function renderLogin(root, onDone, notice = "") {
  root.innerHTML = shell(
    "Connexion",
    notice ? escapeHtml(notice) : "Connectez-vous avec le compte remis par l’administrateur de votre structure.",
    `<form class="auth-form" novalidate>
      ${field("Adresse e-mail", "email", "email", 'autocomplete="username"')}
      ${field("Mot de passe", "password", "password", 'autocomplete="current-password"')}
      <div class="auth-totp" hidden>${field("Code de double authentification", "totp", "text", 'inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"')}<p class="auth-hint">Ouvrez votre application d’authentification et saisissez le code à 6 chiffres.</p></div>
      <button class="button button-primary auth-submit" type="submit">Se connecter</button>
    </form>`,
  );
  keypadEcho(root);
  const totp = root.querySelector(".auth-totp");
  totp.querySelector("input").required = false;
  bind(root, async (data, setError) => {
    try {
      const { user } = await api.post("/api/auth/login", {
        email: data.get("email"),
        password: data.get("password"),
        ...(totp.hidden ? {} : { totp: data.get("totp") }),
      }, { silent401: true });
      onDone(user);
    } catch (error) {
      if (error.data?.mfaRequired) {
        const firstStep = totp.hidden;
        totp.hidden = false;
        totp.querySelector("input").required = true;
        totp.querySelector("input").focus();
        if (firstStep) return setError("");
      }
      throw error;
    }
  });
}

export function renderPasswordChange(root, user, onDone) {
  root.innerHTML = shell(
    "Choisissez votre mot de passe",
    `Bonjour ${escapeHtml(user.name)}. Votre mot de passe actuel est provisoire : remplacez-le par un mot de passe personnel avant de continuer.`,
    `<form class="auth-form" novalidate>
      <input type="hidden" name="email" autocomplete="username" value="${escapeAttr(user.email)}">
      ${field("Mot de passe provisoire", "current", "password", 'autocomplete="current-password"')}
      ${field("Nouveau mot de passe", "next", "password", 'autocomplete="new-password"')}
      ${field("Confirmer le nouveau mot de passe", "confirm", "password", 'autocomplete="new-password"')}
      <p class="auth-hint">${PASSWORD_RULE}</p>
      <button class="button button-primary auth-submit" type="submit">Enregistrer et continuer</button>
    </form>`,
  );
  keypadEcho(root);
  bind(root, async (data) => {
    if (data.get("next") !== data.get("confirm")) throw new Error("Les deux mots de passe ne correspondent pas.");
    await api.post("/api/auth/password", { currentPassword: data.get("current"), newPassword: data.get("next") });
    onDone();
  });
}
