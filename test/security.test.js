import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  base32Decode,
  base32Encode,
  decrypt,
  encrypt,
  hashPassword,
  hashToken,
  loadDataKey,
  totpCode,
  validatePasswordStrength,
  verifyPassword,
  verifyTotp,
} from "../server/security.js";
import { can, canAssignRole, canManageUser } from "../src/permissions.js";

test("TOTP matches the RFC 6238 test vectors (SHA-1)", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(base32Decode(secret).toString(), "12345678901234567890");
  assert.equal(totpCode(secret, 59_000, { digits: 8 }), "94287082");
  assert.equal(totpCode(secret, 1_111_111_109_000, { digits: 8 }), "07081804");
  assert.equal(totpCode(secret, 2_000_000_000_000, { digits: 8 }), "69279037");
  const now = 1_700_000_000_000;
  assert.equal(verifyTotp(secret, totpCode(secret, now - 30_000), now), true, "one step of clock drift accepted");
  assert.equal(verifyTotp(secret, totpCode(secret, now - 90_000), now), false);
  assert.equal(verifyTotp(secret, "12a456", now), false);
});

test("passwords are hashed with scrypt and checked in constant time", async () => {
  const hash = await hashPassword("Un-mot-de-passe-2026");
  assert.match(hash, /^scrypt\$32768\$8\$1\$/);
  assert.notEqual(await hashPassword("Un-mot-de-passe-2026"), hash, "random salt");
  assert.equal(await verifyPassword("Un-mot-de-passe-2026", hash), true);
  assert.equal(await verifyPassword("un-mot-de-passe-2026", hash), false);
  assert.equal(await verifyPassword("x", "pas-un-hash"), false);
  assert.throws(() => validatePasswordStrength("Court1!"), /12 caractères/);
  assert.throws(() => validatePasswordStrength("toutenminuscules"), /trois types/);
  validatePasswordStrength("Bamako-Kati-2026");
});

test("sensitive data is encrypted with AES-256-GCM and tampering is detected", () => {
  const key = loadDataKey(crypto.randomBytes(32).toString("base64"));
  const sealed = encrypt("+22370123456", key);
  assert.doesNotMatch(sealed, /70123456/);
  assert.notEqual(encrypt("+22370123456", key), sealed, "random IV");
  assert.equal(decrypt(sealed, key), "+22370123456");
  const parts = sealed.split(".");
  parts[3] = Buffer.from("autre").toString("base64url");
  assert.throws(() => decrypt(parts.join("."), key));
  assert.throws(() => decrypt(sealed, crypto.randomBytes(32)));
  assert.throws(() => loadDataKey("trop-court"), /32 octets/);
  assert.equal(hashToken("abc").length, 64);
});

test("roles: capabilities are scoped to the user's own structure", () => {
  const admin = { role: "org_admin", organizationId: "A", active: true };
  const supervisor = { role: "supervisor", organizationId: "A", active: true };
  const agent = { role: "agent", organizationId: "A", active: true };
  const root = { role: "super_admin", organizationId: null, active: true };
  assert.equal(can(admin, "config:write", "A"), true);
  assert.equal(can(admin, "config:write", "B"), false);
  assert.equal(can(supervisor, "calls:read", "A"), true);
  assert.equal(can(supervisor, "config:write", "A"), false);
  assert.equal(can(supervisor, "callbacks:update", "A"), false);
  assert.equal(can(agent, "callbacks:update", "A"), true);
  assert.equal(can(agent, "org:read", "A"), false);
  assert.equal(can(root, "anything", "Z"), true);
  assert.equal(can({ ...admin, active: false }, "config:write", "A"), false);
  assert.equal(canAssignRole(admin, "agent", "A"), true);
  assert.equal(canAssignRole(admin, "org_admin", "B"), false);
  assert.equal(canAssignRole(admin, "super_admin", null), false);
  assert.equal(canAssignRole(root, "super_admin", null), true);
  assert.equal(canAssignRole(root, "agent", null), false, "an organisation role needs an organisation");
  assert.equal(canManageUser(admin, { role: "agent", organizationId: "A" }), true);
  assert.equal(canManageUser(admin, { role: "agent", organizationId: "B" }), false);
  assert.equal(canManageUser(admin, root), false);
});
