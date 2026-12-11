/** Petites fonctions d'affichage partagées par les écrans. */

/** Symbole Jaabi : une bulle de parole qui contient le j ; le point couleur soleil rappelle la touche 0. */
export const LOGO_MARK = '<svg class="brand-logo" viewBox="0 0 120 120" aria-hidden="true" focusable="false"><path class="logo-bubble" d="M36 8h48c15.5 0 28 12.5 28 28v36c0 15.5-12.5 28-28 28H52l-26 16 6-17C17.5 97 8 86 8 72V36C8 20.5 20.5 8 36 8z"/><path class="logo-j" d="M66 46v32c0 11-6 16-16 16"/><circle class="logo-dot" cx="66" cy="27" r="9"/></svg>';

let toastTimer;

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

export function showToast(message, type = "success") {
  let toast = document.querySelector(".toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    document.body.append(toast);
  }
  toast.classList.toggle("toast-error", type === "error");
  toast.textContent = message;
  toast.classList.remove("toast-visible");
  void toast.offsetWidth; // relance l'animation d'entrée
  toast.classList.add("toast-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("toast-visible"), type === "error" ? 5000 : 3000);
}

export function emptyState(title, message) {
  return `<div class="empty-state"><span class="empty-state-icon" aria-hidden="true">◌</span><strong>${title}</strong><span>${message}</span></div>`;
}

export function metricCard(title, value, note, icon) {
  const numeric = typeof value === "number" || /^\d+%?$/.test(String(value));
  const target = String(value).replace("%", "");
  const suffix = String(value).endsWith("%") ? "%" : "";
  return `<article class="kpi-card"><div class="kpi-top"><span>${title}</span><span class="kpi-icon" aria-hidden="true">${icon}</span></div><strong class="kpi-value"${numeric ? ` data-count-to="${escapeAttr(target)}" data-count-suffix="${suffix}"` : ""}>${value}</strong><span class="kpi-note">${note}</span></article>`;
}

export function formatDate(value) {
  return new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

export function formatDateTime(value) {
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function formatBytes(size) {
  if (size < 1024) return `${size} o`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} Ko`;
  return `${(size / (1024 * 1024)).toFixed(1)} Mo`;
}

export function truncate(value, limit) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

export function downloadBlob(content, fileName, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function reducedMotion() {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Compteurs animés des indicateurs (désactivés si l'utilisateur réduit les animations). */
export function animateCounters(root) {
  const counters = root.querySelectorAll("[data-count-to]");
  if (reducedMotion()) return;
  counters.forEach((element) => {
    const target = Number(element.dataset.countTo);
    if (!Number.isFinite(target) || target === 0) return;
    const suffix = element.dataset.countSuffix ?? "";
    const start = performance.now();
    const duration = 650;
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      element.textContent = `${Math.round(target * eased)}${suffix}`;
      if (progress < 1) requestAnimationFrame(step);
    };
    element.textContent = `0${suffix}`;
    requestAnimationFrame(step);
  });
}

/** Mot de passe provisoire lisible (sans caractères ambigus), conforme aux règles du serveur. */
export function generatePassword() {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  const body = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
  return `${body.slice(0, 5)}-${body.slice(5, 10)}-${body.slice(10)}7a`;
}
