import { readFileSync, statSync, openSync, readSync, fstatSync, closeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const load = (name) => JSON.parse(readFileSync(new URL(`./data/${name}.json`, import.meta.url), "utf8"));

export const uploadSpecs = load("upload-specs");
export const lengthLimits = load("length-limits");
export const platformIds = uploadSpecs.platforms.map((p) => p.id);
export const routeIds = ["app", "web", "api"];
export const tiktokEndpoints = ["upload", "direct"];

// Durations like 180.0 must pass and 180.05 must fail; this only absorbs float noise.
const EPS = 1e-9;
// A stream encoded at 128k averages a hair under it (127,959 bps). A pass means at or over the figure; within 1% under warns.
const BITRATE_NEAR = 0.01;
// 23.976, 29.97 and 59.94 fps are the 1000/1001 versions of 24, 30 and 60.
const NTSC = 0.0011;
const BITRATES = new Set(["videoBitrate", "audioBitrate"]);
const STATUS_RANK = { fail: 4, unknown: 3, warn: 2, pass: 1, info: 0 };
const AUDIO = new Set(["audioCodec", "aacProfile", "sampleRate", "channels", "audioBitrate"]);
// Box layout only exists in MP4 and MOV files; for other containers these rows are skipped.
const LAYOUT = new Set(["editList", "moovFirst"]);
const BOXED = new Set(["mp4", "mov", "3gp"]);

export const measures = {
  container: { label: "container", show: (v) => (v ? CONTAINER_NAMES[v] ?? String(v).toUpperCase() : "unknown") },
  videoCodec: { label: "video codec", show: (v) => CODEC_NAMES[v] ?? v },
  videoProfile: { label: "H.264 profile", show: (v) => v },
  duration: { label: "length", show: (v) => `${trim(v, 3)} s` },
  aspect: { label: "aspect ratio", show: (v, p) => aspectText(v, p) },
  minSide: { label: "shorter side", show: (v) => `${v} px` },
  maxSide: { label: "longer side", show: (v) => `${v} px` },
  width: { label: "width", show: (v) => `${v} px` },
  size: { label: "frame size", show: (v) => v.replace("x", " x ") },
  fps: { label: "frame rate", show: (v) => `${trim(v, 3)} fps` },
  videoBitrate: { label: "video bitrate", show: bitrateText },
  chroma: { label: "chroma", show: (v, p) => (p.video.pixFmt && v !== p.video.pixFmt ? `${v} (${p.video.pixFmt})` : v) },
  scan: { label: "scan", show: (v) => v },
  moovFirst: { label: "moov atom", show: (v) => (v ? "at the front" : "after the media") },
  editList: { label: "edit list", show: (v) => (v ? "present" : "none") },
  fileSize: { label: "file size", show: (v) => bytesText(v) },
  audioCodec: { label: "audio codec", show: (v, p) => `${CODEC_NAMES[v] ?? v}${v === "aac" && p.audio?.profile ? ` (${p.audio.profile})` : ""}` },
  aacProfile: { label: "AAC profile", show: (v) => v },
  sampleRate: { label: "sample rate", show: (v) => `${trim(v / 1000, 3)} kHz` },
  channels: { label: "channels", show: (v) => ({ 1: "1 (mono)", 2: "2 (stereo)" })[v] ?? String(v) },
  audioBitrate: { label: "audio bitrate", show: (v) => bitrateText(v) },
};

const CONTAINER_NAMES = { mp4: "MP4", mov: "MOV", webm: "WebM", mkv: "MKV", "3gp": "3GP", avi: "AVI", mpeg: "MPEG-PS", ts: "MPEG-TS", flv: "FLV" };
const CODEC_NAMES = { h264: "H.264", hevc: "H.265 (HEVC)", vp8: "VP8", vp9: "VP9", av1: "AV1", prores: "ProRes", mpeg4: "MPEG-4 Part 2", aac: "AAC", opus: "Opus", iamf: "Eclipsa Audio (IAMF)", mp3: "MP3", ac3: "AC-3", eac3: "E-AC-3", flac: "FLAC", vorbis: "Vorbis" };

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
const knownText = (s) => s && !/^(unknown|none|n\/a)$/i.test(s) ? s : null;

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

const formatNames = (format) => String(format?.format_name ?? "").split(",").filter(Boolean);
const isMatroska = (names) => names.includes("matroska") || names.includes("webm");
const IMAGE_READER = /^(image2|image2pipe|[a-z0-9]+_pipe|gif|webp|mjpeg)$/;
const countPictures = (name) => ["gif", "gif_pipe", "jpeg_pipe", "mjpeg"].includes(name);
const frameCount = (v) => num(v?.nb_frames) ?? num(v?.nb_read_packets);
const HEIF_BRANDS = new Set(["mif1", "msf1", "heif", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "avci", "avcs"]);

function containerOf(format, docType) {
  const names = formatNames(format);
  const brand = String(format.tags?.major_brand ?? "").trim().toLowerCase();
  if (names.includes("mov") || names.includes("mp4")) {
    if (brand === "avif" || brand === "avis") return "avif";
    if (HEIF_BRANDS.has(brand)) return "heif";
    if (brand.startsWith("3g")) return "3gp";
    // MP4 requires an ftyp box with a brand; a file with none, or the qt brand, is QuickTime.
    if (!brand || brand === "qt") return "mov";
    return "mp4";
  }
  // ffprobe names WebM and Matroska the same; the EBML header's DocType tells them apart, and without it the container is unknown.
  if (isMatroska(names)) return docType === "webm" ? "webm" : docType === "matroska" ? "mkv" : null;
  const map = { mpeg: "mpeg", mpegts: "ts", avi: "avi", flv: "flv", asf: "asf", ogg: "ogg" };
  return map[names[0]] ?? (names[0] || null);
}

/** Turns ffprobe's JSON (-show_format -show_streams) into the shape check() reads. extra.docType is the Matroska DocType, from readDocType(). */
export function normalize(ffprobe, extra = {}) {
  const streams = ffprobe?.streams ?? [];
  const format = ffprobe?.format ?? {};
  const container = containerOf(format, extra.docType);
  const imageContainer = ["avif", "heif", "heic"].includes(container);
  const videos = streams.filter((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  // An image sequence can have both a cover picture and a timed track.
  const v = (imageContainer && videos.find((s) => frameCount(s) > 1 || num(s.duration) > 0)) || videos[0];
  const a = streams.find((s) => s.codec_type === "audio" || s.codec_tag_string === "iamf");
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
    const scaledWidth = codedWidth === null ? null : codedWidth * sar;
    const shownW = turned ? codedHeight : scaledWidth;
    const shownH = turned ? scaledWidth : codedHeight;
    const fps = ratio(v.avg_frame_rate) ?? ratio(v.r_frame_rate);
    const bitrate = num(v.bit_rate);
    video = {
      index: num(v.index),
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
      bitrate: bitrate > 0 ? bitrate : null,
      bitrateFrom: bitrate > 0 ? "stream" : null,
      pixFmt: v.pix_fmt ?? null,
      chroma: chromaOf(v.pix_fmt),
      scan: scanOf(v.field_order),
      hdr: ["smpte2084", "arib-std-b67"].includes(v.color_transfer),
    };
  }
  let audio = null;
  if (a) {
    const elements = ffprobe.stream_groups?.filter((g) => g.type === "IAMF Audio Element");
    const inElement = elements?.some((g) => g.streams?.some((s) => a.index != null && s.index === a.index));
    const codec = inElement || a.codec_tag_string === "iamf" ? "iamf" : knownText(a.codec_name);
    audio = { codec, profile: knownText(a.profile), sampleRate: num(a.sample_rate), channels: num(a.channels), bitrate: num(a.bit_rate) };
    if (/^(pcm_|flac$)/.test(codec) && (!elements || elements.some((g) => !g.streams?.length || a.index == null))) audio.iamfUnverified = true;
  }
  const durationSeconds = num(format.duration) ?? num(v?.duration);
  const untimed = !(durationSeconds > 0 || num(v?.duration) > 0);
  const frames = frameCount(v);
  const imageReader = formatNames(format).some((name) => IMAGE_READER.test(name));
  const singlePicture = (imageReader || imageContainer) && (frames === null || frames === 1);
  const still = Boolean(v) && (singlePicture || (untimed && (v.disposition?.still_image === 1 || (v.codec_name === "mjpeg" && frames === 1))));
  return {
    file,
    sizeBytes: extra.sizeBytes ?? num(format.size),
    container,
    formatName: format.format_name ?? null,
    durationSeconds,
    still,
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

function readFully(fd, buffer, position) {
  let offset = 0;
  while (offset < buffer.length) {
    const bytes = readSync(fd, buffer, offset, buffer.length - offset, position + offset);
    if (bytes === 0) return false;
    offset += bytes;
  }
  return true;
}

/** Reads the top-level boxes of an MP4 or MOV file: is moov before mdat, and does any track carry an edit list. */
export function readLayout(file) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const head = Buffer.alloc(8);
    const order = [];
    let moov = null;
    let pos = 0;
    while (pos + 8 <= size && order.length < 10000) {
      if (!readFully(fd, head, pos)) break;
      let len = head.readUInt32BE(0);
      const type = head.toString("latin1", 4, 8);
      let hl = 8;
      if (len === 1) {
        if (pos + 16 > size || !readFully(fd, head, pos + 8)) break;
        len = Number(head.readBigUInt64BE(0));
        hl = 16;
      } else if (len === 0) len = size - pos;
      if (len < hl || pos + len > size) break;
      if (type === "moov" && moov === null && len - hl <= 512 * 1024 * 1024) {
        const payload = Buffer.alloc(len - hl);
        if (!readFully(fd, payload, pos + hl)) break;
        moov = payload;
      }
      order.push(type);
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

// An EBML variable-size integer. keep: element IDs keep their length marker bit.
function vint(buf, pos, keep) {
  const first = buf[pos];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (!(first & (0x80 >> (len - 1)))) len += 1;
  if (pos + len > buf.length) return null;
  let value = keep ? first : first & (0xff >> len);
  for (let i = 1; i < len; i += 1) value = value * 256 + buf[pos + i];
  const unknown = !keep && value === 2 ** (7 * len) - 1;
  return { value, len, unknown };
}

/** Reads the DocType from a Matroska or WebM file's EBML header: "webm", "matroska", or null when it cannot be read. */
export function readDocType(file) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(4096);
    const got = readSync(fd, buf, 0, buf.length, 0);
    const b = buf.subarray(0, got);
    const id = vint(b, 0, true);
    if (!id || id.value !== 0x1a45dfa3) return null;
    const size = vint(b, id.len, false);
    if (!size) return null;
    let pos = id.len + size.len;
    const end = size.unknown ? b.length : Math.min(b.length, pos + size.value);
    while (pos < end) {
      const eid = vint(b, pos, true);
      if (!eid) return null;
      const esz = vint(b, pos + eid.len, false);
      if (!esz || esz.unknown) return null;
      const body = pos + eid.len + esz.len;
      if (eid.value === 0x4282) return b.toString("latin1", body, Math.min(body + esz.value, b.length)).replace(/\0+$/, "") || null;
      pos = body + esz.value;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

function run(bin, args, envName, maxBuffer = 64 * 1024 * 1024) {
  const r = spawnSync(bin, args, { encoding: "utf8", maxBuffer });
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

/** The video stream's own bitrate from its packet sizes and time span, for files that do not store one. Null when it cannot be read. */
export function packetBitrate(file, index) {
  let r;
  try {
    r = run(ffprobePath(), ["-v", "error", "-select_streams", String(index), "-show_entries", "packet=pts_time,duration_time,size", "-of", "compact=p=0:nk=0", "-i", local(file)], "FFPROBE_PATH", 512 * 1024 * 1024);
  } catch (e) {
    if (e.code === "ENOTOOL") throw e;
    return null;
  }
  if (r.status !== 0) return null;
  let bytes = 0;
  let start = Infinity;
  let end = -Infinity;
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const f = {};
    for (const pair of line.split("|")) {
      const i = pair.indexOf("=");
      if (i > 0) f[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const size = num(f.size);
    if (size !== null) bytes += size;
    const pts = num(f.pts_time);
    if (pts !== null) {
      start = Math.min(start, pts);
      end = Math.max(end, pts + (num(f.duration_time) ?? 0));
    }
  }
  const span = end - start;
  return bytes > 0 && span > 0 ? Math.round((bytes * 8) / span) : null;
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
  const args = ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-i", local(file)];
  let r = run(ffprobePath(), ["-show_stream_groups", ...args], "FFPROBE_PATH");
  if (r.status !== 0 && /(?:Option not found|Unrecognized option).*show_stream_groups|show_stream_groups.*Option not found/i.test(r.stderr)) {
    r = run(ffprobePath(), args, "FFPROBE_PATH");
  }
  if (r.status !== 0) throw badInput(`ffprobe could not read ${file}: ${lastLine(r.stderr, file) || `exit ${r.status}`}`);
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    throw badInput(`ffprobe gave no readable output for ${file}`);
  }
  // GIF and raw JPEG have one packet per picture, so two packets prove a sequence.
  if (formatNames(json.format).some(countPictures)) {
    const v = json.streams?.find((s) => s.codec_type === "video");
    if (v && num(v.nb_frames) === null) {
      const count = run(ffprobePath(), ["-v", "error", "-read_intervals", "%+#2", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", "-i", local(file)], "FFPROBE_PATH");
      if (count.status !== 0 || !(num(count.stdout.trim()) > 0)) throw badInput(`ffprobe could not count pictures in ${file}`);
      v.nb_read_packets = count.stdout.trim();
    }
  }
  const docType = isMatroska(formatNames(json.format)) ? readDocType(file) : undefined;
  const base = normalize(json, { file, sizeBytes: stat.size, docType });
  if (!base.video) throw badInput(`no video stream in ${file}`);
  if (base.still) throw badInput(`${file} is a still image, not a video`);
  if (base.video.bitrateFrom !== "stream" && base.video.index !== null) {
    const exact = packetBitrate(file, base.video.index);
    if (exact !== null) base.video = { ...base.video, bitrate: exact, bitrateFrom: "packets" };
  }
  const layout = BOXED.has(base.container) ? readLayout(file) : {};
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
    case "videoProfile": return v.codec === "h264" ? v.profile : undefined;
    case "duration": return p.durationSeconds;
    case "aspect": return v.aspect;
    case "minSide": return v.width && v.height ? Math.min(v.width, v.height) : null;
    case "maxSide": return v.width && v.height ? Math.max(v.width, v.height) : null;
    case "width": return v.codedWidth;
    case "size": return v.width && v.height ? `${v.width}x${v.height}` : null;
    case "fps": return v.fps;
    case "videoBitrate": return v.bitrateFrom === "file" ? null : v.bitrate;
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

const same = (a, b, tolerance) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= tolerance : a === b);

// A pass means at or over the figure; within 1% under is "near".
function atLeast(value, floor) {
  if (value >= floor) return true;
  return value >= floor * (1 - BITRATE_NEAR) ? "near" : false;
}
const nearNote = (floor) => `within 1% under ${bitrateText(floor)}; an encoder set to ${bitrateText(floor)} often averages a little under, and the page gives no tolerance`;

function tableTest(t, value, p) {
  const side = Math.min(p.video.width, p.video.height);
  const fps = p.video.fps;
  if (!(p.video.width > 0 && p.video.height > 0)) return { within: null, note: "no published row: the frame size could not be read" };
  const set = p.video.hdr ? t.hdr : t.sdr;
  const row = set.rows.find((r) => r.side === side);
  const col = fps === null ? -1 : t.columns.findIndex((c) => c.fps.some((f) => Math.abs(fps - f) <= f * NTSC));
  if (!row || col === -1) {
    const at = fps === null ? "an unread frame rate" : `${trim(fps, 3)} fps`;
    return { within: null, note: `no published row for a ${side} px shorter side at ${at}` };
  }
  const low = row.mbps[col];
  const high = row.maxMbps?.[col];
  const rates = t.columns[col].fps.join(", ").replace(/, (\d+)$/, " or $1");
  return {
    within: low !== null && value >= low * 1e6 && (high === undefined || value <= high * 1e6),
    note: `recommended for ${p.video.hdr ? "HDR " : ""}${row.type} at ${rates} fps: ${row.text[col]}`,
    quote: `${set.title} | ${row.type} | ${t.columns[col].text} | ${row.text[col]}`,
  };
}

// "near" gives a warning, "unknown" is unverified and null means no figure applies.
function test(rule, value, p) {
  if (rule.table) return tableTest(rule.table, value, p);
  if (rule.byChannels) {
    const want = rule.byChannels[String(p.audio?.channels)];
    if (!want) return { within: null, note: "no recommendation for this channel count" };
    const w = atLeast(value, want);
    return { within: w, note: `recommended for this channel count: ${bitrateText(want)}${w === "near" ? `; ${nearNote(want)}` : ""}` };
  }
  if (rule.unit) {
    const pow = { kB: 1, MB: 2, GB: 3 }[rule.unit];
    const under = (limit) => (rule.below ? value < limit : value <= limit);
    const decimal = rule.max * 1000 ** pow;
    if (under(decimal)) return { within: true };
    if (under(rule.max * 1024 ** pow)) return { within: rule.below ? "unknown" : "near", note: `between ${rule.max} ${rule.unit} counted in 1000s and in 1024s. The page does not say which` };
    return { within: false };
  }
  let ok = true;
  if (rule.oneOf) {
    ok = rule.oneOf.includes(value);
    const profiles = rule.profiles && Object.hasOwn(rule.profiles, value) ? rule.profiles[value] : null;
    if (profiles && !p.audio?.profile) return { within: "unknown", note: "AAC profile unverified" };
    if (profiles) ok = profiles.includes(p.audio.profile);
    if (!ok && rule.oneOf.includes("iamf") && p.audio?.iamfUnverified) return { within: "unknown", note: "Eclipsa Audio format unverified" };
  }
  const tolerance = rule.measure === "aspect" ? Number.EPSILON * value : EPS;
  if (Object.hasOwn(rule, "equals")) ok = ok && same(value, rule.equals, tolerance);
  if (typeof rule.max === "number") ok = ok && value <= rule.max + tolerance;
  if (typeof rule.min === "number") {
    if (BITRATES.has(rule.measure)) {
      const w = atLeast(value, rule.min);
      if (w === "near" && ok) return { within: "near", note: nearNote(rule.min) };
      ok = ok && w === true;
    } else ok = ok && value >= rule.min - tolerance;
  }
  return { within: ok };
}

function makeRow(rule, fields) {
  return {
    id: rule.id,
    check: measures[rule.measure].label,
    measure: rule.measure,
    rule: rule.text,
    kind: rule.kind,
    route: rule.route,
    quote: rule.quote,
    ...fields,
  };
}

function evaluate(rule, value, p, otherRoute, source, route) {
  const kind = rule.kind;
  const t = test(rule, value, p);
  const strict = kind === "limit" && !otherRoute;
  let status;
  if (kind === "recommended" || kind === "listed") status = "info";
  else if (t.within === true) status = "pass";
  else if (t.within === "unknown") status = strict ? "unknown" : "info";
  else if (t.within === "near") status = "warn";
  else status = strict ? "fail" : "warn";
  const notes = [];
  if (t.note) notes.push(t.note);
  if (kind === "recommended" && t.within === false) notes.push("differs from this recommendation");
  // A recommendation's own note shows only when the file differs from it, or no figure applies.
  if (rule.note && status !== "pass" && !(kind === "recommended" && t.within === true)) notes.push(rule.note);
  if (otherRoute && status === "warn" && kind === "limit" && t.within === false) notes.push(`a publishing API limit; none is published for ${route} uploads, so this warns`);
  return makeRow(rule, { status, value, shown: measures[rule.measure].show(value, p), otherRoute, note: notes.join("; ") || null, quote: t.quote ?? rule.quote, source });
}

/** Parses a platform list ("tiktok,youtube-shorts", an array, or "all" on its own). Throws RangeError on an unknown id. */
export function parsePlatforms(input) {
  if (input === undefined || input === null) return [...platformIds];
  const list = (Array.isArray(input) ? input : String(input).split(",")).map((s) => String(s).trim()).filter(Boolean);
  if (list.length === 0) throw new RangeError(`no platform given. Use one or more of: ${platformIds.join(", ")}`);
  if (list.includes("all")) {
    if (list.length > 1) throw new RangeError(`"all" stands alone; give it, or a list of platforms: ${platformIds.join(", ")}`);
    return [...platformIds];
  }
  for (const id of list) {
    if (!platformIds.includes(id)) throw new RangeError(`unknown platform "${id}". Use one or more of: ${platformIds.join(", ")}`);
  }
  return [...new Set(list)];
}

function routeOf(opts) {
  const route = opts.route ?? (opts.api ? "api" : "app");
  if (!routeIds.includes(route)) throw new RangeError(`unknown route "${route}". Use one of: ${routeIds.join(", ")}`);
  if (opts.api && route !== "api") throw new RangeError(`api: true and route "${route}" disagree`);
  return route;
}

function optionsOf(opts) {
  const tiktokEndpoint = opts.tiktokEndpoint ?? "upload";
  if (!tiktokEndpoints.includes(tiktokEndpoint)) throw new RangeError(`unknown TikTok endpoint "${tiktokEndpoint}". Use upload or direct`);
  const t = opts.tiktokMaxSeconds;
  if (t === undefined || t === null) return { tiktokEndpoint };
  const n = typeof t === "string" && t.trim() !== "" ? Number(t) : t;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) throw new RangeError(`tiktokMaxSeconds must be a number of seconds over 0, got ${t}`);
  return { tiktokEndpoint, tiktokMaxSeconds: n };
}

/** Checks a probe result against each platform's published figures. Pure: no files, no ffprobe. */
export function check(p, opts = {}) {
  if (!p || !p.video) throw new RangeError("check needs a probe result with a video stream");
  if (p.still) throw new RangeError("check needs a video, not a still image");
  const route = routeOf(opts);
  const options = optionsOf(opts);
  const ids = parsePlatforms(opts.platforms);
  const counts = { fail: 0, unknown: 0, warn: 0, pass: 0, info: 0 };
  const platforms = ids.map((id) => {
    const spec = uploadSpecs.platforms.find((x) => x.id === id);
    const own = (r) => r.route === route || r.route === "any" || (route === "web" && spec.webUsesApp === true && r.route === "app");
    // App and web checks fall back to the API's figure where their own route has none; an API check has no fallback.
    const fallback = (r) => route !== "api" && r.route === "api";
    const active = spec.rules.filter((r) => !r.endpoint || r.endpoint === options.tiktokEndpoint);
    const covered = new Set(active.filter(own).map((r) => r.measure));
    const rows = [];
    for (const base of active) {
      const otherRoute = !own(base);
      if (otherRoute && (!fallback(base) || covered.has(base.measure))) continue;
      if (AUDIO.has(base.measure) && !p.audio) continue;
      const value = valueOf(p, base.measure);
      if (value === undefined && !base.unrestricted) continue;
      if (value === null && LAYOUT.has(base.measure) && !BOXED.has(p.container)) continue;
      const source = uploadSpecs.sources[base.source];
      if (base.unrestricted && value == null) {
        rows.push(makeRow(base, { status: "pass", value: null, shown: "not needed", otherRoute, note: null, source }));
        continue;
      }
      let rule = base;
      if (base.option) {
        const given = options[base.option];
        if (given === undefined) {
          rows.push(makeRow(base, { status: "unknown", value, shown: value === null ? "not read" : measures[base.measure].show(value, p), rule: `${base.text} (unknown)`, otherRoute, note: base.note ?? null, source }));
          continue;
        }
        rule = { ...base, kind: "limit", max: given, text: `at most ${trim(given, 3)} s for this account`, note: "Direct Post: the account's max_video_post_duration_sec, as given" };
      }
      if (value === null) {
        const strict = rule.kind === "limit" && !otherRoute;
        const note = rule.profiles ? "audio format unverified" : "could not read this from the file";
        rows.push(makeRow(rule, { status: strict ? "unknown" : "info", value: null, shown: "not read", otherRoute, note, source }));
        continue;
      }
      rows.push(evaluate(rule, value, p, otherRoute, source, route));
    }
    if (!p.audio) rows.push({ id: "audio", check: "audio", measure: "audio", status: "info", value: null, shown: "none", rule: "no audio figure applies", kind: "listed", route: "any", otherRoute: false, note: "the file has no audio stream; none of these pages requires one", quote: null, source: null });
    for (const r of rows) counts[r.status] += 1;
    const worst = rows.reduce((w, r) => (STATUS_RANK[r.status] > STATUS_RANK[w] ? r.status : w), "info");
    const status = worst === "info" ? "pass" : worst === "unknown" ? "incomplete" : worst;
    return { id, name: spec.name, status, note: spec.note, rows };
  });
  return { file: p.file ?? null, route, ok: counts.fail === 0 && counts.unknown === 0, complete: counts.unknown === 0, counts, platforms };
}
