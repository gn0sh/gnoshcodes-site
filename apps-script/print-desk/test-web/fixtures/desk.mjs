// Finds the desk folder at the repo root (desk-<10 chars>) so tests never hard-code its name.
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const dirs = readdirSync(REPO_ROOT).filter((d) => /^desk-[a-z0-9]{10}$/.test(d));
if (dirs.length !== 1) throw new Error(`expected exactly one desk-<slug> folder, found ${dirs.length}`);
export const DESK_NAME = dirs[0];
export const DESK_DIR = path.join(REPO_ROOT, dirs[0]);
export const deskModule = (rel) => import(pathToFileURL(path.join(DESK_DIR, rel)).href);
