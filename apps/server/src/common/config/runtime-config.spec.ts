import { validateRuntimeConfig } from "./runtime-config";

const validTurnstileConfig = {
  CORS_ORIGINS: "https://example.com",
  AUDIT_HASH_SECRET: "super-secret-audit-hash-key",
  TURNSTILE_ENABLED: "true",
  TURNSTILE_SITE_KEY: "1x0000000000000000000000000000000AA",
  TURNSTILE_SECRET_KEY: "0x0000000000000000000000000000000AA",
  APP_DOMAIN: "example.com"
};

describe("validateRuntimeConfig", () => {
  it("allows placeholder secrets outside production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "development",
        JWT_SECRET: "replace-this-with-a-long-random-secret"
      })
    ).not.toThrow();
  });

  it("rejects placeholder JWT secret in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        JWT_SECRET: "replace-this-with-a-long-random-secret"
      })
    ).toThrow("Invalid JWT_SECRET for production startup.");
  });

  it("requires Turnstile in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        TURNSTILE_ENABLED: "false",
        JWT_SECRET: "super-secret-jwt"
      })
    ).toThrow("TURNSTILE_ENABLED must be true in production startup.");
  });

  it("rejects non-numeric proxy trust modes in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        TRUST_PROXY: "all",
        JWT_SECRET: "super-secret-jwt"
      })
    ).toThrow(
      "Production TRUST_PROXY must be false, a non-negative proxy hop count, or a trusted proxy IP/CIDR/subnet list."
    );
  });

  it("allows valid trusted proxy subnet and CIDR lists in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        TRUST_PROXY: "loopback, linklocal, uniquelocal",
        JWT_SECRET: "super-secret-jwt"
      })
    ).not.toThrow();

    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        TRUST_PROXY: "10.0.0.0/8, 127.0.0.1",
        JWT_SECRET: "super-secret-jwt"
      })
    ).not.toThrow();
  });

  it("rejects RATE_LIMIT_DISABLED=true in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        RATE_LIMIT_DISABLED: "true",
        JWT_SECRET: "super-secret-jwt"
      })
    ).toThrow("RATE_LIMIT_DISABLED must be false in production startup.");
  });

  it("requires CORS_ORIGINS in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        CORS_ORIGINS: "   ",
        JWT_SECRET: "super-secret-jwt"
      })
    ).toThrow("CORS_ORIGINS must be configured in production startup.");
  });

  it("rejects short JWT_SECRET and AUDIT_HASH_SECRET in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        JWT_SECRET: "too-short"
      })
    ).toThrow("Invalid JWT_SECRET for production startup.");

    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        JWT_SECRET: "super-secret-jwt",
        AUDIT_HASH_SECRET: "short"
      })
    ).toThrow("AUDIT_HASH_SECRET must be at least 16 characters in production startup.");
  });

  it("requires APP_DOMAIN in production", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        APP_DOMAIN: "",
        JWT_SECRET: "super-secret-jwt"
      })
    ).toThrow("APP_DOMAIN must be configured in production startup to bind Turnstile tokens.");
  });

  it("allows valid production secrets", () => {
    expect(() =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        ...validTurnstileConfig,
        JWT_SECRET: "super-secret-jwt"
      })
    ).not.toThrow();
  });
});
