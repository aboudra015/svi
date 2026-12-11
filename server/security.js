import crypto from "node:crypto";

/* ------------------------------------------------------------------ */
/* Mots de passe : scrypt (module natif de Node, sans dépendance)      */
/* ------------------------------------------------------------------ */

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
export const PASSWORD_MIN_LENGTH = 12;

function scrypt(password, salt, params = SCRYPT) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Format stocké : scrypt$N$r$p$sel$empreinte (base64url). */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password, stored) {
  const parts = String(stored ?? "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, salt, expected] = parts;
  const expectedKey = Buffer.from(expected, "base64url");
  const key = await scrypt(String(password), Buffer.from(salt, "base64url"), {
    N: Number(N), r: Number(r), p: Number(p), keylen: expectedKey.length, maxmem: SCRYPT.maxmem,
  });
  return key.length === expectedKey.length && crypto.timingSafeEqual(key, expectedKey);
}

/** Empreinte factice : on vérifie un mot de passe même pour un e-mail inconnu, pour ne pas révéler son existence par le temps de réponse. */
export const DUMMY_HASH = "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$" + "A".repeat(86);

export function validatePasswordStrength(password) {
  const value = String(password ?? "");
  if (value.length < PASSWORD_MIN_LENGTH) {
    throw new TypeError(`Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.`);
  }
  if (value.length > 200) throw new TypeError("Le mot de passe est trop long.");
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(value)).length;
  if (classes < 3) {
    throw new TypeError("Le mot de passe doit mélanger au moins trois types de caractères : minuscules, majuscules, chiffres, symboles.");
  }
}

/* ------------------------------------------------------------------ */
/* Jetons de session                                                   */
/* ------------------------------------------------------------------ */

export function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

/** Seule l'empreinte SHA-256 du jeton est stockée en base. */
export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/* ------------------------------------------------------------------ */
/* Chiffrement des données sensibles (numéros de rappel, secrets TOTP) */
/* ------------------------------------------------------------------ */

/** Clé AES-256 fournie en base64 (32 octets) par la variable d'environnement SVI_DATA_KEY. */
export function loadDataKey(value) {
  const key = Buffer.from(String(value ?? ""), "base64");
  if (key.length !== 32) {
    throw new Error("SVI_DATA_KEY doit contenir 32 octets encodés en base64 (openssl rand -base64 32).");
  }
  return key;
}

/** AES-256-GCM. Format : v1.iv.tag.chiffré (base64url). */
export function encrypt(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decrypt(payload, key) {
  const [version, iv, tag, data] = String(payload).split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Donnée chiffrée invalide.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

/* ------------------------------------------------------------------ */
/* Double authentification TOTP (RFC 6238), compatible Google/Microsoft Authenticator */
/* ------------------------------------------------------------------ */

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function newTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function totpCode(secret, time = Date.now(), { step = 30, digits = 6, algorithm = "sha1" } = {}) {
  const counter = Math.floor(time / 1000 / step);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac(algorithm, base32Decode(secret)).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** Accepte le code courant et ±1 intervalle de 30 s (décalage d'horloge du téléphone). */
export function verifyTotp(secret, code, time = Date.now()) {
  const value = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(value)) return false;
  return [-1, 0, 1].some((drift) => safeEqual(totpCode(secret, time + drift * 30_000), value));
}

export function totpUri(secret, email, issuer = "SVI Mali") {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
