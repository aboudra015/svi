/**
 * Rôles et droits. Le serveur applique ces règles à chaque requête ; l'interface ne fait
 * que masquer ce qu'un rôle ne peut pas faire.
 *
 * - super_admin : toutes les structures, création des structures et des comptes ;
 * - org_admin   : sa structure — parcours, audio, extensions, utilisateurs, rappels, journal ;
 * - supervisor  : sa structure en lecture — parcours, rapports, rappels — et attribution des rappels ;
 * - agent       : prend en charge et traite les demandes de rappel de sa structure (les siennes
 *                 et celles qui ne sont attribuées à personne).
 */

export const ROLES = Object.freeze(["super_admin", "org_admin", "supervisor", "agent"]);
export const ORG_ROLES = Object.freeze(["org_admin", "supervisor", "agent"]);

export const ROLE_LABELS = Object.freeze({
  super_admin: "Super-administrateur",
  org_admin: "Administrateur de structure",
  supervisor: "Superviseur",
  agent: "Agent",
});

const CAPABILITIES = Object.freeze({
  org_admin: [
    "org:read",
    "config:write",
    "audio:write",
    "calls:read",
    "calls:write",
    "callbacks:read",
    "callbacks:create",
    "callbacks:update",
    "callbacks:delete",
    "callbacks:assign",
    "activity:delete",
    "users:manage",
    "audit:read",
  ],
  supervisor: ["org:read", "calls:read", "callbacks:read", "callbacks:assign"],
  agent: ["callbacks:read", "callbacks:update"],
});

export function capabilitiesOf(role) {
  if (role === "super_admin") return ["*"];
  return CAPABILITIES[role] ?? [];
}

/** Le compte `user` peut-il faire `capability` dans la structure `organizationId` ? */
export function can(user, capability, organizationId = null) {
  if (!user || !user.active) return false;
  if (user.role === "super_admin") return true;
  if (organizationId !== null && user.organizationId !== organizationId) return false;
  return capabilitiesOf(user.role).includes(capability);
}

/** Rôles qu'un compte peut attribuer, et dans quelle structure. */
export function canAssignRole(actor, role, organizationId) {
  if (!ROLES.includes(role)) return false;
  if (actor.role === "super_admin") {
    return role === "super_admin" ? organizationId === null : organizationId !== null;
  }
  return actor.role === "org_admin" && ORG_ROLES.includes(role) && organizationId === actor.organizationId;
}

/** Un compte peut-il modifier un autre compte ? (Jamais lui-même rétrogradé ou désactivé.) */
export function canManageUser(actor, target) {
  if (!actor || !target) return false;
  if (actor.role === "super_admin") return true;
  return actor.role === "org_admin" &&
    target.role !== "super_admin" &&
    target.organizationId === actor.organizationId;
}
