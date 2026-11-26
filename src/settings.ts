/**
 * Settings entered in the app, kept in the data folder (job-data/settings.json),
 * so nothing private has to go in a file next to compose.
 *
 * Holds: the app password (scrypt hash, never the password), the session
 * signing key, the Web Push signing key, the optional Adzuna API keys, and the everyday knobs shown in
 * Settings (scan hour, salary floor, remote on/off). The scoring weights
 * themselves live in config/search.json in the project folder, where they
 * can be tuned without touching this file.
 *
 * Written owner-only and atomically. API keys are registered with the log
 * redactor on load, and the API only ever returns them masked.
 */

import { randomBytes, scryptSync, timingSafeEqual, type JsonWebKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { registerSecret } from "./log.js";

export interface StoredSettings {
  passwordHash?: string;
  sessionSecret?: string;
  adzunaAppId?: string;
  adzunaAppKey?: string;
  /** Local hour (0-23) for the daily scan. */
  scanHour?: number;
  /** false pauses the daily scan (Scan now still works). */
  scanEnabled?: boolean;
  /** Hide jobs whose listed maximum pay is below this. 0 = no floor. */
  salaryFloor?: number;
  /** Include remote (US) jobs, with a small score penalty. */
  includeRemote?: boolean;
  /** Web Push signing key pair (src/push.ts), made on first use. */
  vapidPublicKey?: string;
  vapidPrivateJwk?: JsonWebKey;
  /** The app's own https address, given to push services as the sender's contact. */
  pushSubject?: string;
}

export const DEFAULTS = { scanHour: 7, scanEnabled: true, salaryFloor: 130_000, includeRemote: true } as const;

const SCRYPT_N = 16384;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: SCRYPT_N });
  return `scrypt$${SCRYPT_N}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string | undefined): boolean {
  if (!stored || !password) return false;
  const [kind, n, saltHex, hashHex] = stored.split("$");
  if (kind !== "scrypt" || !n || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const got = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, { N: Number(n) });
  return timingSafeEqual(got, expected);
}

export function mask(value: string | undefined): string | null {
  if (!value) return null;
  return value.length <= 4 ? "••••" : `••••${value.slice(-4)}`;
}

export class SettingsStore {
  readonly path: string;
  private data: StoredSettings = {};

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.path = join(dataDir, "settings.json");
    if (existsSync(this.path)) {
      try {
        this.data = JSON.parse(readFileSync(this.path, "utf8")) as StoredSettings;
      } catch (err) {
        throw new Error(`${this.path} is not valid JSON: ${(err as Error).message}`);
      }
    }
    registerSecret(this.data.adzunaAppKey);
  }

  get(): Readonly<StoredSettings> {
    return this.data;
  }

  /** Effective values, defaults filled in. */
  prefs() {
    const d = this.data;
    return {
      scanHour: d.scanHour ?? DEFAULTS.scanHour,
      scanEnabled: d.scanEnabled ?? DEFAULTS.scanEnabled,
      salaryFloor: d.salaryFloor ?? DEFAULTS.salaryFloor,
      includeRemote: d.includeRemote ?? DEFAULTS.includeRemote,
    };
  }

  sessionSecret(): string {
    if (!this.data.sessionSecret) this.update({ sessionSecret: randomBytes(32).toString("hex") });
    return this.data.sessionSecret!;
  }

  hasPassword(): boolean {
    return !!this.data.passwordHash;
  }

  checkPassword(password: string): boolean {
    return verifyPassword(password, this.data.passwordHash);
  }

  update(patch: Partial<StoredSettings>): void {
    const next: StoredSettings = { ...this.data };
    for (const [k, v] of Object.entries(patch) as [keyof StoredSettings, unknown][]) {
      if (v === undefined) continue;
      if (v === "" || v === null) delete next[k];
      else (next as Record<string, unknown>)[k] = v;
    }
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.path);
    this.data = next;
    registerSecret(next.adzunaAppKey);
  }
}
