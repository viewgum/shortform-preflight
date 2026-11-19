#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { probe, check, loudness, parsePlatforms, platformIds, routeIds, tiktokEndpoints, measures } from "../index.mjs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const SPECS_REPO = "https://github.com/viewgum/short-form-video-specs";
const SAFE_ZONES = `Text placement is not checked here. Safe zones for all four apps: ${SPECS_REPO}`;

const HELP = `shortform-preflight ${VERSION}
Checks video files against the upload limits TikTok, YouTube Shorts, Instagram Reels and Facebook Reels publish.

  shortform-preflight <file>... [--platform <ids>] [--route app|web|api | --api] [--tiktok-endpoint upload|direct] [--tiktok-max-seconds <n>]
                      [--json | --markdown] [--loudness] [--safe-zones]

  --platform            comma-separated: ${platformIds.join(", ")}, or all (the default)
  --route               app: uploads in the phone app (the default); web: uploads on the website; api: the publishing APIs
  --api                 the same as --route api
  --tiktok-endpoint     TikTok API endpoint, upload (default) or direct
  --tiktok-max-seconds  Direct Post account maximum (max_video_post_duration_sec). Without it the check is incomplete.
  --json                print JSON (an object for one file, an array for several)
  --markdown            print Markdown tables (for a GitHub job summary)
  --loudness            also measure integrated loudness and true peak with ffmpeg (measured only, no pass or fail)
  --safe-zones          print where to find safe zones for text placement

Exit codes: 0 every check passed or warned, 1 a check failed or a limit could not be read,
2 bad input (missing file, still image, no ffprobe, unknown option).
Needs ffprobe (FFmpeg) on PATH, or FFPROBE_PATH and FFMPEG_PATH set. Sources: data/upload-specs.json.`;

class BadInput extends Error {}
const bad = (message) => {
  throw new BadInput(message);
};

const VALUED = { "--platform": "platform", "--route": "route", "--tiktok-endpoint": "tiktokEndpoint", "--tiktok-max-seconds": "tiktokMaxSeconds" };
const FLAGS = { "--api": "api", "--json": "json", "--markdown": "markdown", "--loudness": "loudness", "--safe-zones": "safeZones" };

function parse(argv) {
  const o = { files: [], platform: undefined, route: undefined, tiktokMaxSeconds: undefined, api: false, json: false, markdown: false, loudness: false, safeZones: false, help: false, version: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") {
      o.files.push(...argv.slice(i + 1));
      break;
    }
    if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--version" || a === "-v") o.version = true;
    else if (Object.hasOwn(FLAGS, a)) o[FLAGS[a]] = true;
    else {
      const name = a.includes("=") ? a.slice(0, a.indexOf("=")) : a;
      if (Object.hasOwn(VALUED, name)) {
        const key = VALUED[name];
        if (o[key] !== undefined) bad(`${name} is given twice`);
        const value = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[(i += 1)];
        if (value === undefined || value === "" || value.startsWith("--")) bad(`${name} needs a value (see --help)`);
        o[key] = value;
      } else if (a.startsWith("-") && a !== "-") bad(`unknown option ${a} (see --help)`);
      else o.files.push(a);
    }
  }
  if (o.json && o.markdown) bad("use --json or --markdown, not both");
  if (o.route !== undefined && !routeIds.includes(o.route)) bad(`unknown route "${o.route}". Use one of: ${routeIds.join(", ")}`);
  if (o.api && o.route !== undefined && o.route !== "api") bad(`use --api or --route ${o.route}, not both`);
  if (o.api) o.route = "api";
  if (o.tiktokEndpoint !== undefined && !tiktokEndpoints.includes(o.tiktokEndpoint)) bad("--tiktok-endpoint must be upload or direct");
  if (o.tiktokMaxSeconds !== undefined) {
    if (!/^\d+(\.\d+)?$/.test(o.tiktokMaxSeconds) || Number(o.tiktokMaxSeconds) <= 0) bad(`--tiktok-max-seconds needs a number of seconds over 0, got ${o.tiktokMaxSeconds}`);
    o.tiktokMaxSeconds = Number(o.tiktokMaxSeconds);
  }
  return o;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function describe(p) {
  const v = p.video;
  const parts = [
    p.container ? measures.container.show(p.container, p) : "container unknown",
    `${v.width} x ${v.height}${v.aspect ? ` (${measures.aspect.show(v.aspect, p)})` : ""}`,
    p.durationSeconds === null ? "length unknown" : measures.duration.show(p.durationSeconds, p),
    v.fps ? measures.fps.show(v.fps, p) : "frame rate unknown",
    `${v.codec === null ? "video codec unknown" : measures.videoCodec.show(v.codec, p)}${v.chroma ? ` ${v.chroma}` : ""}`,
    p.audio ? [p.audio.codec === null ? "audio codec unknown" : measures.audioCodec.show(p.audio.codec, p), p.audio.sampleRate && measures.sampleRate.show(p.audio.sampleRate, p), p.audio.channels && ({ 1: "mono", 2: "stereo" }[p.audio.channels] ?? `${p.audio.channels} channels`)].filter(Boolean).join(" ") : "no audio",
    p.sizeBytes === null ? "size unknown" : measures.fileSize.show(p.sizeBytes, p),
  ];
  return parts.join(", ");
}

const FALLBACK = "Rows marked api* use a publishing API figure where none is published for this route: they warn, never fail.";
function routeLine(r) {
  if (r.route === "app") return `Rules for uploads in the phone app. ${FALLBACK}`;
  if (r.route === "web") return `Rules for uploads on the website; where a platform's pages do not split app and web uploads, its app figures apply. ${FALLBACK}`;
  return `Rules for the publishing APIs${r.platforms.some((p) => p.id === "youtube-shorts") ? " (YouTube's Shorts rule covers any upload)" : ""}.`;
}

function countsLine(c) {
  return `${c.fail} fail, ${c.unknown ? `${c.unknown} unknown, ` : ""}${c.warn} warn, ${c.pass} pass, ${c.info} info`;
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
    const wt = w("status", 7);
    const wc = w("check", 14);
    const ws = w("shown", 22);
    const wr = w("rule", 40);
    out.push(file, describe(p), routeLine(r), "");
    for (const pl of r.platforms) {
      out.push(`${pl.name}: ${pl.status}`);
      for (const x of pl.rows) {
        const route = `${x.route}${x.otherRoute ? "*" : ""}`;
        out.push(`  ${x.status.padEnd(wt)}  ${x.check.padEnd(wc)}  ${String(x.shown).padEnd(ws)}  ${x.rule.padEnd(wr)}  ${route.padEnd(4)}  ${ref(x.source)}`.trimEnd());
        if (x.note && x.status !== "pass") out.push(`        ${x.note}`);
      }
      out.push("");
    }
    out.push("Sources");
    sources.forEach((s, i) => out.push(`  [${i + 1}] ${s.publisher}: ${s.title}, checked ${s.checked}`, `      ${s.url}`));
    out.push("");
    const ll = loudnessLine(l);
    if (ll) out.push(ll);
    out.push(countsLine(r.counts));
    if (o.safeZones) out.push(SAFE_ZONES);
    out.push("");
  }
  return out.join("\n");
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function markdown(results, o) {
  const notOk = results.filter((x) => !x.result.ok).length;
  const out = ["## Short-form preflight", "", `${plural(results.length, "file")} checked, ${notOk} with a fail or a limit it could not read.`, ""];
  for (const { file, probe: p, result: r, loudness: l } of results) {
    out.push(`### ${cell(basename(file))}`, "", `${cell(describe(p))}. ${routeLine(r)}`, "");
    out.push("| Platform | Check | Result | File | Published figure | Route | Source |", "|---|---|---|---|---|---|---|");
    for (const pl of r.platforms) {
      for (const x of pl.rows) {
        const result = x.status === "fail" || x.status === "unknown" ? `**${x.status}**` : x.status;
        const note = x.note && x.status !== "pass" ? `<br>${cell(x.note)}` : "";
        const src = x.source ? `[${cell(x.source.publisher)}](${x.source.url})` : "";
        out.push(`| ${cell(pl.name)} | ${cell(x.check)} | ${result} | ${cell(x.shown)} | ${cell(x.rule)}${note} | ${x.route}${x.otherRoute ? "*" : ""} | ${src} |`);
      }
    }
    out.push("");
    const ll = loudnessLine(l);
    if (ll) out.push(ll, "");
    out.push(countsLine(r.counts), "");
  }
  if (o.safeZones) out.push(SAFE_ZONES, "");
  return out.join("\n");
}

// Returns the output and the exit code; the caller sets process.exitCode so a piped stdout drains before Node exits.
function main(argv) {
  const o = parse(argv);
  if (o.help) return { out: `${HELP}\n`, code: 0 };
  if (o.version) return { out: `${VERSION}\n`, code: 0 };
  if (o.files.length === 0) {
    if (o.safeZones) return { out: `${SAFE_ZONES}\n`, code: 0 };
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
      const result = check(p, { platforms, route: o.route, tiktokEndpoint: o.tiktokEndpoint, tiktokMaxSeconds: o.tiktokMaxSeconds });
      const entry = { file, probe: p, result };
      if (o.loudness) entry.loudness = p.audio ? loudness(file) : null;
      results.push(entry);
    } catch (e) {
      if (e.code === "EBADINPUT" || e.code === "ENOTOOL") bad(e.message);
      throw e;
    }
  }
  let out;
  if (o.json) {
    const json = results.map(({ file, probe: p, result: r, loudness: l }) => ({ ...r, file, probe: p, ...(l !== undefined ? { loudness: l } : {}) }));
    out = `${JSON.stringify(json.length === 1 ? json[0] : json, (k, v) => (v === -Infinity ? "-inf" : v), 2)}\n`;
  } else if (o.markdown) out = markdown(results, o);
  else out = text(results, o);
  return { out, code: results.every((x) => x.result.ok) ? 0 : 1 };
}

try {
  const { out, code } = main(process.argv.slice(2));
  process.stdout.write(out);
  process.exitCode = code;
} catch (e) {
  if (!(e instanceof BadInput)) throw e;
  process.stderr.write(`shortform-preflight: ${e.message}\n`);
  process.exitCode = 2;
}
