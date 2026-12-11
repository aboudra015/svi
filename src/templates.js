import { createInitialState, updateFlowConfig, updateOpeningHours } from "./domain.js";

/** Types de modèles, dans l'ordre d'affichage. */
export const TEMPLATE_CATEGORIES = Object.freeze([
  { id: "sante", label: "Santé" },
  { id: "administratif", label: "Service administratif" },
  { id: "etat_civil", label: "État civil" },
]);
const CATEGORY_IDS = TEMPLATE_CATEGORIES.map((category) => category.id);

export function categoryLabel(id) {
  return TEMPLATE_CATEGORIES.find((category) => category.id === id)?.label ?? "Autre";
}

/**
 * Modèles de parcours prêts à l'emploi, pour démontrer rapidement le SVI à une administration.
 * Les textes sont des exemples génériques : horaires, pièces à fournir et destinations
 * doivent être validés par l'administration concernée avant toute mise en service.
 */

const info = (key, label, destination, message) => ({ key, label, destination, action: "information", message });
const transfer = (key, label, destination, message = "") => ({ key, label, destination, action: "transfert", message });
const callback = (key, label = "Demander un rappel", destination = "Rappel par un agent") =>
  ({ key, label, destination, action: "rappel", message: "" });
const submenu = (key, label, destination, children) => ({ key, label, destination, action: "sousmenu", message: "", children });

export const FLOW_TEMPLATES = Object.freeze([
  {
    id: "mairie",
    category: "administratif",
    name: "Mairie",
    description: "État civil, services techniques et rappel",
    config: {
      organization: "Mairie de la Commune",
      greeting: "Bienvenue à la mairie. Pour parler à un agent à tout moment, tapez 0.",
      openingTime: "07:30",
      closingTime: "16:00",
      services: [
        submenu("1", "État civil", "Service de l’état civil", [
          info("1", "Pièces à fournir", "Service de l’état civil",
            "Les pièces à fournir dépendent de l’acte demandé. Munissez-vous de votre pièce d’identité et, si vous l’avez, d’une ancienne copie de l’acte."),
          transfer("2", "Célébration des mariages", "Bureau des mariages"),
          transfer("3", "Suivi d’une demande", "Service de l’état civil"),
        ]),
        transfer("2", "Urbanisme et services techniques", "Services techniques"),
        callback("3"),
      ],
    },
  },
  {
    id: "etat-civil",
    category: "etat_civil",
    name: "Centre d’état civil",
    description: "Naissances, copies d’actes, suivi de dossier",
    config: {
      organization: "Centre principal d’état civil",
      greeting: "Bienvenue au centre d’état civil. Pour parler à un agent à tout moment, tapez 0.",
      openingTime: "08:00",
      closingTime: "16:00",
      services: [
        info("1", "Déclarer une naissance", "Guichet des déclarations",
          "Une naissance se déclare au centre d’état civil du lieu de naissance. Présentez-vous au guichet des déclarations avec les pièces indiquées par le centre."),
        submenu("2", "Copies et extraits d’actes", "Guichet de délivrance", [
          info("1", "Délais de délivrance", "Guichet de délivrance",
            "Le délai de délivrance d’une copie dépend du registre concerné. L’agent du guichet vous indiquera la date de retrait."),
          transfer("2", "Retrait d’une copie", "Guichet de délivrance"),
        ]),
        callback("3", "Être rappelé au sujet d’un dossier"),
      ],
    },
  },
  {
    id: "impots",
    category: "administratif",
    name: "Centre des impôts",
    description: "Échéances, paiement, accueil des contribuables",
    config: {
      organization: "Centre des impôts",
      greeting: "Bienvenue au centre des impôts. Pour parler à un agent à tout moment, tapez 0.",
      openingTime: "08:00",
      closingTime: "16:00",
      services: [
        info("1", "Échéances de déclaration", "Accueil des contribuables",
          "Les échéances de déclaration sont publiées par l’administration fiscale. Pour votre situation particulière, choisissez de parler à un agent."),
        submenu("2", "Paiements et quittances", "Recette des impôts", [
          transfer("1", "Paiement d’un impôt", "Recette des impôts"),
          transfer("2", "Duplicata de quittance", "Recette des impôts"),
        ]),
        callback("3"),
      ],
    },
  },
  {
    id: "caisse-sociale",
    category: "administratif",
    name: "Caisse de sécurité sociale",
    description: "Employeurs, assurés, pensions et prestations",
    config: {
      organization: "Caisse de sécurité sociale",
      greeting: "Bienvenue à la caisse de sécurité sociale. Pour parler à un agent à tout moment, tapez 0.",
      openingTime: "08:00",
      closingTime: "16:00",
      services: [
        submenu("1", "Immatriculation et cotisations", "Service du recouvrement", [
          transfer("1", "Vous êtes employeur", "Service des employeurs"),
          transfer("2", "Vous êtes travailleur", "Service des assurés"),
        ]),
        submenu("2", "Pensions et prestations", "Service des prestations", [
          info("1", "Constituer un dossier de pension", "Service des pensions",
            "La liste des pièces du dossier de pension est disponible auprès du service des pensions. Un agent peut vous la préciser."),
          info("2", "Prestations familiales", "Service des prestations",
            "Les prestations familiales sont versées selon le calendrier de la caisse. Pour un dossier particulier, parlez à un agent."),
          transfer("3", "Date de paiement", "Service des paiements"),
        ]),
        callback("3"),
      ],
    },
  },
  {
    id: "inps",
    category: "administratif",
    name: "INPS",
    description: "Employeurs, pensions, prestations familiales, AMO",
    config: {
      organization: "Institut National de Prévoyance Sociale (INPS)",
      greeting: "Bienvenue à l’Institut National de Prévoyance Sociale. Pour parler à un agent à tout moment, tapez 0.",
      openingTime: "08:00",
      closingTime: "16:00",
      services: [
        submenu("1", "Employeurs et cotisations", "Service des employeurs", [
          info("1", "Immatriculer une entreprise", "Service des employeurs",
            "L’immatriculation de l’entreprise et de ses salariés se fait auprès de l’INPS. Le service des employeurs vous indiquera les pièces à fournir."),
          transfer("2", "Déclaration et paiement des cotisations", "Service du recouvrement"),
          transfer("3", "Déclarer un accident du travail", "Service des risques professionnels"),
        ]),
        submenu("2", "Assurés : pensions et prestations", "Service des prestations", [
          info("1", "Pension de retraite", "Service des pensions",
            "La demande de pension de retraite se dépose auprès de l’INPS. Un agent peut vous préciser les pièces à fournir et le délai de traitement."),
          info("2", "Prestations familiales et maternité", "Service des prestations",
            "Les prestations familiales et de maternité sont versées aux assurés selon le calendrier de l’INPS. Pour un dossier particulier, parlez à un agent."),
          info("3", "Assurance maladie obligatoire (AMO)", "Service de l’AMO",
            "L’INPS gère l’assurance maladie obligatoire des travailleurs du secteur privé. Pour votre carte ou vos droits, parlez à un agent."),
        ]),
        callback("3", "Être rappelé au sujet d’un dossier"),
      ],
    },
  },
  {
    id: "hopital",
    category: "sante",
    name: "Hôpital",
    description: "Rendez-vous, visites, rappel — sans triage médical",
    config: {
      organization: "Hôpital",
      greeting: "Bienvenue à l’hôpital. En cas d’urgence vitale, raccrochez et composez le 15. Pour parler à un agent, tapez 0.",
      openingTime: "07:30",
      closingTime: "16:30",
      services: [
        transfer("1", "Prendre un rendez-vous de consultation", "Bureau des rendez-vous"),
        info("2", "Visites aux patients", "Accueil",
          "Les horaires de visite sont affichés à l’accueil de chaque service. Présentez-vous à l’accueil principal."),
        callback("3", "Être rappelé par l’accueil", "Accueil"),
      ],
    },
  },
]);

/**
 * Applique un modèle : remplace l'organisation, l'accueil, les horaires et le menu.
 * Les langues, jours fériés, extensions, fichiers audio, rappels et statistiques sont conservés.
 * `template` est un modèle ou son identifiant (cherché dans `list`).
 */
export function applyTemplate(state, template, list = FLOW_TEMPLATES) {
  const found = typeof template === "string" ? list.find((item) => item.id === template) : template;
  if (!found?.config) throw new TypeError("Modèle inconnu.");
  const config = structuredClone(found.config);
  state.config.organization = config.organization;
  state.config.greeting = config.greeting;
  state.config.openingTime = config.openingTime;
  state.config.closingTime = config.closingTime;
  state.config.services = config.services.map((service) => ({ children: [], ...service }));
  return found;
}

const clean = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Vérifie un modèle saisi (création ou modification) et renvoie sa forme normalisée.
 * Lève une TypeError en français si un champ est invalide.
 */
export function validateTemplateInput(input) {
  const name = clean(input?.name, 60);
  if (name.length < 2) throw new TypeError("Le nom du modèle doit contenir au moins 2 caractères.");
  if (!CATEGORY_IDS.includes(input?.category)) throw new TypeError("Choisissez le type du modèle.");
  const description = clean(input?.description, 120);
  const config = input?.config ?? {};
  const state = createInitialState();
  updateFlowConfig(state, { organization: config.organization, greeting: config.greeting, services: config.services });
  updateOpeningHours(state, config.openingTime, config.closingTime);
  return {
    name,
    category: input.category,
    description,
    config: {
      organization: state.config.organization,
      greeting: state.config.greeting,
      openingTime: state.config.openingTime,
      closingTime: state.config.closingTime,
      services: state.config.services,
    },
  };
}

/** Regroupe des modèles par type, dans l'ordre des types puis par nom. Les groupes vides sont omis. */
export function groupTemplates(templates) {
  return TEMPLATE_CATEGORIES.map((category) => ({
    ...category,
    templates: templates
      .filter((template) => template.category === category.id)
      .sort((a, b) => a.name.localeCompare(b.name, "fr")),
  })).filter((group) => group.templates.length);
}
