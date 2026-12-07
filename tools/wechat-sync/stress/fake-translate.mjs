// Stand-in for translate.mjs in the stress test (see README.md). It picks the stories exactly as translate.mjs does,
// but instead of calling the translation model it writes the Chinese story with a random line added, so two runs that
// translate the same story never write the same English text (the real model does not either). That difference is
// what made two imports of the same article conflict on 2026-12-07.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const repo = path.resolve(args.find((a) => !a.startsWith("--")) || ".");
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const redo = args.includes("--redo");
const slugs = opt("--slugs") ? new Set(opt("--slugs").split(",").filter(Boolean)) : null;
const limit = +(opt("--limit") || Infinity);
const srcDir = path.join(repo, "content", "stories"), outDir = path.join(repo, "content", "stories-en");
fs.mkdirSync(outDir, { recursive: true });
const files = fs.readdirSync(srcDir).filter((f) => /\.(html|md)$/.test(f))
  .filter((f) => !slugs || slugs.has(f.replace(/\.(html|md)$/, "")))
  .filter((f) => redo || !fs.existsSync(path.join(outDir, f)))
  .sort().reverse().slice(0, limit);
// The real script would translate every story when given an empty --slugs with --redo; say so loudly in the log.
if (files.length > 50) console.error(`::error::fake translate asked to translate ${files.length} stories`);
for (const f of files) {
  const text = fs.readFileSync(path.join(srcDir, f), "utf8");
  fs.writeFileSync(path.join(outDir, f), `${text.trimEnd()}\n<p>stress test translation ${randomUUID()}</p>\n`);
}
console.error(`translated ${files.length} (stress test stand-in)`);
