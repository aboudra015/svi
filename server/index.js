import { createApp } from "./app.js";
import { createPool, ensureDatabase, migrate, purgeExpired } from "./db.js";
import { loadDataKey } from "./security.js";

/**
 * Variables d'environnement :
 * - DATABASE_URL     : connexion PostgreSQL (obligatoire) ;
 * - SVI_DATA_KEY     : clé de chiffrement AES-256, 32 octets en base64 (obligatoire) ;
 * - SVI_SETUP_TOKEN  : jeton à usage unique pour créer le premier super-administrateur (facultatif) ;
 * - PORT             : port d'écoute (Render le fournit) ;
 * - SVI_DATABASE_NAME : nom de la base à utiliser à la place de celle de DATABASE_URL
 *   (permet de coller tel quel l'URL d'une instance partagée) ;
 * - SVI_CREATE_DATABASE=1 : crée la base de DATABASE_URL si elle n'existe pas (instance partagée) ;
 * - SVI_INSECURE_COOKIES=1 : uniquement en développement local sans HTTPS.
 */
const required = ["DATABASE_URL", "SVI_DATA_KEY"].filter((name) => !process.env[name]);
if (required.length) {
  console.error(`Variables d'environnement manquantes : ${required.join(", ")}`);
  process.exit(1);
}

const databaseUrl = new URL(process.env.DATABASE_URL);
if (process.env.SVI_DATABASE_NAME) databaseUrl.pathname = `/${process.env.SVI_DATABASE_NAME}`;
if (process.env.SVI_CREATE_DATABASE === "1") await ensureDatabase(databaseUrl.toString());
const pool = createPool(databaseUrl.toString());
await migrate(pool);
await purgeExpired(pool);
setInterval(() => purgeExpired(pool).catch((error) => console.error("Purge impossible", error)), 60 * 60 * 1000).unref();

const app = createApp({
  pool,
  dataKey: loadDataKey(process.env.SVI_DATA_KEY),
  setupToken: process.env.SVI_SETUP_TOKEN ?? "",
  secureCookies: process.env.SVI_INSECURE_COOKIES !== "1",
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`SVI Mali à l'écoute sur le port ${port}`));
