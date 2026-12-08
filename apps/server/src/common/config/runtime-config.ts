import { isIP } from "node:net";

const insecureJwtSecrets = new Set([
  "",
  "replace-this-with-a-long-random-secret",
  "changeme",
  "your-jwt-secret"
]);

const insecureTurnstileValues = new Set([
  "",
  "replace-with-cloudflare-turnstile-site-key",
  "replace-with-cloudflare-turnstile-secret-key",
  "changeme",
  "your-turnstile-site-key",
  "your-turnstile-secret-key"
]);

const minProductionSecretLength = 16;
const allowedTrustProxySubnets = new Set(["loopback", "linklocal", "uniquelocal"]);

export function validateRuntimeConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV !== "production") {
    return;
  }

  const trustProxy = env.TRUST_PROXY?.trim().toLowerCase();

  if (env.AUTH_FAKE_PERSISTENCE?.trim().toLowerCase() === "true") {
    throw new Error("AUTH_FAKE_PERSISTENCE must be false in production startup.");
  }

  if (env.RATE_LIMIT_DISABLED?.trim().toLowerCase() === "true") {
    throw new Error("RATE_LIMIT_DISABLED must be false in production startup.");
  }

  if (trustProxy === "true") {
    throw new Error("TRUST_PROXY=true is not allowed in production startup.");
  }

  if (trustProxy && trustProxy !== "false" && !isValidProductionTrustProxy(trustProxy)) {
    throw new Error(
      "Production TRUST_PROXY must be false, a non-negative proxy hop count, or a trusted proxy IP/CIDR/subnet list."
    );
  }

  const corsOrigins = (env.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.length === 0) {
    throw new Error("CORS_ORIGINS must be configured in production startup.");
  }

  if (
    env.NETEASE_ENABLED === "true" &&
    !isValidNeteaseEncryptionKey(env.NETEASE_COOKIE_ENCRYPTION_KEY)
  ) {
    throw new Error(
      "NETEASE_COOKIE_ENCRYPTION_KEY must be a 32-byte hex or base64 key when NetEase is enabled."
    );
  }

  if (
    env.QQMUSIC_ENABLED === "true" &&
    !isValidQqMusicEncryptionKey(env.QQMUSIC_COOKIE_ENCRYPTION_KEY)
  ) {
    throw new Error(
      "QQMUSIC_COOKIE_ENCRYPTION_KEY must be a 32-byte hex or base64 key when QQ Music is enabled."
    );
  }

  const jwtSecret = env.JWT_SECRET?.trim() ?? "";
  if (
    insecureJwtSecrets.has(jwtSecret.toLowerCase()) ||
    jwtSecret.length < minProductionSecretLength
  ) {
    throw new Error("Invalid JWT_SECRET for production startup.");
  }

  const auditHashSecret = env.AUDIT_HASH_SECRET?.trim() ?? "";
  if (auditHashSecret.length < minProductionSecretLength) {
    throw new Error("AUDIT_HASH_SECRET must be at least 16 characters in production startup.");
  }

  if (env.TURNSTILE_ENABLED?.trim().toLowerCase() !== "true") {
    throw new Error("TURNSTILE_ENABLED must be true in production startup.");
  }

  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() ?? "";
  if (insecureTurnstileValues.has(turnstileSiteKey.toLowerCase())) {
    throw new Error("Invalid TURNSTILE_SITE_KEY for production startup.");
  }

  const turnstileSecretKey = env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  if (insecureTurnstileValues.has(turnstileSecretKey.toLowerCase())) {
    throw new Error("Invalid TURNSTILE_SECRET_KEY for production startup.");
  }

  if (!env.APP_DOMAIN?.trim()) {
    throw new Error(
      "APP_DOMAIN must be configured in production startup to bind Turnstile tokens."
    );
  }
}

function isValidProductionTrustProxy(value: string) {
  if (/^\d+$/.test(value)) {
    return true;
  }
  const entries = value
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return entries.length > 0 && entries.every(isValidTrustProxySubnetEntry);
}

function isValidTrustProxySubnetEntry(entry: string) {
  if (allowedTrustProxySubnets.has(entry)) {
    return true;
  }
  const slashIndex = entry.indexOf("/");
  if (slashIndex === -1) {
    return isIP(entry) !== 0;
  }
  const ip = entry.slice(0, slashIndex);
  const prefixRaw = entry.slice(slashIndex + 1);
  if (!/^\d+$/.test(prefixRaw)) {
    return false;
  }
  const version = isIP(ip);
  const prefix = Number.parseInt(prefixRaw, 10);
  if (version === 4) {
    return prefix >= 0 && prefix <= 32;
  }
  if (version === 6) {
    return prefix >= 0 && prefix <= 128;
  }
  return false;
}

export function isValidNeteaseEncryptionKey(value: string | undefined) {
  if (!value?.trim()) {
    return false;
  }

  const normalized = value.trim();
  if (/^[a-f0-9]{64}$/i.test(normalized)) {
    return true;
  }

  try {
    return Buffer.from(normalized, "base64").length === 32;
  } catch {
    return false;
  }
}

export const isValidQqMusicEncryptionKey = isValidNeteaseEncryptionKey;
