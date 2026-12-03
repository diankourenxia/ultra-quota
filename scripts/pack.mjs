#!/usr/bin/env node
/**
 * Packs projects/ultra-quota-extension/extension/ into dist/ultra-quota-<version>.zip
 * containing only runtime extension files.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extDir = path.join(root, "extension");
const distDir = path.join(root, "dist");
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8"));
const version = manifest.version || "1.0.0";
const outZip = path.join(distDir, `ultra-quota-${version}.zip`);

fs.mkdirSync(distDir, { recursive: true });
if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else files.push(path.relative(extDir, full));
  }
}
walk(extDir);
files.sort();

execFileSync("zip", ["-q", "-X", outZip, ...files], { cwd: extDir });
const size = fs.statSync(outZip).size;
console.log(`[ultra-quota] packed ${files.length} files -> ${path.relative(root, outZip)} (${size} bytes)`);
