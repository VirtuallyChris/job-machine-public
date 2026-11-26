/**
 * The person this install is for. Everything personal lives in the profile
 * folder (PROFILE_DIR, default <app>/profile, mounted read-only in Docker),
 * never in the code:
 *
 *   person.json             name, contact details, file-name prefix
 *   accomplishments.md      the accomplishments bank (every true fact)
 *   application-answers.md  standard answers for application forms
 *   portfolio/              optional portfolio data and thumbnails
 *
 * profile.example/ in the repo shows the shape of each file.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Person {
  name: string;
  legalName?: string;
  email?: string;
  phone?: string;
  linkedin?: string;
  website?: string;
  /** Start of every document's file name: "Jane_Doe" -> Jane_Doe_Resume_Acme.pdf. */
  filePrefix: string;
}

/** PROFILE_DIR if set, else profile/ beside the app (srcDir). */
export function profileDir(srcDir = process.env.SRC_DIR?.trim() || process.cwd()): string {
  return process.env.PROFILE_DIR?.trim() || join(srcDir, "profile");
}

/** "Jane Q. Doe" -> "Jane_Q_Doe". */
export function prefixFromName(name: string): string {
  return name.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "Resume";
}

/** person.json, read live (it can change without a restart). Missing or broken: a neutral stand-in. */
export function readPerson(dir = profileDir()): Person {
  const path = join(dir, "person.json");
  let p: Partial<Person> = {};
  if (existsSync(path)) {
    try {
      p = JSON.parse(readFileSync(path, "utf8")) as Partial<Person>;
    } catch {
      p = {};
    }
  }
  const name = (p.name ?? "").trim() || "Your Name";
  return { ...p, name, filePrefix: (p.filePrefix ?? "").trim() || prefixFromName(name) };
}
