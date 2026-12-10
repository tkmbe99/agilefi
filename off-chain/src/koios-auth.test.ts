import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getKoiosApiToken, koiosHeaders, redactKoiosError } from "./koios-auth.js";

const dir = mkdtempSync(join(tmpdir(), "koios-auth-test-"));
const file = join(dir, "koios.env");
function setup(contents?: string, token?: string) {
  rmSync(file, { force: true });
  if (contents !== undefined) writeFileSync(file, contents, { mode: 0o600 });
  vi.stubEnv("KOIOS_ENV_FILE", file);
  vi.stubEnv("KOIOS_API_TOKEN", token);
}
afterEach(() => { vi.unstubAllEnvs(); rmSync(file, { force: true }); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

describe("Koios authentication configuration", () => {
  it("uses the exported token before the shared file", () => {
    setup("KOIOS_API_TOKEN=file-token\n", "env-token");
    expect(getKoiosApiToken()).toBe("env-token");
  });
  it("reads a quoted token from the shared file", () => {
    setup('KOIOS_API_TOKEN="file-token"\n');
    expect(koiosHeaders({ Accept: "application/json" })).toEqual({ Accept: "application/json", Authorization: "Bearer file-token" });
  });
  it("keeps public access when no token is configured", () => {
    setup();
    expect(koiosHeaders({ Accept: "application/json" })).toEqual({ Accept: "application/json" });
  });
  it("rejects malformed credentials without printing them", () => {
    setup(undefined, "bad token");
    expect(getKoiosApiToken).toThrow("Invalid KOIOS_API_TOKEN format");
  });
  it("redacts credentials from diagnostic objects and bearer headers", () => {
    setup(undefined, "test-secret");
    expect(redactKoiosError({ message: "test-secret", Authorization: "Bearer test-secret" })).not.toContain("test-secret");
  });
});
