import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, parse, sep } from "node:path";

function matchFiles(pattern) {
  if (!pattern.includes("*")) return [pattern];

  const { root } = parse(pattern);
  const parts = pattern.slice(root.length).split(sep === "\\" ? /[/\\]/ : "/");
  const first = parts.findIndex((part) => part.includes("*"));
  const start = join(root, ...parts.slice(0, first));
  const matches = new Set();
  const visited = new Set();
  const matchers = parts.map((part) => {
    const pieces = part.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(`^${pieces.join(".*")}$`, "s");
  });

  function walk(dir, index) {
    const key = `${index}\0${dir}`;
    if (visited.has(key)) return;
    visited.add(key);
    const part = parts[index];
    const last = index === parts.length - 1;
    if (part === "**" && !last) walk(dir, index + 1);

    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && !part.startsWith(".")) continue;
      if (!matchers[index].test(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (part === "**") walk(path, index);
        else if (!last) walk(path, index + 1);
      } else if (last && (entry.isFile() || (entry.isSymbolicLink() && statSync(path, { throwIfNoEntry: false })?.isFile()))) {
        matches.add(path);
      }
    }
  }

  walk(start, first);
  return [...matches].sort();
}

try {
  const files = new Set();
  for (const line of (process.env.PREFLIGHT_FILES ?? "").split("\n")) {
    const pattern = line.trim();
    if (!pattern) continue;
    const matches = matchFiles(pattern);
    if (!matches.length) console.log(`::notice::No file matches ${pattern}`);
    for (const file of matches) files.add(file);
  }
  if (!files.size) throw new Error("No file matches any line of the files input");
  writeFileSync(process.argv[2], [...files].join("\0") + "\0");
} catch (err) {
  console.log(`::error::${err.message}`);
  process.exitCode = 2;
}
