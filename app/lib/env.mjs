// Loads keys from ~/.secrets without ever printing them.
import fs from "node:fs";
import os from "node:os";
export function loadEnvFile(name) {
  const p = `${os.homedir()}/.secrets/${name}`;
  const out = {};
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^"|"$/g, "");
  }
  return out;
}
export function key(v) { return v.startsWith("0x") ? v : `0x${v}`; }
