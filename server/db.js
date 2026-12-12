import pg from "pg";
import { FLOW_TEMPLATES } from "../src/templates.js";

/**
 * Migrations numérotées, appliquées une seule fois dans une transaction.
 * Ne jamais modifier une migration déjà livrée : en ajouter une nouvelle.
 */
const MIGRATIONS = [
  {
    version: 1,
    name: "schéma initial",
    sql: `
      create table organizations (
        id uuid primary key default gen_random_uuid(),
        name text not null check (char_length(name) between 2 and 120),
        active boolean not null default true,
        config jsonb not null,
        endpoints jsonb not null default '[]'::jsonb,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create unique index organizations_name_key on organizations (lower(name));

      create table users (
        id uuid primary key default gen_random_uuid(),
        organization_id uuid references organizations(id) on delete cascade,
        email text not null check (char_length(email) between 3 and 254),
        name text not null check (char_length(name) between 1 and 80),
        role text not null check (role in ('super_admin', 'org_admin', 'supervisor', 'agent')),
        password_hash text not null,
        must_change_password boolean not null default true,
        totp_secret text,
        totp_pending text,
        totp_enabled boolean not null default false,
        active boolean not null default true,
        failed_attempts integer not null default 0,
        locked_until timestamptz,
        last_login_at timestamptz,
        created_at timestamptz not null default now(),
        constraint users_role_scope check ((role = 'super_admin') = (organization_id is null))
      );
      create unique index users_email_key on users (lower(email));

      create table sessions (
        token_hash text primary key,
        user_id uuid not null references users(id) on delete cascade,
        created_at timestamptz not null default now(),
        last_seen_at timestamptz not null default now(),
        expires_at timestamptz not null,
        ip text,
        user_agent text
      );
      create index sessions_user_idx on sessions (user_id);

      create table calls (
        id bigserial primary key,
        organization_id uuid not null references organizations(id) on delete cascade,
        option text not null,
        outcome text not null,
        created_at timestamptz not null default now()
      );
      create index calls_org_created_idx on calls (organization_id, created_at);

      create table callbacks (
        id uuid primary key default gen_random_uuid(),
        organization_id uuid not null references organizations(id) on delete cascade,
        phone_encrypted text not null,
        reason text not null,
        status text not null default 'pending' check (status in ('pending', 'completed')),
        created_at timestamptz not null default now(),
        completed_at timestamptz,
        completed_by uuid references users(id) on delete set null
      );
      create index callbacks_org_idx on callbacks (organization_id, created_at desc);

      create table audio_assets (
        id uuid primary key default gen_random_uuid(),
        organization_id uuid not null references organizations(id) on delete cascade,
        file_name text not null,
        mime_type text not null,
        size integer not null check (size > 0 and size <= 10485760),
        data bytea not null,
        uploaded_at timestamptz not null default now(),
        uploaded_by uuid references users(id) on delete set null
      );
      create index audio_org_idx on audio_assets (organization_id);

      create table audit_log (
        id bigserial primary key,
        organization_id uuid references organizations(id) on delete set null,
        user_id uuid references users(id) on delete set null,
        user_email text,
        action text not null,
        details jsonb not null default '{}'::jsonb,
        ip text,
        created_at timestamptz not null default now()
      );
      create index audit_org_created_idx on audit_log (organization_id, created_at desc);
      create index audit_created_idx on audit_log (created_at desc);
    `,
  },
  {
    version: 2,
    name: "modèle de parcours des structures",
    sql: `
      alter table organizations add column template_id text;
    `,
  },
  {
    version: 3,
    name: "modèles de parcours en base, par type",
    sql: `
      create table flow_templates (
        id text primary key,
        name text not null,
        category text not null check (category in ('sante', 'administratif', 'etat_civil')),
        description text not null default '',
        config jsonb not null,
        active boolean not null default true,
        builtin boolean not null default false,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create unique index flow_templates_name_idx on flow_templates (lower(name));
    `,
    async run(client) {
      for (const template of FLOW_TEMPLATES) {
        await client.query(
          `insert into flow_templates (id, name, category, description, config, builtin)
           values ($1, $2, $3, $4, $5, true) on conflict (id) do nothing`,
          [template.id, template.name, template.category, template.description, template.config],
        );
      }
      await client.query(`update organizations set template_id = null
        where template_id is not null and template_id not in (select id from flow_templates)`);
      await client.query(`alter table organizations add constraint organizations_template_fk
        foreign key (template_id) references flow_templates (id)`);
    },
  },
  {
    version: 4,
    name: "suivi des rappels et satisfaction",
    sql: `
      alter table calls add column satisfaction smallint check (satisfaction between 1 and 5);
      alter table callbacks add column assigned_to uuid references users(id) on delete set null;
      alter table callbacks add column assigned_at timestamptz;
      create index callbacks_assigned_idx on callbacks (organization_id, assigned_to);
      create table callback_events (
        id bigserial primary key,
        callback_id uuid not null references callbacks(id) on delete cascade,
        user_id uuid references users(id) on delete set null,
        kind text not null check (kind in ('attempt', 'assigned', 'status')),
        outcome text check (outcome in ('joint', 'joint_suite', 'injoignable', 'messagerie', 'occupe', 'faux_numero')),
        status text check (status in ('pending', 'completed')),
        assignee_id uuid references users(id) on delete set null,
        note_encrypted text,
        created_at timestamptz not null default now()
      );
      create index callback_events_callback_idx on callback_events (callback_id, created_at);
    `,
  },
];

/**
 * Crée la base indiquée dans l'URL si elle n'existe pas (SVI_CREATE_DATABASE=1).
 * Utile quand le SVI partage une instance PostgreSQL avec un autre projet : il y dispose
 * de sa propre base, séparée des autres.
 */
export async function ensureDatabase(connectionString) {
  const url = new URL(connectionString);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error("Nom de base invalide dans DATABASE_URL.");
  url.pathname = "/postgres";
  const admin = createPool(url.toString());
  try {
    const { rows } = await admin.query("select 1 from pg_database where datname = $1", [name]);
    if (!rows.length) {
      await admin.query(`create database "${name}"`);
      console.log(`Base ${name} créée.`);
    }
  } finally {
    await admin.end();
  }
}

export function createPool(connectionString) {
  const ssl = /sslmode=require/.test(connectionString) || process.env.PGSSL === "require"
    ? { rejectUnauthorized: false }
    : undefined;
  return new pg.Pool({ connectionString, ssl, max: 10 });
}

export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(424242)");
    await client.query(`create table if not exists schema_migrations (
      version integer primary key,
      name text not null,
      applied_at timestamptz not null default now()
    )`);
    const { rows } = await client.query("select version from schema_migrations");
    const applied = new Set(rows.map((row) => row.version));
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      await client.query("begin");
      try {
        await client.query(migration.sql);
        if (migration.run) await migration.run(client);
        await client.query("insert into schema_migrations (version, name) values ($1, $2)", [migration.version, migration.name]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock(424242)").catch(() => {});
    client.release();
  }
}

export async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Applique les durées de conservation : appels 30 jours, rappels 30 jours (7 jours une fois clos), sessions expirées, journal 1 an. */
export async function purgeExpired(pool) {
  await pool.query("delete from calls where created_at < now() - interval '30 days'");
  await pool.query(`delete from callbacks where created_at < now() - interval '30 days'
    or (status = 'completed' and completed_at < now() - interval '7 days')`);
  await pool.query("delete from sessions where expires_at < now() or last_seen_at < now() - interval '2 hours'");
  await pool.query("delete from audit_log where created_at < now() - interval '365 days'");
}
