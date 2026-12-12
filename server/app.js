import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  CALL_OUTCOMES,
  addCallback,
  createInitialState,
  detectAudioSignature,
  attemptOutcome,
  isValidCallOption,
  normalizeState,
  recordCall,
  removeAudioAsset,
  validateAttemptNote,
} from "../src/domain.js";
import { ROLES, can, canAssignRole, canManageUser } from "../src/permissions.js";
import { applyTemplate, validateTemplateInput } from "../src/templates.js";
import {
  DUMMY_HASH,
  decrypt,
  encrypt,
  hashPassword,
  hashToken,
  newToken,
  newTotpSecret,
  safeEqual,
  totpUri,
  validatePasswordStrength,
  verifyPassword,
  verifyTotp,
} from "./security.js";
import { transaction } from "./db.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_COOKIE = "svi_session";
const SESSION_HOURS = 12;
const LOCK_AFTER_FAILURES = 5;
const LOCK_MINUTES = 15;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    organizationId: row.organization_id,
    mustChangePassword: row.must_change_password,
    totpEnabled: row.totp_enabled,
    active: row.active,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => part.trim().split("=")).filter(([key]) => key)
    .map(([key, ...value]) => [key, decodeURIComponent(value.join("="))]));
}

function cleanName(value, max = 80) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!text) throw new TypeError("Le nom est obligatoire.");
  return text.slice(0, max);
}

function cleanEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) throw new TypeError("Adresse e-mail invalide.");
  return email;
}

function cleanFileName(value) {
  let name = "message-audio";
  try {
    name = decodeURIComponent(String(value ?? ""));
  } catch {
    // nom illisible : valeur par défaut
  }
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, "").trim().slice(0, 120);
  return name || "message-audio";
}

/** Limiteur de tentatives en mémoire (par adresse IP) pour la connexion et l'initialisation. */
function rateLimiter({ max, windowMs }) {
  const hits = new Map();
  return (req, _res, next) => {
    const now = Date.now();
    const key = req.ip ?? "inconnu";
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) hits.set(key, { count: 1, resetAt: now + windowMs });
    else if (++entry.count > max) {
      return next(new HttpError(429, "Trop de tentatives. Réessayez dans quelques minutes."));
    }
    if (hits.size > 10_000) for (const [ip, value] of hits) if (value.resetAt < now) hits.delete(ip);
    next();
  };
}

/**
 * Crée l'application. Options :
 * - pool : connexion PostgreSQL ;
 * - dataKey : clé AES-256 (Buffer de 32 octets) pour les numéros et secrets TOTP ;
 * - setupToken : jeton à usage unique pour créer le premier super-administrateur ;
 * - secureCookies : cookies « Secure » (HTTPS) ;
 * - trustProxy : derrière le proxy de Render.
 */
export function createApp({ pool, dataKey, setupToken = "", secureCookies = true, trustProxy = 1 }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);

  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy": CONTENT_SECURITY_POLICY,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    });
    if (secureCookies) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    next();
  });

  app.get("/healthz", (_req, res) => res.json({ ok: true }));

  /* ---------------- Fichiers de l'interface ---------------- */
  const staticOptions = { dotfiles: "ignore", index: false, fallthrough: true };
  app.get("/", (_req, res) => res.sendFile(path.join(ROOT, "index.html")));
  app.get("/styles.css", (_req, res) => res.sendFile(path.join(ROOT, "styles.css")));
  app.get("/favicon.svg", (_req, res) => res.sendFile(path.join(ROOT, "favicon.svg")));
  app.use("/src", express.static(path.join(ROOT, "src"), staticOptions));
  app.use("/fonts", express.static(path.join(ROOT, "fonts"), { ...staticOptions, maxAge: "30d", immutable: true }));

  /* ---------------- API ---------------- */
  const api = express.Router();
  api.use(express.json({ limit: "1mb" }));

  // Protection CSRF : cookie SameSite=Strict + en-tête obligatoire sur toute requête qui modifie.
  api.use((req, _res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    if (req.get("x-svi-request") !== "1") return next(new HttpError(403, "Requête refusée."));
    const origin = req.get("origin");
    if (origin) {
      let host = null;
      try {
        host = new URL(origin).host;
      } catch {
        // origine illisible (« null », etc.) : refusée ci-dessous
      }
      if (host !== req.get("host")) return next(new HttpError(403, "Origine refusée."));
    }
    next();
  });

  // Session
  api.use(async (req, res, next) => {
    try {
      const token = parseCookies(req.get("cookie"))[SESSION_COOKIE];
      if (!token) return next();
      const { rows } = await pool.query(
        `select u.*, s.token_hash, s.last_seen_at, o.active as organization_active
           from sessions s join users u on u.id = s.user_id
           left join organizations o on o.id = u.organization_id
          where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - interval '2 hours'`,
        [hashToken(token)],
      );
      const row = rows[0];
      if (!row || !row.active || row.organization_active === false) {
        clearSessionCookie(res);
        return next();
      }
      req.sessionHash = row.token_hash;
      req.user = { ...publicUser(row), organizationId: row.organization_id };
      req.userRow = row;
      if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
        await pool.query("update sessions set last_seen_at = now() where token_hash = $1", [row.token_hash]);
      }
      next();
    } catch (error) {
      next(error);
    }
  });

  const audit = (req, action, organizationId = null, details = {}) => pool.query(
    "insert into audit_log (organization_id, user_id, user_email, action, details, ip) values ($1, $2, $3, $4, $5, $6)",
    [organizationId, req.user?.id ?? null, req.user?.email ?? details.email ?? null, action, details, req.ip ?? null],
  );

  function setSessionCookie(res, token) {
    res.append("Set-Cookie", [
      `${SESSION_COOKIE}=${token}`, "HttpOnly", "SameSite=Strict", "Path=/", `Max-Age=${SESSION_HOURS * 3600}`,
      ...(secureCookies ? ["Secure"] : []),
    ].join("; "));
  }

  function clearSessionCookie(res) {
    res.append("Set-Cookie", [`${SESSION_COOKIE}=`, "HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=0",
      ...(secureCookies ? ["Secure"] : [])].join("; "));
  }

  async function openSession(req, res, userId) {
    const token = newToken();
    await pool.query(
      `insert into sessions (token_hash, user_id, expires_at, ip, user_agent)
       values ($1, $2, now() + interval '${SESSION_HOURS} hours', $3, $4)`,
      [hashToken(token), userId, req.ip ?? null, String(req.get("user-agent") ?? "").slice(0, 200)],
    );
    setSessionCookie(res, token);
  }

  const requireAuth = (req, _res, next) => (req.user ? next() : next(new HttpError(401, "Connexion requise.")));
  // Tant que le mot de passe provisoire n'est pas changé, seul le changement de mot de passe est permis.
  const requireReady = (req, _res, next) => (req.user.mustChangePassword
    ? next(new HttpError(403, "Changez votre mot de passe provisoire pour continuer.", { mustChangePassword: true }))
    : next());
  const requireCap = (capability) => (req, _res, next) => {
    const organizationId = req.params.orgId ?? null;
    return can(req.user, capability, organizationId) ? next() : next(new HttpError(403, "Accès refusé."));
  };
  const requireAnyCap = (...capabilities) => (req, _res, next) => {
    const organizationId = req.params.orgId ?? null;
    return capabilities.some((capability) => can(req.user, capability, organizationId))
      ? next()
      : next(new HttpError(403, "Accès refusé."));
  };
  const loginLimiter = rateLimiter({ max: 20, windowMs: 15 * 60_000 });
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /** Modèle actif désigné par `value`, sinon erreur 400. */
  async function activeTemplate(value, executor = pool) {
    if (typeof value !== "string" || !value) throw new TypeError("Choisissez un modèle de parcours.");
    const { rows } = await executor.query("select * from flow_templates where id = $1 and active", [value]);
    if (!rows[0]) throw new TypeError("Modèle de parcours inconnu ou désactivé.");
    return rows[0];
  }

  /** Applique un modèle à une configuration en gardant le nom prononcé de la structure. */
  function configFromTemplate(baseConfig, template, spokenName) {
    const state = { config: structuredClone(baseConfig) };
    applyTemplate(state, template);
    state.config.organization = spokenName;
    return state.config;
  }

  /** Remplace le parcours d'une structure (verrouillée par l'appelant) par celui du modèle. */
  async function applyTemplateToOrganization(client, organization, template) {
    const spokenName = organization.config?.organization || organization.name.slice(0, 80);
    const normalized = normalizeState({
      config: configFromTemplate(organization.config, template, spokenName),
      endpoints: organization.endpoints,
      audioAssets: await audioMetas(organization.id, client),
    });
    await client.query(
      "update organizations set config = $2, template_id = $3, updated_at = now() where id = $1",
      [organization.id, normalized.config, template.id],
    );
    return normalized;
  }

  /** Nom, type et état du modèle suivi par une structure (null sans modèle). */
  async function linkedTemplate(templateId) {
    if (!templateId) return null;
    const { rows } = await pool.query("select id, name, category, active from flow_templates where id = $1", [templateId]);
    return rows[0] ?? null;
  }

  const templateJson = (row) => ({
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    config: row.config,
    active: row.active,
    builtin: row.builtin,
    updatedAt: row.updated_at.toISOString(),
    ...(row.structures === undefined ? {} : { structures: row.structures }),
  });

  /* ---- Rappels : lecture, attribution, droits ---- */
  const CALLBACK_SELECT = `
    select c.*, u.name as assigned_name,
      (select count(*) from callback_events e where e.callback_id = c.id and e.kind = 'attempt')::int as attempt_count,
      (select json_build_object('outcome', e.outcome, 'at', e.created_at) from callback_events e
        where e.callback_id = c.id and e.kind = 'attempt' order by e.created_at desc, e.id desc limit 1) as last_attempt
    from callbacks c left join users u on u.id = c.assigned_to`;

  function callbackJson(row) {
    return {
      id: row.id,
      phone: decrypt(row.phone_encrypted, dataKey),
      reason: row.reason,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      ...(row.completed_at ? { completedAt: row.completed_at.toISOString() } : {}),
      assignedTo: row.assigned_to ? { id: row.assigned_to, name: row.assigned_name } : null,
      attempts: row.attempt_count ?? 0,
      lastAttempt: row.last_attempt ? { outcome: row.last_attempt.outcome, at: new Date(row.last_attempt.at).toISOString() } : null,
    };
  }

  async function loadCallback(orgId, id, executor = pool) {
    const { rows } = await executor.query(`${CALLBACK_SELECT} where c.id = $1 and c.organization_id = $2`, [id, orgId]);
    return rows[0] ? callbackJson(rows[0]) : null;
  }

  /** Comptes de la structure à qui l'on peut confier un rappel. */
  async function assignees(orgId) {
    const { rows } = await pool.query(
      `select id, name, role from users where organization_id = $1 and active and role in ('agent', 'org_admin')
       order by case role when 'agent' then 0 else 1 end, lower(name)`,
      [orgId],
    );
    return rows.map((row) => ({ id: row.id, name: row.name, role: row.role }));
  }

  /** Un agent ne traite que ses rappels et ceux qui ne sont attribués à personne. */
  function mayHandleCallback(user, orgId, row) {
    return can(user, "callbacks:assign", orgId) || !row.assigned_to || row.assigned_to === user.id;
  }

  async function lockCallback(client, orgId, id) {
    const { rows } = await client.query("select * from callbacks where id = $1 and organization_id = $2 for update", [id, orgId]);
    if (!rows[0]) throw new HttpError(404, "Demande de rappel introuvable.");
    return rows[0];
  }

  async function setCallbackStatus(client, row, status, userId) {
    if (row.status === status) return;
    await client.query(
      `update callbacks set status = $2,
         completed_at = case when $2 = 'completed' then now() else null end,
         completed_by = case when $2 = 'completed' then $3::uuid else null end
       where id = $1`,
      [row.id, status, userId],
    );
    await client.query("insert into callback_events (callback_id, user_id, kind, status) values ($1, $2, 'status', $3)", [row.id, userId, status]);
  }

  async function setCallbackAssignee(client, row, assigneeId, userId) {
    if ((row.assigned_to ?? null) === assigneeId) return;
    await client.query("update callbacks set assigned_to = $2, assigned_at = case when $2::uuid is null then null else now() end where id = $1", [row.id, assigneeId]);
    await client.query("insert into callback_events (callback_id, user_id, kind, assignee_id) values ($1, $2, 'assigned', $3)", [row.id, userId, assigneeId]);
  }

  async function loadOrganization(orgId, executor = pool) {
    const { rows } = await executor.query("select * from organizations where id = $1", [orgId]);
    if (!rows[0]) throw new HttpError(404, "Structure introuvable.");
    return rows[0];
  }

  async function audioMetas(orgId, executor = pool) {
    const { rows } = await executor.query(
      "select id, file_name, mime_type, size, uploaded_at from audio_assets where organization_id = $1 order by uploaded_at",
      [orgId],
    );
    return rows.map((row) => ({
      id: row.id, fileName: row.file_name, mimeType: row.mime_type, size: row.size, uploadedAt: row.uploaded_at.toISOString(),
    }));
  }

  /* ---- Initialisation : premier super-administrateur ---- */
  async function superAdminExists() {
    const { rows } = await pool.query("select 1 from users where role = 'super_admin' limit 1");
    return rows.length > 0;
  }

  api.get("/setup", async (_req, res) => {
    res.json({ needed: Boolean(setupToken) && !(await superAdminExists()) });
  });

  api.post("/setup", loginLimiter, async (req, res) => {
    if (!setupToken) throw new HttpError(404, "Initialisation désactivée.");
    if (await superAdminExists()) throw new HttpError(409, "Le super-administrateur existe déjà.");
    if (!safeEqual(String(req.body?.token ?? ""), setupToken)) throw new HttpError(403, "Jeton d’initialisation invalide.");
    const email = cleanEmail(req.body?.email);
    const name = cleanName(req.body?.name);
    validatePasswordStrength(req.body?.password);
    const { rows } = await pool.query(
      `insert into users (email, name, role, password_hash, must_change_password)
       values ($1, $2, 'super_admin', $3, false) returning *`,
      [email, name, await hashPassword(req.body.password)],
    );
    req.user = publicUser(rows[0]);
    await audit(req, "setup.super_admin", null, { email });
    await openSession(req, res, rows[0].id);
    res.status(201).json({ user: publicUser(rows[0]) });
  });

  /* ---- Authentification ---- */
  api.post("/auth/login", loginLimiter, async (req, res) => {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const password = String(req.body?.password ?? "");
    const { rows } = await pool.query(
      `select u.*, o.active as organization_active from users u
       left join organizations o on o.id = u.organization_id where lower(u.email) = $1`,
      [email],
    );
    const user = rows[0];
    const passwordOk = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    const generic = "Identifiants invalides, ou compte verrouillé ou désactivé.";
    if (!user || !user.active || user.organization_active === false) {
      await audit(req, "auth.login_failed", user?.organization_id ?? null, { email: email.slice(0, 254) });
      throw new HttpError(401, generic);
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      await audit(req, "auth.login_locked", user.organization_id, { email });
      throw new HttpError(401, generic);
    }
    const fail = async (reason) => {
      const attempts = user.failed_attempts + 1;
      const lock = attempts >= LOCK_AFTER_FAILURES;
      await pool.query(
        `update users set failed_attempts = $2, locked_until = ${lock ? `now() + interval '${LOCK_MINUTES} minutes'` : "locked_until"} where id = $1`,
        [user.id, lock ? 0 : attempts],
      );
      await audit(req, lock ? "auth.account_locked" : "auth.login_failed", user.organization_id, { email, reason });
    };
    if (!passwordOk) {
      await fail("mot de passe");
      throw new HttpError(401, generic);
    }
    if (user.totp_enabled) {
      const code = req.body?.totp;
      if (!code) throw new HttpError(401, "Code de double authentification requis.", { mfaRequired: true });
      if (!verifyTotp(decrypt(user.totp_secret, dataKey), code)) {
        await fail("code TOTP");
        throw new HttpError(401, "Code de double authentification invalide.", { mfaRequired: true });
      }
    }
    await pool.query("update users set failed_attempts = 0, locked_until = null, last_login_at = now() where id = $1", [user.id]);
    req.user = publicUser(user);
    await audit(req, "auth.login", user.organization_id);
    await openSession(req, res, user.id);
    res.json({ user: publicUser(user) });
  });

  api.post("/auth/logout", async (req, res) => {
    if (req.sessionHash) {
      await pool.query("delete from sessions where token_hash = $1", [req.sessionHash]);
      await audit(req, "auth.logout", req.user.organizationId);
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  api.get("/auth/me", requireAuth, async (req, res) => {
    const { rows } = req.user.role === "super_admin"
      ? await pool.query("select id, name, active from organizations order by lower(name)")
      : await pool.query("select id, name, active from organizations where id = $1", [req.user.organizationId]);
    res.json({ user: req.user, organizations: rows });
  });

  api.post("/auth/password", requireAuth, async (req, res) => {
    const ok = await verifyPassword(String(req.body?.currentPassword ?? ""), req.userRow.password_hash);
    if (!ok) throw new HttpError(400, "Mot de passe actuel incorrect.");
    validatePasswordStrength(req.body?.newPassword);
    if (req.body.newPassword === req.body.currentPassword) throw new TypeError("Choisissez un mot de passe différent de l’actuel.");
    await pool.query("update users set password_hash = $2, must_change_password = false where id = $1",
      [req.user.id, await hashPassword(req.body.newPassword)]);
    await pool.query("delete from sessions where user_id = $1 and token_hash <> $2", [req.user.id, req.sessionHash]);
    await audit(req, "auth.password_changed", req.user.organizationId);
    res.json({ ok: true });
  });

  api.post("/auth/totp/setup", requireAuth, requireReady, async (req, res) => {
    if (req.user.totpEnabled) throw new HttpError(409, "La double authentification est déjà activée.");
    const secret = newTotpSecret();
    await pool.query("update users set totp_pending = $2 where id = $1", [req.user.id, encrypt(secret, dataKey)]);
    res.json({ secret, uri: totpUri(secret, req.user.email) });
  });

  api.post("/auth/totp/enable", requireAuth, requireReady, async (req, res) => {
    const pending = req.userRow.totp_pending;
    if (!pending) throw new HttpError(400, "Commencez par générer une clé.");
    const secret = decrypt(pending, dataKey);
    if (!verifyTotp(secret, req.body?.code)) throw new HttpError(400, "Code invalide : vérifiez l’heure du téléphone et réessayez.");
    await pool.query("update users set totp_secret = $2, totp_pending = null, totp_enabled = true where id = $1",
      [req.user.id, pending]);
    await audit(req, "auth.totp_enabled", req.user.organizationId);
    res.json({ ok: true });
  });

  api.post("/auth/totp/disable", requireAuth, requireReady, async (req, res) => {
    if (!(await verifyPassword(String(req.body?.password ?? ""), req.userRow.password_hash))) {
      throw new HttpError(400, "Mot de passe incorrect.");
    }
    await pool.query("update users set totp_secret = null, totp_pending = null, totp_enabled = false where id = $1", [req.user.id]);
    await audit(req, "auth.totp_disabled", req.user.organizationId);
    res.json({ ok: true });
  });

  /* ---- Structures (super-administrateur) ---- */
  api.get("/orgs", requireAuth, requireReady, requireCap("orgs:manage"), async (_req, res) => {
    const { rows } = await pool.query(`
      select o.id, o.name, o.active, o.created_at, o.template_id,
        (select count(*) from users u where u.organization_id = o.id)::int as users,
        (select count(*) from calls c where c.organization_id = o.id)::int as calls,
        (select count(*) from callbacks b where b.organization_id = o.id and b.status = 'pending')::int as pending_callbacks
      from organizations o order by lower(o.name)`);
    res.json({ organizations: rows });
  });

  api.post("/orgs", requireAuth, requireReady, requireCap("orgs:manage"), async (req, res) => {
    const name = cleanName(req.body?.name, 120);
    if (name.length < 2) throw new TypeError("Le nom de la structure doit contenir au moins 2 caractères.");
    const blank = req.body?.templateId === undefined || req.body?.templateId === null || req.body?.templateId === "";
    const template = blank ? null : await activeTemplate(req.body.templateId);
    const templateId = template?.id ?? null;
    const state = createInitialState();
    state.config.organization = name.slice(0, 80);
    const config = template
      ? normalizeState({ config: configFromTemplate(state.config, template, state.config.organization) }).config
      : state.config;
    try {
      const { rows } = await pool.query(
        `insert into organizations (name, config, endpoints, template_id) values ($1, $2, '[]'::jsonb, $3)
         returning id, name, active, created_at, template_id`,
        [name, config, templateId],
      );
      await audit(req, "org.created", rows[0].id, { name, templateId });
      res.status(201).json({ organization: rows[0] });
    } catch (error) {
      if (error.code === "23505") throw new HttpError(409, "Une structure porte déjà ce nom.");
      throw error;
    }
  });

  api.patch("/orgs/:orgId", requireAuth, requireReady, requireCap("orgs:manage"), async (req, res) => {
    const organization = await loadOrganization(req.params.orgId);
    const name = req.body?.name === undefined ? organization.name : cleanName(req.body.name, 120);
    const active = req.body?.active === undefined ? organization.active : Boolean(req.body.active);
    try {
      const { rows } = await pool.query(
        "update organizations set name = $2, active = $3, updated_at = now() where id = $1 returning id, name, active, created_at, template_id",
        [organization.id, name, active],
      );
      if (!active) {
        await pool.query("delete from sessions where user_id in (select id from users where organization_id = $1)", [organization.id]);
      }
      await audit(req, "org.updated", organization.id, { name, active });
      res.json({ organization: rows[0] });
    } catch (error) {
      if (error.code === "23505") throw new HttpError(409, "Une structure porte déjà ce nom.");
      throw error;
    }
  });

  /* ---- Données d'une structure ---- */
  api.get("/orgs/:orgId/state", requireAuth, requireReady, requireAnyCap("org:read", "callbacks:read"), async (req, res) => {
    const orgId = req.params.orgId;
    const organization = await loadOrganization(orgId);
    const canReadOrg = can(req.user, "org:read", orgId);
    const body = {
      organization: {
        id: organization.id,
        name: organization.name,
        active: organization.active,
        templateId: organization.template_id,
        template: await linkedTemplate(organization.template_id),
      },
      config: organization.config,
      endpoints: canReadOrg ? organization.endpoints : [],
      audioAssets: canReadOrg ? await audioMetas(orgId) : [],
      calls: [],
      callbacks: [],
    };
    if (can(req.user, "calls:read", orgId)) {
      const { rows } = await pool.query(
        "select option, outcome, satisfaction, created_at from calls where organization_id = $1 and created_at > now() - interval '30 days' order by created_at",
        [orgId],
      );
      body.calls = rows.map((row) => ({
        option: row.option,
        outcome: row.outcome,
        createdAt: row.created_at.toISOString(),
        ...(row.satisfaction ? { satisfaction: row.satisfaction } : {}),
      }));
    }
    if (can(req.user, "callbacks:read", orgId)) {
      const { rows } = await pool.query(`${CALLBACK_SELECT} where c.organization_id = $1 order by c.created_at desc limit 500`, [orgId]);
      body.callbacks = rows.map(callbackJson);
    }
    if (can(req.user, "callbacks:assign", orgId)) body.assignees = await assignees(orgId);
    res.json(body);
  });

  api.put("/orgs/:orgId/config", requireAuth, requireReady, requireCap("config:write"), async (req, res) => {
    const orgId = req.params.orgId;
    await loadOrganization(orgId);
    const normalized = normalizeState({
      config: req.body?.config,
      endpoints: req.body?.endpoints,
      audioAssets: await audioMetas(orgId),
    });
    await pool.query("update organizations set config = $2, endpoints = $3, updated_at = now() where id = $1",
      [orgId, normalized.config, JSON.stringify(normalized.endpoints)]);
    await audit(req, "config.updated", orgId, { organization: normalized.config.organization });
    res.json({ config: normalized.config, endpoints: normalized.endpoints });
  });

  api.post("/orgs/:orgId/template", requireAuth, requireReady, requireCap("config:write"), async (req, res) => {
    const orgId = req.params.orgId;
    const result = await transaction(pool, async (client) => {
      const template = await activeTemplate(req.body?.templateId, client);
      const { rows } = await client.query("select * from organizations where id = $1 for update", [orgId]);
      if (!rows[0]) throw new HttpError(404, "Structure introuvable.");
      return { template, normalized: await applyTemplateToOrganization(client, rows[0], template) };
    });
    await audit(req, "org.template", orgId, { templateId: result.template.id, name: result.template.name });
    res.json({ templateId: result.template.id, config: result.normalized.config, endpoints: result.normalized.endpoints });
  });

  /* ---- Modèles de parcours ---- */
  api.get("/templates", requireAuth, requireReady, async (req, res) => {
    const all = req.user.role === "super_admin";
    const { rows } = await pool.query(`
      select t.*${all ? ", (select count(*) from organizations o where o.template_id = t.id)::int as structures" : ""}
      from flow_templates t ${all ? "" : "where t.active"} order by lower(t.name)`);
    res.json({ templates: rows.map(templateJson) });
  });

  api.post("/templates", requireAuth, requireReady, requireCap("templates:manage"), async (req, res) => {
    const input = validateTemplateInput(req.body);
    const slug = input.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "modele";
    const id = `${slug}-${crypto.randomBytes(3).toString("hex")}`;
    try {
      const { rows } = await pool.query(
        `insert into flow_templates (id, name, category, description, config) values ($1, $2, $3, $4, $5)
         returning *, 0 as structures`,
        [id, input.name, input.category, input.description, input.config],
      );
      await audit(req, "template.created", null, { templateId: id, name: input.name });
      res.status(201).json({ template: templateJson(rows[0]) });
    } catch (error) {
      if (error.code === "23505") throw new HttpError(409, "Un modèle porte déjà ce nom.");
      throw error;
    }
  });

  api.patch("/templates/:templateId", requireAuth, requireReady, requireCap("templates:manage"), async (req, res) => {
    const { rows: found } = await pool.query("select * from flow_templates where id = $1", [req.params.templateId]);
    const current = found[0];
    if (!current) throw new HttpError(404, "Modèle introuvable.");
    const body = req.body ?? {};
    const input = validateTemplateInput({
      name: body.name ?? current.name,
      category: body.category ?? current.category,
      description: body.description ?? current.description,
      config: body.config ?? current.config,
    });
    const active = body.active === undefined ? current.active : Boolean(body.active);
    try {
      const { rows } = await pool.query(
        `update flow_templates set name = $2, category = $3, description = $4, config = $5, active = $6, updated_at = now()
         where id = $1 returning *, (select count(*) from organizations o where o.template_id = flow_templates.id)::int as structures`,
        [current.id, input.name, input.category, input.description, input.config, active],
      );
      const action = active === current.active ? "template.updated" : active ? "template.enabled" : "template.disabled";
      await audit(req, action, null, { templateId: current.id, name: input.name });
      res.json({ template: templateJson(rows[0]) });
    } catch (error) {
      if (error.code === "23505") throw new HttpError(409, "Un modèle porte déjà ce nom.");
      throw error;
    }
  });

  api.post("/templates/:templateId/apply-linked", requireAuth, requireReady, requireCap("templates:manage"), async (req, res) => {
    const updated = await transaction(pool, async (client) => {
      const template = await activeTemplate(req.params.templateId, client);
      const { rows } = await client.query("select * from organizations where template_id = $1 order by id for update", [template.id]);
      for (const organization of rows) await applyTemplateToOrganization(client, organization, template);
      return { template, count: rows.length };
    });
    await audit(req, "template.applied_linked", null, { templateId: updated.template.id, name: updated.template.name, structures: updated.count });
    res.json({ updated: updated.count });
  });

  api.post("/orgs/:orgId/calls", requireAuth, requireReady, requireCap("calls:write"), async (req, res) => {
    const { option, outcome, satisfaction = null } = req.body ?? {};
    if (!isValidCallOption(option) || !CALL_OUTCOMES.includes(outcome)) throw new TypeError("Appel invalide.");
    recordCall({ calls: [] }, { option, outcome, satisfaction });
    const { rows } = await pool.query(
      "insert into calls (organization_id, option, outcome, satisfaction) values ($1, $2, $3, $4) returning created_at",
      [req.params.orgId, option, outcome, satisfaction],
    );
    res.status(201).json({ call: { option, outcome, createdAt: rows[0].created_at.toISOString(), ...(satisfaction ? { satisfaction } : {}) } });
  });

  api.post("/orgs/:orgId/callbacks", requireAuth, requireReady, requireCap("callbacks:create"), async (req, res) => {
    const validated = addCallback({ callbacks: [] }, { phone: req.body?.phone, reason: req.body?.reason });
    const { rows } = await pool.query(
      "insert into callbacks (organization_id, phone_encrypted, reason) values ($1, $2, $3) returning id, created_at",
      [req.params.orgId, encrypt(validated.phone, dataKey), validated.reason],
    );
    await audit(req, "callback.created", req.params.orgId, { id: rows[0].id });
    res.status(201).json({
      callback: await loadCallback(req.params.orgId, rows[0].id),
    });
  });

  api.patch("/orgs/:orgId/callbacks/:id", requireAuth, requireReady, requireAnyCap("callbacks:update", "callbacks:assign"), async (req, res) => {
    const { orgId, id } = req.params;
    const body = req.body ?? {};
    const changeStatus = body.status !== undefined;
    const changeAssignee = Object.hasOwn(body, "assignedTo");
    if (!changeStatus && !changeAssignee) throw new TypeError("Rien à modifier.");
    if (changeStatus && !["pending", "completed"].includes(body.status)) throw new TypeError("Statut de rappel invalide.");
    const assigneeId = changeAssignee ? body.assignedTo ?? null : undefined;
    if (changeAssignee && assigneeId !== null && (typeof assigneeId !== "string" || !UUID_PATTERN.test(assigneeId))) {
      throw new TypeError("Compte d’attribution invalide.");
    }
    const manager = can(req.user, "callbacks:assign", orgId);
    await transaction(pool, async (client) => {
      const row = await lockCallback(client, orgId, id);
      if (changeAssignee) {
        if (!manager) {
          const takes = assigneeId === req.user.id && (!row.assigned_to || row.assigned_to === req.user.id);
          const releases = assigneeId === null && row.assigned_to === req.user.id;
          if (!can(req.user, "callbacks:update", orgId) || !(takes || releases)) {
            throw new HttpError(403, "Seul un superviseur ou un administrateur peut attribuer ce rappel à un autre compte.");
          }
        } else if (assigneeId) {
          const { rows } = await client.query(
            "select 1 from users where id = $1 and organization_id = $2 and active and role in ('agent', 'org_admin')",
            [assigneeId, orgId],
          );
          if (!rows[0]) throw new TypeError("Ce compte ne peut pas recevoir de rappels dans cette structure.");
        }
        await setCallbackAssignee(client, row, assigneeId, req.user.id);
      }
      if (changeStatus) {
        if (!can(req.user, "callbacks:update", orgId) || !mayHandleCallback(req.user, orgId, row)) {
          throw new HttpError(403, "Ce rappel est attribué à un autre agent.");
        }
        await setCallbackStatus(client, row, body.status, req.user.id);
      }
    });
    if (changeAssignee) await audit(req, "callback.assigned", orgId, { id, assignedTo: assigneeId });
    if (changeStatus) await audit(req, "callback.status", orgId, { id, status: body.status });
    res.json({ callback: await loadCallback(orgId, id) });
  });

  api.post("/orgs/:orgId/callbacks/:id/attempts", requireAuth, requireReady, requireCap("callbacks:update"), async (req, res) => {
    const { orgId, id } = req.params;
    const outcome = attemptOutcome(req.body?.outcome);
    if (!outcome) throw new TypeError("Choisissez le résultat de l’appel.");
    const note = validateAttemptNote(req.body?.note);
    await transaction(pool, async (client) => {
      const row = await lockCallback(client, orgId, id);
      if (!mayHandleCallback(req.user, orgId, row)) throw new HttpError(403, "Ce rappel est attribué à un autre agent.");
      if (row.status === "completed") throw new HttpError(409, "Cette demande est déjà terminée. Rouvrez-la pour noter un nouvel appel.");
      if (!row.assigned_to) await setCallbackAssignee(client, row, req.user.id, req.user.id);
      await client.query(
        "insert into callback_events (callback_id, user_id, kind, outcome, note_encrypted) values ($1, $2, 'attempt', $3, $4)",
        [id, req.user.id, outcome.id, note ? encrypt(note, dataKey) : null],
      );
      if (outcome.closes) await setCallbackStatus(client, row, "completed", req.user.id);
    });
    await audit(req, "callback.attempt", orgId, { id, outcome: outcome.id });
    res.status(201).json({ callback: await loadCallback(orgId, id) });
  });

  api.get("/orgs/:orgId/callbacks/:id/history", requireAuth, requireReady, requireCap("callbacks:read"), async (req, res) => {
    const { orgId, id } = req.params;
    const callback = await loadCallback(orgId, id);
    if (!callback) throw new HttpError(404, "Demande de rappel introuvable.");
    const { rows } = await pool.query(
      `select e.*, u.name as user_name, a.name as assignee_name from callback_events e
       left join users u on u.id = e.user_id left join users a on a.id = e.assignee_id
       where e.callback_id = $1 order by e.created_at, e.id`,
      [id],
    );
    res.json({
      callback,
      events: rows.map((row) => ({
        kind: row.kind,
        at: row.created_at.toISOString(),
        by: row.user_name ?? null,
        ...(row.outcome ? { outcome: row.outcome } : {}),
        ...(row.status ? { status: row.status } : {}),
        ...(row.kind === "assigned" ? { assignee: row.assignee_name ?? null } : {}),
        ...(row.note_encrypted ? { note: decrypt(row.note_encrypted, dataKey) } : {}),
      })),
    });
  });

  api.delete("/orgs/:orgId/callbacks/:id", requireAuth, requireReady, requireCap("callbacks:delete"), async (req, res) => {
    const { rowCount } = await pool.query("delete from callbacks where id = $1 and organization_id = $2", [req.params.id, req.params.orgId]);
    if (!rowCount) throw new HttpError(404, "Demande de rappel introuvable.");
    await audit(req, "callback.deleted", req.params.orgId, { id: req.params.id });
    res.json({ ok: true });
  });

  api.delete("/orgs/:orgId/activity", requireAuth, requireReady, requireCap("activity:delete"), async (req, res) => {
    await pool.query("delete from calls where organization_id = $1", [req.params.orgId]);
    await pool.query("delete from callbacks where organization_id = $1", [req.params.orgId]);
    await audit(req, "activity.cleared", req.params.orgId);
    res.json({ ok: true });
  });

  /* ---- Fichiers audio ---- */
  api.post("/orgs/:orgId/audio", requireAuth, requireReady, requireCap("audio:write"),
    express.raw({ type: "application/octet-stream", limit: "10mb" }), async (req, res) => {
      const data = req.body;
      if (!Buffer.isBuffer(data) || !data.length) throw new TypeError("Fichier audio vide.");
      const mimeType = detectAudioSignature(new Uint8Array(data.subarray(0, 16)));
      if (!mimeType) throw new TypeError("Le contenu du fichier n’est pas un audio WAV, MP3, OGG, AAC, M4A ou WebM.");
      const fileName = cleanFileName(req.get("x-file-name"));
      const asset = await transaction(pool, async (client) => {
        await client.query("select id from organizations where id = $1 for update", [req.params.orgId]);
        const { rows: count } = await client.query("select count(*)::int as n from audio_assets where organization_id = $1", [req.params.orgId]);
        if (count[0].n >= 100) throw new TypeError("La bibliothèque est limitée à 100 fichiers audio.");
        const { rows } = await client.query(
          `insert into audio_assets (organization_id, file_name, mime_type, size, data, uploaded_by)
           values ($1, $2, $3, $4, $5, $6) returning id, uploaded_at`,
          [req.params.orgId, fileName, mimeType, data.length, data, req.user.id],
        );
        return { id: rows[0].id, fileName, mimeType, size: data.length, uploadedAt: rows[0].uploaded_at.toISOString() };
      });
      await audit(req, "audio.uploaded", req.params.orgId, { id: asset.id, fileName });
      res.status(201).json({ asset });
    });

  api.get("/orgs/:orgId/audio/:id", requireAuth, requireReady, requireCap("org:read"), async (req, res) => {
    const { rows } = await pool.query(
      "select file_name, mime_type, data from audio_assets where id = $1 and organization_id = $2",
      [req.params.id, req.params.orgId],
    );
    if (!rows[0]) throw new HttpError(404, "Fichier audio introuvable.");
    res.set({
      "Content-Type": rows[0].mime_type,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(rows[0].file_name)}`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=3600",
    });
    res.send(rows[0].data);
  });

  api.delete("/orgs/:orgId/audio/:id", requireAuth, requireReady, requireCap("audio:write"), async (req, res) => {
    const orgId = req.params.orgId;
    const config = await transaction(pool, async (client) => {
      const organization = await loadOrganization(orgId, client);
      const { rowCount } = await client.query("delete from audio_assets where id = $1 and organization_id = $2", [req.params.id, orgId]);
      if (!rowCount) throw new HttpError(404, "Fichier audio introuvable.");
      const state = normalizeState({
        config: organization.config,
        endpoints: organization.endpoints,
        audioAssets: [...await audioMetas(orgId, client), { id: req.params.id, fileName: "x", mimeType: "audio/wav", size: 1, uploadedAt: new Date().toISOString() }],
      });
      removeAudioAsset(state, req.params.id);
      await client.query("update organizations set config = $2, updated_at = now() where id = $1", [orgId, state.config]);
      return state.config;
    });
    await audit(req, "audio.deleted", orgId, { id: req.params.id });
    res.json({ config });
  });

  /* ---- Utilisateurs ---- */
  api.get("/users", requireAuth, requireReady, async (req, res) => {
    let organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    if (req.user.role !== "super_admin") {
      if (!can(req.user, "users:manage", req.user.organizationId)) throw new HttpError(403, "Accès refusé.");
      organizationId = req.user.organizationId;
    }
    const { rows } = organizationId
      ? await pool.query("select * from users where organization_id = $1 order by lower(name)", [organizationId])
      : await pool.query("select * from users order by role = 'super_admin' desc, lower(name)");
    res.json({ users: rows.map(publicUser) });
  });

  api.post("/users", requireAuth, requireReady, async (req, res) => {
    const role = req.body?.role;
    const organizationId = role === "super_admin" ? null : String(req.body?.organizationId ?? "") || null;
    if (!canAssignRole(req.user, role, organizationId)) throw new HttpError(403, "Vous ne pouvez pas créer ce type de compte.");
    if (organizationId) await loadOrganization(organizationId);
    const email = cleanEmail(req.body?.email);
    const name = cleanName(req.body?.name);
    validatePasswordStrength(req.body?.password);
    try {
      const { rows } = await pool.query(
        `insert into users (organization_id, email, name, role, password_hash, must_change_password)
         values ($1, $2, $3, $4, $5, true) returning *`,
        [organizationId, email, name, role, await hashPassword(req.body.password)],
      );
      await audit(req, "user.created", organizationId, { userId: rows[0].id, email, role });
      res.status(201).json({ user: publicUser(rows[0]) });
    } catch (error) {
      if (error.code === "23505") throw new HttpError(409, "Un compte utilise déjà cette adresse e-mail.");
      throw error;
    }
  });

  api.patch("/users/:id", requireAuth, requireReady, async (req, res) => {
    const { rows: found } = await pool.query("select * from users where id = $1", [req.params.id]);
    const target = found[0] ? publicUser(found[0]) : null;
    if (!target || !canManageUser(req.user, target)) throw new HttpError(404, "Compte introuvable.");
    const self = target.id === req.user.id;
    const updates = { name: target.name, role: target.role, active: target.active };
    if (req.body?.name !== undefined) updates.name = cleanName(req.body.name);
    if (req.body?.role !== undefined && req.body.role !== target.role) {
      if (self) throw new HttpError(400, "Vous ne pouvez pas changer votre propre rôle.");
      if (!ROLES.includes(req.body.role) || (req.body.role === "super_admin") !== (target.role === "super_admin") ||
        !canAssignRole(req.user, req.body.role, target.organizationId)) {
        throw new HttpError(403, "Vous ne pouvez pas attribuer ce rôle.");
      }
      updates.role = req.body.role;
    }
    if (req.body?.active !== undefined) {
      if (self && !req.body.active) throw new HttpError(400, "Vous ne pouvez pas désactiver votre propre compte.");
      updates.active = Boolean(req.body.active);
    }
    if (target.role === "super_admin" && !updates.active) {
      const { rows } = await pool.query("select count(*)::int as n from users where role = 'super_admin' and active and id <> $1", [target.id]);
      if (!rows[0].n) throw new HttpError(400, "Il doit rester au moins un super-administrateur actif.");
    }
    let passwordHash = null;
    if (req.body?.password !== undefined) {
      validatePasswordStrength(req.body.password);
      passwordHash = await hashPassword(req.body.password);
    }
    const { rows } = await pool.query(
      `update users set name = $2, role = $3, active = $4,
         password_hash = coalesce($5, password_hash),
         must_change_password = case when $5 is null then must_change_password else true end,
         failed_attempts = case when $5 is null then failed_attempts else 0 end,
         locked_until = case when $5 is null then locked_until else null end
       where id = $1 returning *`,
      [target.id, updates.name, updates.role, updates.active, passwordHash],
    );
    if (!updates.active || passwordHash) {
      await pool.query("delete from sessions where user_id = $1 and token_hash <> $2", [target.id, req.sessionHash]);
    }
    await audit(req, "user.updated", target.organizationId, {
      userId: target.id, email: target.email, role: updates.role, active: updates.active, passwordReset: Boolean(passwordHash),
    });
    res.json({ user: publicUser(rows[0]) });
  });

  /* ---- Journal d'audit ---- */
  api.get("/audit", requireAuth, requireReady, async (req, res) => {
    let organizationId = req.query.organizationId ? String(req.query.organizationId) : null;
    if (req.user.role !== "super_admin") {
      if (!can(req.user, "audit:read", req.user.organizationId)) throw new HttpError(403, "Accès refusé.");
      organizationId = req.user.organizationId;
    }
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    const { rows } = organizationId
      ? await pool.query(
        `select a.*, o.name as organization_name from audit_log a left join organizations o on o.id = a.organization_id
         where a.organization_id = $1 order by a.created_at desc limit $2`, [organizationId, limit])
      : await pool.query(
        `select a.*, o.name as organization_name from audit_log a left join organizations o on o.id = a.organization_id
         order by a.created_at desc limit $1`, [limit]);
    res.json({
      entries: rows.map((row) => ({
        id: Number(row.id), action: row.action, email: row.user_email, organization: row.organization_name,
        organizationId: row.organization_id, details: row.details, ip: row.ip, createdAt: row.created_at.toISOString(),
      })),
    });
  });

  api.use((_req, _res, next) => next(new HttpError(404, "Ressource introuvable.")));

  // eslint-disable-next-line no-unused-vars
  api.use((error, req, res, _next) => {
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message, ...error.extra });
    // Les erreurs de validation métier (TypeError en français) sont renvoyées ; jamais les erreurs internes du moteur JS.
    if (error instanceof TypeError && !/^(Cannot|Invalid|Unexpected|Failed|[\w.]+ is not)/.test(error.message)) {
      return res.status(400).json({ error: error.message });
    }
    if (error.type === "entity.too.large") return res.status(413).json({ error: "Fichier ou requête trop volumineux (10 Mo maximum)." });
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Requête illisible." });
    if (error.code === "22P02") return res.status(404).json({ error: "Ressource introuvable." });
    console.error("Erreur serveur", req.method, req.path, error);
    res.status(500).json({ error: "Erreur interne. Réessayez plus tard." });
  });

  app.use("/api", api);
  app.use((_req, res) => res.status(404).type("text/plain").send("Page introuvable."));
  return app;
}
