import { readFileSync, statSync, openSync, readSync, fstatSync, closeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { extname, resolve } from "node:path";

const load = (name) => JSON.parse(readFileSync(new URL(`./data/${name}.json`, import.meta.url), "utf8"));

export const uploadSpecs = load("upload-specs");
export const lengthLimits = load("length-limits");
export const platformIds = uploadSpecs.platforms.map((p) => p.id);

// Durations like 180.0 must pass and 180.05 must fail; this only absorbs float noise.
const EPS = 1e-9;
// A stream encoded at 128k averages a hair under it (127,959 bps), so bitrate floors allow 1%.
const BITRATE_SLACK = 0.01;
const BITRATES = new Set(["videoBitrate", "audioBitrate"]);
const STATUS_RANK = { fail: 3, warn: 2, pass: 1, info: 0 };
const AUDIO = new Set(["audioCodec", "aacProfile", "sampleRate", "channels", "audioBitrate"]);
// Box layout only exists in MP4 and MOV files; for other containers these rows are skipped.
const LAYOUT = new Set(["editList", "moovFirst"]);

export const measures = {
  container: { label: "container", show: (v) => CONTAINER_NAMES[v] ?? String(v).toUpperCase() },
  videoCodec: { label: "video codec", show: (v) => CODEC_NAMES[v] ?? v },
  duration: { label: "length", show: (v) => `${trim(v, 3)} s` },
  aspect: { label: "aspect ratio", show: (v, p) => aspectText(v, p) },
  minSide: { label: "shorter side", show: (v) => `${v} px` },
  maxSide: { label: "longer side", show: (v) => `${v} px` },
  width: { label: "width", show: (v) => `${v} px` },
  size: { label: "frame size", show: (v) => v.replace("x", " x ") },
  fps: { label: "frame rate", show: (v) => `${trim(v, 3)} fps` },
  videoBitrate: { label: "video bitrate", show: (v, p) => `${bitrateText(v)}${p.video.bitrateFrom === "file" ? " (file total)" : ""}` },
  chroma: { label: "chroma", show: (v, p) => (p.video.pixFmt && v !== p.video.pixFmt ? `${v} (${p.video.pixFmt})` : v) },
  scan: { label: "scan", show: (v) => v },
  moovFirst: { label: "moov atom", show: (v) => (v ? "at the front" : "after the media") },
  editList: { label: "edit list", show: (v) => (v ? "present" : "none") },
  fileSize: { label: "file size", show: (v) => bytesText(v) },
  audioCodec: { label: "audio codec", show: (v) => CODEC_NAMES[v] ?? v },
  aacProfile: { label: "AAC profile", show: (v) => v },
  sampleRate: { label: "sample rate", show: (v) => `${trim(v / 1000, 3)} kHz` },
  channels: { label: "channels", show: (v) => ({ 1: "1 (mono)", 2: "2 (stereo)" })[v] ?? String(v) },
  audioBitrate: { label: "audio bitrate", show: (v) => bitrateText(v) },
};

const CONTAINER_NAMES = { mp4: "MP4", mov: "MOV", webm: "WebM", mkv: "MKV", "3gp": "3GP", avi: "AVI", mpeg: "MPEG-PS", ts: "MPEG-TS", flv: "FLV" };
const CODEC_NAMES = { h264: "H.264", hevc: "H.265 (HEVC)", vp8: "VP8", vp9: "VP9", av1: "AV1", prores: "ProRes", mpeg4: "MPEG-4 Part 2", aac: "AAC", opus: "Opus", mp3: "MP3", ac3: "AC-3", eac3: "E-AC-3", flac: "FLAC", vorbis: "Vorbis" };

function trim(v, places) {
  return String(Math.round(v * 10 ** places) / 10 ** places);
}
function bitrateText(bps) {
  return bps >= 1e6 ? `${trim(bps / 1e6, 2)} Mbps` : `${trim(bps / 1e3, 1)} kbps`;
}
function bytesText(b) {
  if (b >= 1e9) return `${trim(b / 1e9, 2)} GB`;
  if (b >= 1e6) return `${trim(b / 1e6, 2)} MB`;
  return `${trim(b / 1e3, 1)} kB`;
}
function gcd(a, b) {
  return b ? gcd(b, a % b) : a;
}
function aspectText(v, p) {
  const w = p.video?.displayWidth;
  const h = p.video?.displayHeight;
  if (Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0) {
    const g = gcd(w, h);
    if (w / g <= 64 && h / g <= 64) return `${w / g}:${h / g}`;
  }
  return trim(v, 4);
}

function ratio(text) {
  const m = /^(\d+(?:\.\d+)?)[/:](\d+(?:\.\d+)?)$/.exec(String(text ?? ""));
  if (!m || Number(m[2]) === 0 || Number(m[1]) === 0) return null;
  return Number(m[1]) / Number(m[2]);
}
const num = (v) => (v === undefined || v === null || v === "N/A" || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function rotationOf(stream) {
  const side = (stream.side_data_list ?? []).find((d) => d && typeof d.rotation === "number");
  const r = side ? side.rotation : num(stream.tags?.rotate);
  return r === null ? 0 : r;
}

function chromaOf(pixFmt) {
  if (!pixFmt) return null;
  if (/^(yuvj?420|yuva420|nv12|nv21|p01[026])/.test(pixFmt)) return "4:2:0";
  if (/^(yuvj?422|yuva422|nv16|nv20|y210|y212|p21[026]|uyvy422|yuyv422)/.test(pixFmt)) return "4:2:2";
  if (/^(yuvj?444|yuva444|nv24|nv42|ayuv|vuya|gbr|rgb|bgr|argb|abgr|rgba|bgra|0rgb|rgb0|0bgr|bgr0|x2rgb|x2bgr)/.test(pixFmt)) return "4:4:4";
  if (/^yuvj?411/.test(pixFmt)) return "4:1:1";
  if (/^yuvj?410/.test(pixFmt)) return "4:1:0";
  if (/^(gray|ya)/.test(pixFmt)) return "4:0:0";
  return pixFmt;
}

function scanOf(fieldOrder) {
  if (fieldOrder === "progressive") return "progressive";
  if (["tt", "bb", "tb", "bt"].includes(fieldOrder)) return "interlaced";
  return null;
}

function containerOf(format, file) {
  const names = String(format.format_name ?? "").split(",");
  const brand = String(format.tags?.major_brand ?? "").trim().toLowerCase();
  const ext = extname(String(file ?? "")).slice(1).toLowerCase();
  if (names.includes("mov") || names.includes("mp4")) {
    if (brand === "qt") return "mov";
    if (brand.startsWith("3g")) return "3gp";
    if (!brand) return ext === "mov" ? "mov" : "mp4";
    return "mp4";
  }
  // ffprobe names WebM and Matroska the same; the extension tells them apart.
  if (names.includes("matroska") || names.includes("webm")) return ext === "webm" ? "webm" : "mkv";
  const map = { mpeg: "mpeg", mpegts: "ts", avi: "avi", flv: "flv", asf: "asf", ogg: "ogg" };
  return map[names[0]] ?? (names[0] || null);
}

/** Turns ffprobe's JSON (-show_format -show_streams) into the shape check() reads. */
export function normalize(ffprobe, extra = {}) {
  const streams = ffprobe?.streams ?? [];
  const format = ffprobe?.format ?? {};
  const v = streams.find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic));
  const a = streams.find((s) => s.codec_type === "audio");
  const file = extra.file ?? format.filename ?? null;
  let video = null;
  if (v) {
    const codedWidth = num(v.width);
    const codedHeight = num(v.height);
    const rotation = rotationOf(v);
    const turned = Math.abs(rotation) % 180 === 90;
    const sar = ratio(v.sample_aspect_ratio) ?? 1;
    const width = turned ? codedHeight : codedWidth;
    const height = turned ? codedWidth : codedHeight;
    const shownW = codedWidth === null ? null : turned ? codedHeight : Math.round(codedWidth * sar);
    const shownH = codedHeight === null ? null : turned ? Math.round(codedWidth * sar) : codedHeight;
    const fps = ratio(v.avg_frame_rate) ?? ratio(v.r_frame_rate);
    const audioRate = a ? num(a.bit_rate) : null;
    let bitrate = num(v.bit_rate);
    let bitrateFrom = bitrate === null ? null : "stream";
    if (bitrate === null && num(format.bit_rate) !== null) {
      bitrate = num(format.bit_rate) - (audioRate ?? 0);
      bitrateFrom = "file";
    }
    video = {
      codec: v.codec_name ?? null,
      profile: v.profile ?? null,
      width,
      height,
      codedWidth,
      codedHeight,
      rotation,
      sar,
      displayWidth: shownW,
      displayHeight: shownH,
      aspect: shownW && shownH ? shownW / shownH : null,
      fps,
      bitrate,
      bitrateFrom,
      pixFmt: v.pix_fmt ?? null,
      chroma: chromaOf(v.pix_fmt),
      scan: scanOf(v.field_order),
      hdr: ["smpte2084", "arib-std-b67"].includes(v.color_transfer),
    };
  }
  const audio = a
    ? { codec: a.codec_name ?? null, profile: a.profile ?? null, sampleRate: num(a.sample_rate), channels: num(a.channels), bitrate: num(a.bit_rate) }
    : null;
  return {
    file,
    sizeBytes: extra.sizeBytes ?? num(format.size),
    container: containerOf(format, file),
    formatName: format.format_name ?? null,
    durationSeconds: num(format.duration) ?? (v ? num(v.duration) : null),
    video,
    audio,
    moovFirst: extra.moovFirst ?? null,
    editList: extra.editList ?? null,
  };
}

function eachBox(buf, start, end, fn) {
  let pos = start;
  while (pos + 8 <= end) {
    let len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    let head = 8;
    if (len === 1 && pos + 16 <= end) {
      len = Number(buf.readBigUInt64BE(pos + 8));
      head = 16;
    } else if (len === 0) len = end - pos;
    if (len < head || pos + len > end) return;
    if (fn(type, pos + head, pos + len) === true) return;
    pos += len;
  }
}

function hasEditList(moov) {
  let found = false;
  eachBox(moov, 0, moov.length, (type, s, e) => {
    if (type !== "trak") return;
    eachBox(moov, s, e, (t2, s2, e2) => {
      if (t2 !== "edts") return;
      eachBox(moov, s2, e2, (t3, s3, e3) => {
        // elst: version and flags (4 bytes), then the entry count.
        if (t3 === "elst" && e3 - s3 >= 8 && moov.readUInt32BE(s3 + 4) > 0) found = true;
        return found;
      });
      return found;
    });
    return found;
  });
  return found;
}

/** Reads the top-level boxes of an MP4 or MOV file: is moov before mdat, and does any track carry an edit list. */
export function readLayout(file) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const head = Buffer.alloc(16);
    const order = [];
    let moov = null;
    let pos = 0;
    while (pos + 8 <= size && order.length < 10000) {
      head.fill(0);
      readSync(fd, head, 0, 16, pos);
      let len = head.readUInt32BE(0);
      const type = head.toString("latin1", 4, 8);
      let hl = 8;
      if (len === 1) {
        len = Number(head.readBigUInt64BE(8));
        hl = 16;
      } else if (len === 0) len = size - pos;
      if (len < hl) break;
      order.push(type);
      if (type === "moov" && moov === null && len - hl <= 512 * 1024 * 1024) {
        moov = Buffer.alloc(len - hl);
        readSync(fd, moov, 0, len - hl, pos + hl);
      }
      pos += len;
    }
    const iMoov = order.indexOf("moov");
    const iMdat = order.indexOf("mdat");
    return {
      moovFirst: iMoov === -1 ? null : iMdat === -1 || iMoov < iMdat,
      editList: moov ? hasEditList(moov) : null,
    };
  } finally {
    closeSync(fd);
  }
}

function run(bin, args, envName) {
  const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error && r.error.code === "ENOENT") {
    const e = new Error(`${bin} not found: install FFmpeg (https://ffmpeg.org/download.html) or set ${envName}`);
    e.code = "ENOTOOL";
    throw e;
  }
  if (r.error) throw r.error;
  return r;
}
const ffprobePath = () => process.env.FFPROBE_PATH || "ffprobe";
// The file: prefix keeps names with a colon or a leading dash from reading as a protocol or an option.
const local = (file) => `file:${resolve(file)}`;
const ffmpegPath = () => process.env.FFMPEG_PATH || "ffmpeg";

const lastLine = (stderr, file) => String(stderr || "").trim().split("\n").pop().split(`${local(file)}: `).join("");

function badInput(message) {
  const e = new Error(message);
  e.code = "EBADINPUT";
  return e;
}

/** Runs ffprobe on a file and returns the normalized probe result. */
export function probe(file) {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    throw badInput(`file not found: ${file}`);
  }
  if (!stat.isFile()) throw badInput(`not a file: ${file}`);
  const r = run(ffprobePath(), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-i", local(file)], "FFPROBE_PATH");
  if (r.status !== 0) throw badInput(`ffprobe could not read ${file}: ${lastLine(r.stderr, file) || `exit ${r.status}`}`);
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    throw badInput(`ffprobe gave no readable output for ${file}`);
  }
  const base = normalize(json, { file, sizeBytes: stat.size });
  if (!base.video) throw badInput(`no video stream in ${file}`);
  const layout = ["mp4", "mov", "3gp"].includes(base.container) ? readLayout(file) : {};
  return { ...base, moovFirst: layout.moovFirst ?? null, editList: layout.editList ?? null };
}

/** Measures integrated loudness, loudness range and true peak with ffmpeg's ebur128 filter. Measurement only. */
export function loudness(file) {
  const r = run(ffmpegPath(), ["-hide_banner", "-nostats", "-i", local(file), "-map", "0:a:0", "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"], "FFMPEG_PATH");
  if (r.status !== 0) {
    if (/matches no streams|does not contain any stream/i.test(r.stderr)) return null;
    throw badInput(`ffmpeg could not measure loudness for ${file}: ${lastLine(r.stderr, file)}`);
  }
  const summary = r.stderr.slice(r.stderr.lastIndexOf("Summary:"));
  const pick = (re) => {
    const m = re.exec(summary);
    if (!m) return null;
    return m[1] === "-inf" ? -Infinity : Number(m[1]);
  };
  return {
    integratedLufs: pick(/I:\s+(-?[\d.]+|-inf) LUFS/),
    rangeLu: pick(/LRA:\s+(-?[\d.]+) LU/),
    truePeakDbtp: pick(/Peak:\s+(-?[\d.]+|-inf) dBFS/),
  };
}

function valueOf(p, measure) {
  const v = p.video ?? {};
  const a = p.audio;
  switch (measure) {
    case "container": return p.container;
    case "videoCodec": return v.codec;
    case "duration": return p.durationSeconds;
    case "aspect": return v.aspect;
    case "minSide": return v.width && v.height ? Math.min(v.width, v.height) : null;
    case "maxSide": return v.width && v.height ? Math.max(v.width, v.height) : null;
    case "width": return v.width;
    case "size": return v.width && v.height ? `${v.width}x${v.height}` : null;
    case "fps": return v.fps;
    case "videoBitrate": return v.bitrate;
    case "chroma": return v.chroma;
    case "scan": return v.scan;
    case "moovFirst": return p.moovFirst;
    case "editList": return p.editList;
    case "fileSize": return p.sizeBytes;
    case "audioCodec": return a?.codec;
    case "aacProfile": return a?.codec === "aac" ? a.profile : undefined;
    case "sampleRate": return a?.sampleRate;
    case "channels": return a?.channels;
    case "audioBitrate": return a?.bitrate;
    default: throw new RangeError(`unknown measure ${measure}`);
  }
}

const same = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= EPS : a === b);

// Returns [within, note]. within is true, false, or "near" (inside the decimal reading of a size, outside the binary one).
function test(rule, value, p) {
  if (rule.table) {
    const t = rule.table;
    const side = Math.min(p.video.width, p.video.height);
    const rows = p.video.hdr ? t.hdr : t.sdr;
    const row = rows.find((r) => side >= r.side) ?? rows[rows.length - 1];
    const col = p.video.fps > 30.5 ? 1 : 0;
    const low = row.mbps[col];
    const where = `${p.video.hdr ? "HDR " : ""}${row.type} at ${col ? "48, 50 or 60" : "24, 25 or 30"} fps: ${row.text[col]}`;
    return [low === null ? false : value >= low * 1e6 * (1 - BITRATE_SLACK), `recommended for ${where}`];
  }
  if (rule.byChannels) {
    const want = rule.byChannels[String(p.audio?.channels)];
    if (!want) return [true, null];
    return [value >= want * (1 - BITRATE_SLACK), `recommended for this channel count: ${bitrateText(want)}`];
  }
  if (rule.unit) {
    const pow = { kB: 1, MB: 2, GB: 3 }[rule.unit];
    const dec = rule.max * 1000 ** pow;
    const bin = rule.max * 1024 ** pow;
    if (value <= dec) return [true, null];
    if (value <= bin) return ["near", `between ${rule.max} ${rule.unit} counted in 1000s and in 1024s; the page does not say which`];
    return [false, null];
  }
  let ok = true;
  if (rule.oneOf) ok = rule.oneOf.includes(value);
  if (Object.hasOwn(rule, "equals")) ok = ok && same(value, rule.equals);
  if (typeof rule.min === "number") ok = ok && value >= (BITRATES.has(rule.measure) ? rule.min * (1 - BITRATE_SLACK) : rule.min - EPS);
  if (typeof rule.max === "number") ok = ok && value <= rule.max + EPS;
  return [ok, null];
}

function evaluate(rule, value, p, otherRoute, source) {
  const kind = rule.kind;
  const [within, extra] = test(rule, value, p);
  let status;
  if (kind === "recommended" || kind === "listed") status = "info";
  else if (within === true) status = "pass";
  else if (within === "near") status = "warn";
  else if (kind === "limit" && !otherRoute) status = "fail";
  else status = "warn";
  const notes = [];
  if (extra) notes.push(extra);
  if (rule.note && status !== "pass") notes.push(rule.note);
  if (otherRoute && status === "warn" && kind === "limit" && within === false) notes.push("a publishing API limit; no app figure is published, so this warns");
  return {
    id: rule.id,
    check: measures[rule.measure].label,
    measure: rule.measure,
    status,
    value,
    shown: measures[rule.measure].show(value, p),
    rule: rule.text,
    kind,
    route: rule.route,
    otherRoute,
    note: notes.join("; ") || null,
    quote: rule.quote,
    source,
  };
}

/** Parses a platform list ("tiktok,youtube-shorts", an array, or "all"). Throws RangeError on an unknown id. */
export function parsePlatforms(input) {
  if (input === undefined || input === null || input === "all") return [...platformIds];
  const list = (Array.isArray(input) ? input : String(input).split(",")).map((s) => String(s).trim()).filter(Boolean);
  if (list.length === 0) throw new RangeError(`no platform given. Use one or more of: ${platformIds.join(", ")}`);
  if (list.includes("all")) return [...platformIds];
  for (const id of list) {
    if (!platformIds.includes(id)) throw new RangeError(`unknown platform "${id}". Use one or more of: ${platformIds.join(", ")}`);
  }
  return [...new Set(list)];
}

/** Checks a probe result against each platform's published figures. Pure: no files, no ffprobe. */
export function check(p, opts = {}) {
  if (!p || !p.video) throw new RangeError("check needs a probe result with a video stream");
  const route = opts.api ? "api" : "app";
  const ids = parsePlatforms(opts.platforms);
  const counts = { fail: 0, warn: 0, pass: 0, info: 0 };
  const platforms = ids.map((id) => {
    const spec = uploadSpecs.platforms.find((x) => x.id === id);
    const own = (r) => r.route === route || r.route === "any";
    const covered = new Set(spec.rules.filter(own).map((r) => r.measure));
    const rows = [];
    for (const rule of spec.rules) {
      if (!own(rule) && covered.has(rule.measure)) continue;
      if (AUDIO.has(rule.measure) && !p.audio) continue;
      const value = valueOf(p, rule.measure);
      if (value === undefined) continue;
      if (value === null && LAYOUT.has(rule.measure) && !["mp4", "mov", "3gp"].includes(p.container)) continue;
      const source = uploadSpecs.sources[rule.source];
      if (value === null) {
        rows.push({ id: rule.id, check: measures[rule.measure].label, measure: rule.measure, status: "info", value: null, shown: "not read", rule: rule.text, kind: rule.kind, route: rule.route, otherRoute: !own(rule), note: "could not read this from the file", quote: rule.quote, source });
        continue;
      }
      rows.push(evaluate(rule, value, p, !own(rule), source));
    }
    if (!p.audio) rows.push({ id: "audio", check: "audio", measure: "audio", status: "info", value: null, shown: "none", rule: "no audio figure applies", kind: "listed", route: "any", otherRoute: false, note: "the file has no audio stream; none of these pages requires one", quote: null, source: null });
    for (const r of rows) counts[r.status] += 1;
    const worst = rows.reduce((w, r) => (STATUS_RANK[r.status] > STATUS_RANK[w] ? r.status : w), "info");
    return { id, name: spec.name, status: worst === "info" ? "pass" : worst, note: spec.note, rows };
  });
  return { file: p.file ?? null, route, ok: counts.fail === 0, counts, platforms };
}
