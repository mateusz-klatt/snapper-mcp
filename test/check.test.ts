import { mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EXPIRY_WARNING_SECONDS, ROTATE_HINT, checkMain, tokenExpiryWarning } from "../src/check.js";

const VALID_BASE_URL = "https://snapper.example.com/api/mcp";

function encodeBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll(/=+$/g, "");
}

function makeJwt(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: "HS256", typ: "JWT" }): string {
  const headerB64 = encodeBase64Url(JSON.stringify(header));
  const payloadB64 = encodeBase64Url(JSON.stringify(payload));
  return `${headerB64}.${payloadB64}.signature-not-verified`;
}

class WriteSink {
  written: string[] = [];

  write = (data: string | Uint8Array): boolean => {
    this.written.push(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    return true;
  };

  text(): string {
    return this.written.join("");
  }
}

function fakeStreams(): { stdout: WriteSink; stderr: WriteSink } {
  return { stdout: new WriteSink(), stderr: new WriteSink() };
}

describe("checkMain", () => {
  it("decodes a valid token and returns 0 with operator-relevant claims", async () => {
    const future = Math.floor(Date.now() / 1000) + 30 * 86400;
    const past = Math.floor(Date.now() / 1000) - 60;
    const token = makeJwt({
      sub: "user-pid-123",
      iss: "snapper",
      aud: "ai-delegate",
      role: "AI_DELEGATE",
      scopes: ["read.orders", "write.orders"],
      iat: past,
      exp: future,
    });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain("base URL: https://snapper.example.com/api/mcp/");
    expect(stdout.text()).toContain("sub: user-pid-123");
    expect(stdout.text()).toContain("role: AI_DELEGATE");
    expect(stdout.text()).toContain("scopes: read.orders, write.orders");
    expect(stdout.text()).toContain("status: valid");
    expect(stderr.text()).toBe("");
  });

  it("returns 2 when the token is already expired", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const token = makeJwt({ sub: "user-pid", exp: past });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(2);
    expect(stdout.text()).toContain(`status: EXPIRED — ${ROTATE_HINT}`);
    expect(stderr.text()).toBe("");
  });

  it("reports EXPIRES SOON with the rotate path but still returns 0 inside the 7-day window", async () => {
    const now = new Date("2026-12-06T12:00:00Z");
    const nowSeconds = Math.floor(now.getTime() / 1000);
    const token = makeJwt({ sub: "user-pid", exp: nowSeconds + EXPIRY_WARNING_SECONDS });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      now,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain(`status: EXPIRES SOON — ${ROTATE_HINT}`);
    expect(stdout.text()).not.toContain(token);
    expect(stderr.text()).toBe("");
  });

  it("reports valid one second past the 7-day window", async () => {
    const now = new Date("2026-12-06T12:00:00Z");
    const nowSeconds = Math.floor(now.getTime() / 1000);
    const token = makeJwt({ sub: "user-pid", exp: nowSeconds + EXPIRY_WARNING_SECONDS + 1 });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      now,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain("status: valid");
    expect(stdout.text()).not.toContain("EXPIRES SOON");
  });

  it("returns 2 when the token has no exp claim", async () => {
    const token = makeJwt({ sub: "user-pid" });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(2);
    expect(stdout.text()).toContain("exp: <missing>");
  });

  it("returns 1 when the token is not a parseable JWT", async () => {
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: "not-a-jwt" },
    });
    expect(code).toBe(1);
    expect(stderr.text()).toContain("not a parseable JWT");
  });

  it("returns 1 when SNAPPER_BASE_URL is missing", async () => {
    const token = makeJwt({ sub: "user-pid", exp: Math.floor(Date.now() / 1000) + 30 * 86400 });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(1);
    expect(stderr.text()).toContain("Missing required SNAPPER_BASE_URL");
  });

  it("returns 1 when SNAPPER_ACCESS_TOKEN is missing", async () => {
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL },
    });
    expect(code).toBe(1);
    expect(stderr.text()).toContain("Missing required SNAPPER_ACCESS_TOKEN");
  });

  it("rejects a 3-segment string whose payload decodes to an array", async () => {
    const headerB64 = encodeBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const arrayPayloadB64 = encodeBase64Url(JSON.stringify([1, 2, 3]));
    const token = `${headerB64}.${arrayPayloadB64}.signature`;
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(1);
    expect(stderr.text()).toContain("not a JSON object");
  });

  it("rejects a JWT shape with empty header segment", async () => {
    const payloadB64 = encodeBase64Url(JSON.stringify({ sub: "u" }));
    const token = `.${payloadB64}.signature`;
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
    });
    expect(code).toBe(1);
    expect(stderr.text()).toContain("segment is empty");
  });

  it('reports "now" when exp is exactly the current second', async () => {
    const now = new Date(2026, 4, 2, 12, 0, 0);
    const exp = Math.floor(now.getTime() / 1000);
    const token = makeJwt({ sub: "u", exp });
    const { stdout, stderr } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
      now,
    });
    expect(code).toBe(2);
    expect(stdout.text()).toContain("(now)");
  });

  it("accepts the token via --access-token CLI flag", async () => {
    const token = makeJwt({ sub: "user-pid", exp: Math.floor(Date.now() / 1000) + 30 * 86400 });
    const { stdout } = fakeStreams();
    const code = await checkMain({
      argv: ["--access-token", token, "--base-url", VALID_BASE_URL],
      stdout,
      stderr: new WriteSink(),
      env: {},
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain("status: valid");
  });

  it("formats relative deltas in days for far-future expiry", async () => {
    const now = new Date(2026, 4, 2, 12, 0, 0);
    const exp = Math.floor(now.getTime() / 1000) + 30 * 86400;
    const token = makeJwt({ sub: "u", exp });
    const { stdout } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr: new WriteSink(),
      env: { SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token },
      now,
    });
    expect(code).toBe(0);
    expect(stdout.text()).toMatch(/in 30\.\dd/);
  });

  it("loads credentials from a --config JSON file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "snapper-mcp-check-"));
    const configPath = join(dir, "env.json");
    const token = makeJwt({ sub: "u", exp: Math.floor(Date.now() / 1000) + 30 * 86400 });
    writeFileSync(
      configPath,
      JSON.stringify({ SNAPPER_BASE_URL: VALID_BASE_URL, SNAPPER_ACCESS_TOKEN: token }),
      { mode: 0o600 },
    );
    chmodSync(configPath, 0o600);
    const { stdout } = fakeStreams();
    try {
      const code = await checkMain({
        argv: [`--config=${configPath}`],
        stdout,
        stderr: new WriteSink(),
        env: {},
      });
      expect(code).toBe(0);
      expect(stdout.text()).toContain("status: valid");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("threads --profile through to profile-specific env vars", async () => {
    const token = makeJwt({ sub: "prod-user", exp: Math.floor(Date.now() / 1000) + 30 * 86400 });
    const { stdout } = fakeStreams();
    const code = await checkMain({
      argv: ["--profile=prod"],
      stdout,
      stderr: new WriteSink(),
      env: {
        SNAPPER_PROFILE_PROD_BASE_URL: VALID_BASE_URL,
        SNAPPER_PROFILE_PROD_ACCESS_TOKEN: token,
      },
    });
    expect(code).toBe(0);
    expect(stdout.text()).toContain("sub: prod-user");
  });

  it("returns 1 with a profile-specific error message when profile vars are missing", async () => {
    const stderr = new WriteSink();
    const { stdout } = fakeStreams();
    const code = await checkMain({
      argv: [],
      stdout,
      stderr,
      env: { SNAPPER_PROFILE: "prod" },
    });
    expect(code).toBe(1);
    expect(stderr.text()).toContain("profile=prod");
    expect(stderr.text()).toContain("SNAPPER_PROFILE_PROD_BASE_URL");
  });
});

describe("tokenExpiryWarning", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  const nowSeconds = Math.floor(now.getTime() / 1000);

  it("warns with the expiry time and rotate path inside the window, never the token", () => {
    const token = makeJwt({ exp: nowSeconds + 3 * 86400 });
    const warning = tokenExpiryWarning(token, now);
    expect(warning).toBe(`access token expires 2026-12-09T12:00:00.000Z (in 3.0d): ${ROTATE_HINT}`);
    expect(warning).not.toContain(token);
  });

  it("says expired for a past or exactly-now exp", () => {
    expect(tokenExpiryWarning(makeJwt({ exp: nowSeconds - 86400 }), now)).toBe(
      `access token expired 2026-12-05T12:00:00.000Z (1.0d ago): ${ROTATE_HINT}`,
    );
    expect(tokenExpiryWarning(makeJwt({ exp: nowSeconds }), now)).toMatch(/^access token expired /);
  });

  it("pins the window at exactly 604800 seconds, inclusive", () => {
    expect(EXPIRY_WARNING_SECONDS).toBe(604800);
    expect(tokenExpiryWarning(makeJwt({ exp: nowSeconds + 604800 }), now)).toMatch(/^access token expires /);
    expect(tokenExpiryWarning(makeJwt({ exp: nowSeconds + 604801 }), now)).toBeNull();
  });

  it("stays silent for an exp outside the Date range instead of throwing", () => {
    expect(tokenExpiryWarning(makeJwt({ exp: 1e13 }), now)).toBeNull();
    expect(tokenExpiryWarning(makeJwt({ exp: -1e13 }), now)).toBeNull();
  });

  it("stays silent outside the window, without exp, or for a non-JWT token", () => {
    expect(tokenExpiryWarning(makeJwt({ exp: nowSeconds + EXPIRY_WARNING_SECONDS + 1 }), now)).toBeNull();
    expect(tokenExpiryWarning(makeJwt({ sub: "no-exp" }), now)).toBeNull();
    expect(tokenExpiryWarning(makeJwt({ exp: "soon" }), now)).toBeNull();
    expect(tokenExpiryWarning("access-jwt", now)).toBeNull();
    expect(tokenExpiryWarning("a.!!!.c", now)).toBeNull();
  });
});
