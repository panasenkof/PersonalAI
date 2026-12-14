import { defaultAppearance, type ChatAppearance } from "./visualMode";

// Browser QA adapter. Native uses the existing SQLite device preference.
let current = defaultAppearance;
export async function readAppearance() { return current; }
export async function writeAppearance(value: ChatAppearance) { current = value; }
