#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { probe, check, loudness, parsePlatforms, platformIds, measures } from "../index.mjs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const SPECS_REPO = "https://github.com/viewgum/short-form-video-specs";
const SAFE_ZONES = `Text placement is not checked here. Safe zones for all four apps: ${SPECS_REPO}`;

const HELP = `shortform-preflight ${VERSION}
Checks video files against the upload limits TikTok, YouTube Shorts, Instagram Reels and Facebook Reels publish.

  shortform-preflight <file>... [--platform <ids>] [--api] [--json | --markdown] [--loudness] [--safe-zones]

  --platform   comma-separated: ${platformIds.join(", ")} (default: all four)
  --api        check against the publishing API rules instead of app uploads
  --json       print JSON (an object for one file, an array for several)
  --markdown   print Markdown tables (for a GitHub job summary)
  --loudness   also measure integrated loudness and true peak with ffmpeg (measured only, no pass or fail)
  --safe-zones print where to find safe zones for text placement

Exit codes: 0 no check failed, 1 a check failed, 2 bad input (missing file, no ffprobe, unknown option).
Needs ffprobe (FFmpeg) on PATH, or FFPROBE_PATH and FFMPEG_PATH set. Sources: data/upload-specs.json.`;

function bad(message) {
  process.stderr.write(`shortform-preflight: ${message}\n`);
  process.exit(2);
}

function parse(argv) {
  const o = { files: [], platform: undefined, api: false, json: false, markdown: false, loudness: false, safeZones: false };
  const flags = { "--api": "api", "--json": "json", "--markdown": "markdown", "--loudness": "loudness", "--safe-zones": "safeZones" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") {
      o.files.push(...argv.slice(i + 1));
      break;
    }
    if (a === "--help" || a === "-h") {
      process.stdout.write(`${HELP}\n`);
      process.exit(0);
    }
    if (a === "--version" || a === "-v") {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
    }
    if (Object.hasOwn(flags, a)) {
      o[flags[a]] = true;
      continue;
    }
    if (a === "--platform" || a.startsWith("--platform=")) {
      if (o.platform !== undefined) bad("--platform is given twice");
      const value = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[(i += 1)];
      if (value === undefined || value === "" || value.startsWith("--")) bad("--platform needs a value, e.g. --platform tiktok,youtube-shorts");
      o.platform = value;
      continue;
    }
    if (a.startsWith("-") && a !== "-") bad(`unknown option ${a} (see --help)`);
    o.files.push(a);
  }
  if (o.json && o.markdown) bad("use --json or --markdown, not both");
  return o;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function describe(p) {
  const v = p.video;
  const parts = [
    measures.container.show(p.container, p),
    `${v.width} x ${v.height}${v.aspect ? ` (${measures.aspect.show(v.aspect, p)})` : ""}`,
    p.durationSeconds === null ? "length unknown" : measures.duration.show(p.durationSeconds, p),
    v.fps ? measures.fps.show(v.fps, p) : "frame rate unknown",
    `${measures.videoCodec.show(v.codec, p)}${v.chroma ? ` ${v.chroma}` : ""}`,
    p.audio ? [measures.audioCodec.show(p.audio.codec, p), p.audio.sampleRate && measures.sampleRate.show(p.audio.sampleRate, p), p.audio.channels && ({ 1: "mono", 2: "stereo" }[p.audio.channels] ?? `${p.audio.channels} channels`)].filter(Boolean).join(" ") : "no audio",
    measures.fileSize.show(p.sizeBytes, p),
  ];
  return parts.join(", ");
}

function routeLine(r) {
  if (r.route === "app") return "Rules for app uploads. Rows marked api* use a publishing API figure where the app publishes none: they warn, never fail.";
  return `Rules for the publishing APIs${r.platforms.some((p) => p.id === "youtube-shorts") ? " (YouTube's rules cover any upload)" : ""}.`;
}

function loudnessLine(l) {
  if (l === undefined) return null;
  if (l === null) return "Loudness: no audio stream.";
  const f = (x) => (x === null ? "unknown" : x === -Infinity ? "-inf" : String(x));
  return `Loudness, measured (none of the pages above gives a loudness figure): integrated ${f(l.integratedLufs)} LUFS, true peak ${f(l.truePeakDbtp)} dBTP, range ${f(l.rangeLu)} LU`;
}

function text(results, o) {
  const out = [];
  for (const { file, probe: p, result: r, loudness: l } of results) {
    const sources = [];
    const ref = (s) => {
      if (!s) return "";
      let i = sources.indexOf(s);
      if (i === -1) i = sources.push(s) - 1;
      return `[${i + 1}]`;
    };
    const rows = r.platforms.flatMap((pl) => pl.rows);
    const w = (key, cap) => Math.min(cap, Math.max(...rows.map((x) => String(x[key]).length)));
    const wc = w("check", 14);
    const ws = w("shown", 22);
    const wr = w("rule", 34);
    out.push(file, describe(p), routeLine(r), "");
    for (const pl of r.platforms) {
      out.push(`${pl.name}: ${pl.status}`);
      for (const x of pl.rows) {
        const route = `${x.route}${x.otherRoute ? "*" : ""}`;
        out.push(`  ${x.status.padEnd(4)}  ${x.check.padEnd(wc)}  ${String(x.shown).padEnd(ws)}  ${x.rule.padEnd(wr)}  ${route.padEnd(4)}  ${ref(x.source)}`.trimEnd());
        if (x.note && x.status !== "pass") out.push(`        ${x.note}`);
      }
      out.push("");
    }
    out.push("Sources");
    sources.forEach((s, i) => out.push(`  [${i + 1}] ${s.publisher}: ${s.title}, checked ${s.checked}`, `      ${s.url}`));
    out.push("");
    const ll = loudnessLine(l);
    if (ll) out.push(ll);
    out.push(`${r.counts.fail} fail, ${r.counts.warn} warn, ${r.counts.pass} pass, ${r.counts.info} info`);
    if (o.safeZones) out.push(SAFE_ZONES);
    out.push("");
  }
  return out.join("\n");
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function markdown(results, o) {
  const failed = results.filter((x) => !x.result.ok).length;
  const out = ["## Short-form preflight", "", `${plural(results.length, "file")} checked, ${failed} with a fail.`, ""];
  for (const { file, probe: p, result: r, loudness: l } of results) {
    out.push(`### ${cell(basename(file))}`, "", `${cell(describe(p))}. ${routeLine(r)}`, "");
    out.push("| Platform | Check | Result | File | Published figure | Route | Source |", "|---|---|---|---|---|---|---|");
    for (const pl of r.platforms) {
      for (const x of pl.rows) {
        const result = x.status === "fail" ? "**fail**" : x.status;
        const note = x.note && x.status !== "pass" ? `<br>${cell(x.note)}` : "";
        const src = x.source ? `[${cell(x.source.publisher)}](${x.source.url})` : "";
        out.push(`| ${cell(pl.name)} | ${cell(x.check)} | ${result} | ${cell(x.shown)} | ${cell(x.rule)}${note} | ${x.route}${x.otherRoute ? "*" : ""} | ${src} |`);
      }
    }
    out.push("");
    const ll = loudnessLine(l);
    if (ll) out.push(ll, "");
    out.push(`${r.counts.fail} fail, ${r.counts.warn} warn, ${r.counts.pass} pass, ${r.counts.info} info`, "");
  }
  if (o.safeZones) out.push(SAFE_ZONES, "");
  return out.join("\n");
}

const o = parse(process.argv.slice(2));
if (o.files.length === 0) {
  if (o.safeZones) {
    process.stdout.write(`${SAFE_ZONES}\n`);
    process.exit(0);
  }
  bad("no file given (see --help)");
}
let platforms;
try {
  platforms = parsePlatforms(o.platform);
} catch (e) {
  bad(e.message);
}

const results = [];
for (const file of o.files) {
  try {
    const p = probe(file);
    const result = check(p, { platforms, api: o.api });
    const entry = { file, probe: p, result };
    if (o.loudness) entry.loudness = p.audio ? loudness(file) : null;
    results.push(entry);
  } catch (e) {
    if (e.code === "EBADINPUT" || e.code === "ENOTOOL") bad(e.message);
    throw e;
  }
}

if (o.json) {
  const json = results.map(({ file, probe: p, result: r, loudness: l }) => ({ ...r, file, probe: p, ...(l !== undefined ? { loudness: l } : {}) }));
  process.stdout.write(`${JSON.stringify(json.length === 1 ? json[0] : json, (k, v) => (v === -Infinity ? "-inf" : v), 2)}\n`);
} else if (o.markdown) {
  process.stdout.write(markdown(results, o));
} else {
  process.stdout.write(text(results, o));
}
process.exit(results.every((x) => x.result.ok) ? 0 : 1);
