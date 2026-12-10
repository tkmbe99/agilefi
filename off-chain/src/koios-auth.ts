// Node-only: never import this module from browser application code.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { inspect, parseEnv } from "node:util";

/** An explicitly supplied token wins; otherwise read the shared local secret. */
export function getKoiosApiToken(): string | undefined {
  let token = process.env.KOIOS_API_TOKEN?.trim();
  if (!token) {
    const path = process.env.KOIOS_ENV_FILE || join(homedir(), "cardano", "secrets", "koios.env");
    try {
      token = parseEnv(readFileSync(path, "utf8")).KOIOS_API_TOKEN?.trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("Cannot read Koios credentials file; check its format and permissions");
      }
    }
  }
  if (!token) return undefined; // Preserve public/anonymous access.
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error("Invalid KOIOS_API_TOKEN format");
  return token;
}

/** Add the credential only to requests with a trusted, fixed Koios destination. */
export function koiosHeaders(headers: Record<string, string> = {}, token = getKoiosApiToken()): Record<string, string> {
  return token ? { ...headers, Authorization: `Bearer ${token}` } : { ...headers };
}

/** Never dump an Axios request configuration containing a bearer token. */
export function redactKoiosError(error: unknown, token?: string): string {
  let text = typeof error === "string" ? error : inspect(error, { depth: 3 });
  if (!token) {
    try { token = getKoiosApiToken(); } catch { /* keep original diagnostic */ }
  }
  if (token) text = text.split(token).join("[REDACTED]");
  return text.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]");
}
