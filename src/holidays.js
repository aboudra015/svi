/**
 * Jours fériés du Mali.
 *
 * Trois sortes d'entrées :
 * - "fixed"  : même jour chaque année (MM-JJ), par ex. la fête de l'Indépendance le 22 septembre ;
 * - "date"   : date unique (AAAA-MM-JJ), pour les fêtes religieuses dont la date varie
 *              (Korité, Tabaski, Maouloud, Baptême du Prophète, Achoura) et les jours décrétés ;
 * - "easter-monday" : lundi de Pâques, calculé automatiquement chaque année.
 *
 * Les dates des fêtes musulmanes dépendent de l'observation lunaire et de l'annonce officielle :
 * elles doivent être saisies par l'administration chaque année.
 */

export const MAX_HOLIDAYS = 60;

export const DEFAULT_MALI_HOLIDAYS = Object.freeze([
  { kind: "fixed", date: "01-01", label: "Jour de l’An" },
  { kind: "fixed", date: "01-14", label: "Journée de la Souveraineté retrouvée" },
  { kind: "fixed", date: "01-20", label: "Fête de l’Armée" },
  { kind: "fixed", date: "03-26", label: "Journée des Martyrs" },
  { kind: "easter-monday", date: "", label: "Lundi de Pâques" },
  { kind: "fixed", date: "05-01", label: "Fête du Travail" },
  { kind: "fixed", date: "05-25", label: "Journée de l’Afrique" },
  { kind: "fixed", date: "09-22", label: "Fête de l’Indépendance" },
  { kind: "fixed", date: "12-25", label: "Noël" },
  // Fêtes musulmanes 2027 : dates prévisionnelles (calendrier lunaire), à confirmer
  // par l'annonce officielle et à mettre à jour chaque année.
  { kind: "date", date: "2027-03-06", label: "Nuit du Destin (prévision, à confirmer)" },
  { kind: "date", date: "2027-03-09", label: "Korité (prévision, à confirmer)" },
  { kind: "date", date: "2027-05-17", label: "Tabaski (prévision, à confirmer)" },
  { kind: "date", date: "2027-08-15", label: "Maouloud (prévision, à confirmer)" },
  { kind: "date", date: "2027-08-22", label: "Baptême du Prophète (prévision, à confirmer)" },
]);

/** Dimanche de Pâques (calendrier grégorien, algorithme de Meeus/Jones/Butcher). */
export function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day, 12);
}

export function easterMonday(year) {
  const sunday = easterSunday(year);
  return new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + 1, 12);
}

export function isValidHolidayEntry(entry) {
  if (!entry || typeof entry.label !== "string" || !entry.label.trim()) return false;
  if (entry.kind === "easter-monday") return true;
  if (entry.kind === "fixed") return isValidMonthDay(entry.date);
  if (entry.kind === "date") return isValidIsoDate(entry.date);
  return false;
}

/** Renvoie le libellé du jour férié correspondant à `date` (heure locale), ou null. */
export function holidayOn(holidays, date) {
  if (!Array.isArray(holidays)) return null;
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const isoDate = `${date.getFullYear()}-${monthDay}`;
  for (const entry of holidays) {
    if (entry.kind === "fixed" && entry.date === monthDay) return entry.label;
    if (entry.kind === "date" && entry.date === isoDate) return entry.label;
    if (entry.kind === "easter-monday") {
      const monday = easterMonday(date.getFullYear());
      if (monday.getMonth() === date.getMonth() && monday.getDate() === date.getDate()) return entry.label;
    }
  }
  return null;
}

/** Libellé lisible d'une entrée, pour l'affichage. */
export function describeHolidayDate(entry, year = new Date().getFullYear()) {
  const months = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  if (entry.kind === "easter-monday") {
    const monday = easterMonday(year);
    return `Variable · ${monday.getDate()} ${months[monday.getMonth()]} ${year}`;
  }
  if (entry.kind === "fixed") {
    const [month, day] = entry.date.split("-").map(Number);
    return `Chaque année · ${day} ${months[month - 1]}`;
  }
  const [y, month, day] = entry.date.split("-").map(Number);
  return `${day} ${months[month - 1]} ${y}`;
}

function isValidMonthDay(value) {
  if (typeof value !== "string" || !/^\d{2}-\d{2}$/.test(value)) return false;
  const [month, day] = value.split("-").map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(2024, month, 0).getDate(); // 2024 : année bissextile, accepte le 29 février
}

function isValidIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function pad(value) {
  return String(value).padStart(2, "0");
}
