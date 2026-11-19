import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { uploadSpecs, lengthLimits, platformIds, normalize, check, parsePlatforms, probe, measures } from "./index.mjs";

let count = 0;
function t(name, fn) {
  try {
    fn();
    count += 1;
  } catch (e) {
    process.stderr.write(`not ok: ${name}\n`);
    throw e;
  }
}

// A minimal ffprobe JSON, so the checks run without ffprobe.
function ff(o = {}) {
  const video = {
    codec_type: "video",
    codec_name: o.codec ?? "h264",
    profile: "High",
    width: o.width ?? 1080,
    height: o.height ?? 1920,
    sample_aspect_ratio: o.sar ?? "1:1",
    avg_frame_rate: o.fps ?? "30/1",
    r_frame_rate: o.rfps ?? o.fps ?? "30/1",
    pix_fmt: o.pix ?? "yuv420p",
    field_order: o.field ?? "progressive",
    bit_rate: o.vbr ?? "8000000",
    color_transfer: o.transfer,
  };
  if (o.rotation !== undefined) video.side_data_list = [{ side_data_type: "Display Matrix", rotation: o.rotation }];
  if (o.rotateTag !== undefined) video.tags = { rotate: o.rotateTag };
  const audio = o.audio === null ? null : { codec_type: "audio", codec_name: "aac", profile: "LC", sample_rate: "48000", channels: 2, bit_rate: "128000", ...(o.audio ?? {}) };
  return {
    streams: audio ? [video, audio] : [video],
    format: { format_name: o.format ?? "mov,mp4,m4a,3gp,3g2,mj2", duration: String(o.duration ?? 30), size: String(o.size ?? 10e6), tags: { major_brand: o.brand ?? "isom" } },
  };
}
const P = (o = {}, extra = {}) => normalize(ff(o), { file: o.file ?? "clip.mp4", sizeBytes: o.size ?? 10e6, moovFirst: true, editList: false, ...extra });
const run = (p, opts) => check(p, opts);
const row = (r, platform, id) => r.platforms.find((x) => x.id === platform).rows.find((x) => x.id === id);
const st = (p, platform, id, opts = {}) => row(run(p, opts), platform, id)?.status;
const API = { api: true };

// Data: every figure names a dated first-party source and quotes it.
t("sources are dated https pages", () => {
  for (const [key, s] of Object.entries(uploadSpecs.sources)) {
    assert.ok(s.publisher && s.title, key);
    assert.ok(s.url.startsWith("https://"), key);
    assert.match(s.checked, /^\d{4}-\d{2}-\d{2}$/, key);
  }
});
t("every rule is complete", () => {
  for (const p of uploadSpecs.platforms) {
    const ids = new Set();
    for (const r of p.rules) {
      assert.ok(!ids.has(r.id), `${p.id} ${r.id} is not unique`);
      ids.add(r.id);
      assert.ok(Object.hasOwn(uploadSpecs.sources, r.source), `${p.id} ${r.id} source`);
      assert.ok(Object.hasOwn(measures, r.measure), `${p.id} ${r.id} measure`);
      assert.ok(Object.hasOwn(uploadSpecs.kinds, r.kind), `${p.id} ${r.id} kind`);
      assert.ok(Object.hasOwn(uploadSpecs.routes, r.route), `${p.id} ${r.id} route`);
      assert.ok(typeof r.text === "string" && r.text.length > 0, `${p.id} ${r.id} text`);
      assert.ok(typeof r.quote === "string" && r.quote.length > 0, `${p.id} ${r.id} quote`);
    }
  }
  for (const n of uploadSpecs.notChecked) {
    assert.ok(platformIds.includes(n.platform));
    if (n.source) assert.ok(Object.hasOwn(uploadSpecs.sources, n.source));
  }
});
t("no en or em dashes in the data", () => {
  for (const f of ["upload-specs", "length-limits"]) assert.doesNotMatch(readFileSync(new URL(`./data/${f}.json`, import.meta.url), "utf8"), /[\u2013\u2014]/);
});
t("durations agree with length-limits.json", () => {
  const len = Object.fromEntries(lengthLimits.platforms.map((p) => [p.id, p]));
  const rule = (pid, id) => uploadSpecs.platforms.find((p) => p.id === pid).rules.find((r) => r.id === id);
  assert.equal(rule("youtube-shorts", "length").max, len["youtube-shorts"].maxSeconds);
  assert.equal(rule("instagram-reels", "length-app").max, len["instagram-reels"].maxSeconds);
  assert.equal(rule("instagram-reels", "length").min, len["instagram-reels"].apiMinSeconds);
  assert.equal(rule("instagram-reels", "length").max, len["instagram-reels"].apiMaxSeconds);
  assert.equal(rule("facebook-reels", "length").min, len["facebook-reels"].apiMinSeconds);
  assert.equal(rule("facebook-reels", "length").max, len["facebook-reels"].apiMaxSeconds);
  assert.equal(len["facebook-reels"].maxSeconds, null);
  assert.equal(rule("facebook-reels", "length-app").max, undefined);
  assert.equal(len.tiktok.maxSeconds, null);
  assert.ok(!uploadSpecs.platforms.find((p) => p.id === "tiktok").rules.some((r) => r.route === "app"));
});

// A clean 9:16 file passes everything, on both routes.
t("a clean vertical file has no fail or warn", () => {
  for (const opts of [{}, API]) {
    const r = run(P(), opts);
    assert.equal(r.ok, true);
    assert.equal(r.counts.fail, 0);
    assert.equal(r.counts.warn, 0);
  }
});

t("YouTube Shorts length: 180.0 s passes, 180.05 s fails", () => {
  assert.equal(st(P({ duration: 180.0 }), "youtube-shorts", "length"), "pass");
  assert.equal(st(P({ duration: 180.05 }), "youtube-shorts", "length"), "fail");
  assert.equal(st(P({ duration: 180.05 }), "youtube-shorts", "length", API), "fail");
  assert.equal(run(P({ duration: 180.05 }), { platforms: "youtube-shorts" }).ok, false);
});

t("TikTok API length: 3 min for all, up to 10 for some", () => {
  assert.equal(st(P({ duration: 180 }), "tiktok", "length-all-accounts", API), "pass");
  assert.equal(st(P({ duration: 180.5 }), "tiktok", "length-all-accounts", API), "warn");
  assert.equal(st(P({ duration: 600 }), "tiktok", "length", API), "pass");
  assert.equal(st(P({ duration: 600.01 }), "tiktok", "length", API), "fail");
  const app = row(run(P({ duration: 601 })), "tiktok", "length");
  assert.equal(app.status, "warn");
  assert.equal(app.otherRoute, true);
  assert.equal(app.route, "api");
});

t("Instagram length: 20 min in the app, 3 s to 15 min through the API", () => {
  assert.equal(st(P({ duration: 1200 }), "instagram-reels", "length-app"), "pass");
  assert.equal(st(P({ duration: 1200.05 }), "instagram-reels", "length-app"), "fail");
  assert.equal(row(run(P({ duration: 2 })), "instagram-reels", "length"), undefined, "the app route has its own length figure");
  assert.equal(st(P({ duration: 2 }), "instagram-reels", "length-app"), "pass");
  assert.equal(st(P({ duration: 2.99 }), "instagram-reels", "length", API), "fail");
  assert.equal(st(P({ duration: 3 }), "instagram-reels", "length", API), "pass");
  assert.equal(st(P({ duration: 900 }), "instagram-reels", "length", API), "pass");
  assert.equal(st(P({ duration: 900.01 }), "instagram-reels", "length", API), "fail");
  assert.equal(row(run(P({ duration: 30 }), API), "instagram-reels", "length-app"), undefined);
});

t("Facebook length: no app limit, 3 to 90 s through the API", () => {
  assert.equal(st(P({ duration: 3600 }), "facebook-reels", "length-app"), "pass");
  assert.equal(st(P({ duration: 90 }), "facebook-reels", "length", API), "pass");
  assert.equal(st(P({ duration: 90.5 }), "facebook-reels", "length", API), "fail");
});

t("shape: 1080x1920, 1080x1350, 1080x1080, 1081x1080, 1920x1080", () => {
  assert.equal(st(P({ width: 1080, height: 1920 }), "youtube-shorts", "shape"), "pass");
  assert.equal(st(P({ width: 1080, height: 1350 }), "youtube-shorts", "shape"), "pass");
  assert.equal(st(P({ width: 1080, height: 1080 }), "youtube-shorts", "shape"), "pass");
  assert.equal(st(P({ width: 1081, height: 1080 }), "youtube-shorts", "shape"), "fail");
  assert.equal(st(P({ width: 1920, height: 1080 }), "youtube-shorts", "shape"), "fail");
  assert.equal(st(P({ width: 1080, height: 1920 }), "facebook-reels", "aspect-9x16", API), "pass");
  assert.equal(st(P({ width: 1080, height: 1350 }), "facebook-reels", "aspect-9x16", API), "warn");
  assert.equal(st(P({ width: 1080, height: 1350 }), "facebook-reels", "aspect-range", API), "pass");
  assert.equal(st(P({ width: 1920, height: 1080 }), "facebook-reels", "aspect-range", API), "pass", "16:9 is the edge");
  assert.equal(st(P({ width: 2000, height: 1000 }), "facebook-reels", "aspect-range", API), "fail");
  assert.equal(st(P({ width: 1080, height: 1921 }), "facebook-reels", "aspect-range", API), "fail", "taller than 9:16");
  assert.equal(st(P({ width: 1080, height: 1350 }), "instagram-reels", "aspect-9x16", API), "info");
  assert.equal(st(P({ width: 1080, height: 1350 }), "instagram-reels", "aspect-range", API), "pass");
});

t("rotation and sample aspect ratio give the shown shape", () => {
  const turned = P({ width: 1920, height: 1080, rotation: -90 });
  assert.equal(turned.video.width, 1080);
  assert.equal(turned.video.height, 1920);
  assert.equal(turned.video.aspect, 0.5625);
  assert.equal(st(turned, "youtube-shorts", "shape"), "pass");
  assert.equal(P({ width: 1920, height: 1080, rotateTag: "90" }).video.height, 1920);
  assert.equal(P({ width: 1920, height: 1080, rotation: 180 }).video.width, 1920);
  const anamorphic = P({ width: 1440, height: 1080, sar: "4:3" });
  assert.equal(anamorphic.video.displayWidth, 1920);
  assert.equal(anamorphic.video.width, 1440, "pixel checks use stored pixels");
  assert.equal(st(anamorphic, "youtube-shorts", "shape"), "fail");
  assert.equal(P({ sar: "0:1" }).video.sar, 1);
});

t("missing audio: no audio rows, one info row, no fail", () => {
  const r = run(P({ audio: null }), API);
  for (const pl of r.platforms) {
    assert.ok(!pl.rows.some((x) => ["audioCodec", "sampleRate", "channels", "audioBitrate", "aacProfile"].includes(x.measure)), pl.id);
    assert.equal(pl.rows.filter((x) => x.id === "audio").length, 1);
    assert.equal(pl.rows.find((x) => x.id === "audio").status, "info");
  }
  assert.equal(r.counts.fail, 0);
});

t("unknown video codec", () => {
  const prores = P({ codec: "prores", pix: "yuv422p10le" });
  assert.equal(st(prores, "tiktok", "video-codec", API), "fail");
  assert.equal(st(prores, "tiktok", "video-codec"), "warn", "app route: the API figure only warns");
  assert.equal(st(prores, "instagram-reels", "video-codec", API), "fail");
  assert.equal(st(prores, "facebook-reels", "video-codec", API), "warn");
  assert.equal(st(prores, "youtube-shorts", "video-codec"), "info");
  assert.equal(row(run(prores, API), "tiktok", "video-codec").shown, "ProRes");
  assert.equal(row(run(P({ codec: "cinepak" }), API), "tiktok", "video-codec").shown, "cinepak");
});

t("frame rate edges", () => {
  const ntsc = P({ fps: "24000/1001" });
  assert.equal(st(ntsc, "facebook-reels", "frame-rate", API), "fail", "23.976 is under Facebook's 24");
  assert.equal(st(ntsc, "instagram-reels", "frame-rate", API), "pass");
  assert.equal(st(ntsc, "tiktok", "frame-rate", API), "pass");
  assert.equal(st(P({ fps: "45/2" }), "tiktok", "frame-rate", API), "fail");
  for (const pid of ["tiktok", "instagram-reels", "facebook-reels"]) {
    assert.equal(st(P({ fps: "60/1" }), pid, "frame-rate", API), "pass", pid);
    assert.equal(st(P({ fps: "121/2" }), pid, "frame-rate", API), "fail", pid);
  }
  assert.equal(P({ fps: "0/0", rfps: "30/1" }).video.fps, 30, "falls back to r_frame_rate");
  const unread = row(run(normalize({ streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920 }], format: { format_name: "mov,mp4", duration: "5" } }), API), "tiktok", "frame-rate");
  assert.equal(unread.status, "info");
  assert.equal(unread.shown, "not read");
});

t("picture size edges", () => {
  assert.equal(st(P({ width: 360, height: 640 }), "tiktok", "min-side", API), "pass");
  assert.equal(st(P({ width: 359, height: 640 }), "tiktok", "min-side", API), "fail");
  assert.equal(st(P({ width: 2304, height: 4096 }), "tiktok", "max-side", API), "pass");
  assert.equal(st(P({ width: 2304, height: 4097 }), "tiktok", "max-side", API), "fail");
  assert.equal(st(P({ width: 540, height: 960 }), "facebook-reels", "min-side", API), "pass");
  assert.equal(st(P({ width: 539, height: 958 }), "facebook-reels", "min-side", API), "fail");
  assert.equal(st(P({ width: 539, height: 958 }), "facebook-reels", "max-side", API), "fail");
  assert.equal(st(P({ width: 1920, height: 3413 }), "instagram-reels", "width", API), "pass");
  assert.equal(st(P({ width: 2160, height: 3840 }), "instagram-reels", "width", API), "fail");
  assert.equal(st(P({ width: 720, height: 1280 }), "facebook-reels", "size", API), "info");
});

t("file size: decimal and binary readings of GB and MB", () => {
  assert.equal(st(P({ size: 4e9 }), "tiktok", "file-size", API), "pass");
  const near = row(run(P({ size: 4.1e9 }), API), "tiktok", "file-size");
  assert.equal(near.status, "warn");
  assert.match(near.note, /1000s and in 1024s/);
  assert.equal(st(P({ size: 4.3e9 }), "tiktok", "file-size", API), "fail");
  assert.equal(st(P({ size: 300e6 }), "instagram-reels", "file-size", API), "pass");
  assert.equal(st(P({ size: 310e6 }), "instagram-reels", "file-size", API), "warn");
  assert.equal(st(P({ size: 315e6 }), "instagram-reels", "file-size", API), "fail");
});

t("bitrates", () => {
  assert.equal(st(P({ vbr: "25000000" }), "instagram-reels", "video-bitrate", API), "pass");
  assert.equal(st(P({ vbr: "26000000" }), "instagram-reels", "video-bitrate", API), "fail");
  assert.equal(st(P({ audio: { bit_rate: "127959" } }), "facebook-reels", "audio-bitrate", API), "pass", "a 128k encode averages a hair under");
  assert.equal(st(P({ audio: { bit_rate: "96000" } }), "facebook-reels", "audio-bitrate", API), "warn");
  assert.equal(st(P({ audio: { bit_rate: "320000" } }), "instagram-reels", "audio-bitrate", API), "info");
  const webm = normalize({ streams: [{ codec_type: "video", codec_name: "vp9", width: 1080, height: 1920, avg_frame_rate: "30/1" }, { codec_type: "audio", codec_name: "opus", bit_rate: "96000" }], format: { format_name: "matroska,webm", bit_rate: "5096000", duration: "10" } }, { file: "a.webm" });
  assert.equal(webm.video.bitrate, 5000000);
  assert.equal(webm.video.bitrateFrom, "file");
});

t("YouTube bitrate table picks the row by the shorter side and the frame rate", () => {
  assert.match(row(run(P()), "youtube-shorts", "video-bitrate").note, /1080p at 24, 25 or 30 fps: 8 Mbps/);
  assert.match(row(run(P({ fps: "60/1" })), "youtube-shorts", "video-bitrate").note, /1080p at 48, 50 or 60 fps: 12 Mbps/);
  assert.match(row(run(P({ width: 2160, height: 3840, fps: "60/1", transfer: "smpte2084" })), "youtube-shorts", "video-bitrate").note, /HDR 2160p \(4K\) at 48, 50 or 60 fps: 66 to 85 Mbps/);
  assert.match(row(run(P({ width: 200, height: 356 })), "youtube-shorts", "video-bitrate").note, /360p/);
});

t("audio settings", () => {
  assert.equal(st(P({ audio: { sample_rate: "96000" } }), "instagram-reels", "sample-rate", API), "fail");
  assert.equal(st(P({ audio: { sample_rate: "96000" } }), "facebook-reels", "sample-rate", API), "warn");
  assert.equal(st(P({ audio: { sample_rate: "44100" } }), "instagram-reels", "sample-rate", API), "pass");
  assert.equal(st(P({ audio: { sample_rate: "44100" } }), "facebook-reels", "sample-rate", API), "warn");
  assert.equal(st(P({ audio: { channels: 6 } }), "instagram-reels", "channels", API), "fail");
  assert.equal(st(P({ audio: { channels: 1 } }), "instagram-reels", "channels", API), "pass");
  assert.equal(st(P({ audio: { channels: 1 } }), "facebook-reels", "channels", API), "warn");
  assert.equal(st(P({ audio: { codec_name: "mp3", profile: undefined } }), "instagram-reels", "audio-codec", API), "fail");
  assert.equal(st(P({ audio: { codec_name: "mp3", profile: undefined } }), "facebook-reels", "audio-codec", API), "warn");
  assert.equal(row(run(P({ audio: { codec_name: "mp3" } }), API), "facebook-reels", "aac-profile"), undefined);
  assert.equal(st(P({ audio: { profile: "HE-AAC" } }), "facebook-reels", "aac-profile", API), "warn");
});

t("chroma, scan and box layout", () => {
  const chroma = (pix) => P({ pix }).video.chroma;
  assert.equal(chroma("yuv420p"), "4:2:0");
  assert.equal(chroma("yuvj420p"), "4:2:0");
  assert.equal(chroma("yuv420p10le"), "4:2:0");
  assert.equal(chroma("nv12"), "4:2:0");
  assert.equal(chroma("yuv422p10le"), "4:2:2");
  assert.equal(chroma("yuv444p"), "4:4:4");
  assert.equal(chroma("rgb24"), "4:4:4");
  assert.equal(chroma("gray"), "4:0:0");
  assert.equal(st(P({ pix: "yuv422p" }), "instagram-reels", "chroma", API), "warn");
  assert.equal(st(P({ pix: "yuv422p" }), "facebook-reels", "chroma", API), "warn");
  assert.equal(st(P({ pix: "yuv422p" }), "youtube-shorts", "chroma", API), "info");
  assert.equal(st(P({ field: "tt" }), "instagram-reels", "scan", API), "warn");
  assert.equal(P({ field: "unknown" }).video.scan, null);
  assert.equal(st(P({}, { editList: true }), "instagram-reels", "edit-list", API), "warn");
  assert.equal(st(P({}, { moovFirst: false }), "instagram-reels", "moov-first", API), "warn");
  assert.equal(st(P({}, { moovFirst: false }), "youtube-shorts", "moov-first", API), "info");
  const webm = P({ format: "matroska,webm", file: "a.webm", codec: "vp9" }, { moovFirst: null, editList: null });
  assert.equal(webm.container, "webm");
  assert.equal(row(run(webm, API), "instagram-reels", "edit-list"), undefined, "layout rows only for MP4 and MOV");
  assert.equal(st(webm, "instagram-reels", "container", API), "fail");
  assert.equal(st(webm, "tiktok", "container", API), "pass");
});

t("container names", () => {
  assert.equal(P({ brand: "qt  " }).container, "mov");
  assert.equal(P({ brand: "isom" }).container, "mp4");
  assert.equal(P({ brand: "mp42" }).container, "mp4");
  assert.equal(P({ brand: "3gp4" }).container, "3gp");
  assert.equal(P({ format: "matroska,webm", file: "a.mkv" }).container, "mkv");
  assert.equal(P({ format: "avi", file: "a.avi" }).container, "avi");
  assert.equal(st(P({ brand: "qt  " }), "instagram-reels", "container", API), "pass");
  assert.equal(st(P({ format: "avi", file: "a.avi" }), "tiktok", "container", API), "fail");
});

t("recommendations never fail or warn; API figures never fail the app route", () => {
  const bad = P({ codec: "prores", pix: "yuv422p10le", fps: "120/1", width: 4320, height: 7680, field: "tt", audio: { codec_name: "pcm_s24le", sample_rate: "96000", channels: 8 }, size: 9e9, vbr: "900000000" }, { editList: true, moovFirst: false });
  for (const opts of [{}, API]) {
    const yt = run(bad, opts).platforms.find((p) => p.id === "youtube-shorts");
    for (const x of yt.rows) if (!["shape", "length"].includes(x.id)) assert.equal(x.status, "info", x.id);
  }
  const app = run(bad);
  for (const pl of app.platforms) {
    for (const x of pl.rows) if (x.otherRoute) assert.notEqual(x.status, "fail", `${pl.id} ${x.id}`);
  }
  assert.equal(app.ok, true, "nothing the app publishes is broken");
  assert.equal(run(bad, API).ok, false);
});

t("platform lists", () => {
  assert.deepEqual(parsePlatforms(), platformIds);
  assert.deepEqual(parsePlatforms("all"), platformIds);
  assert.deepEqual(parsePlatforms(" tiktok , youtube-shorts "), ["tiktok", "youtube-shorts"]);
  assert.deepEqual(parsePlatforms(["facebook-reels", "facebook-reels"]), ["facebook-reels"]);
  assert.throws(() => parsePlatforms("snapchat"), RangeError);
  assert.throws(() => parsePlatforms(""), RangeError);
  assert.throws(() => parsePlatforms("toString"), RangeError);
  assert.throws(() => check({ video: null }), RangeError);
  assert.deepEqual(run(P(), { platforms: "tiktok" }).platforms.map((p) => p.id), ["tiktok"]);
});

// The CLI, without ffmpeg.
const CLI = fileURLToPath(new URL("./bin/shortform-preflight.mjs", import.meta.url));
const cli = (args, env = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const SELF = fileURLToPath(import.meta.url);

t("CLI input errors exit 2 with one line on stderr", () => {
  assert.equal(cli(["--help"]).code, 0);
  for (const args of [[], ["--bogus", SELF], ["missing-file.mp4"], [SELF, "--platform", "snapchat"], [SELF, "--platform"], [SELF, "--json", "--markdown"]]) {
    const r = cli(args);
    assert.equal(r.code, 2, args.join(" "));
    assert.equal(r.err.trim().split("\n").length, 1, args.join(" "));
    assert.match(r.err, /^shortform-preflight: /);
  }
  const noProbe = cli([SELF], { FFPROBE_PATH: "/nonexistent/ffprobe" });
  assert.equal(noProbe.code, 2);
  assert.match(noProbe.err, /not found: install FFmpeg/);
  const hint = cli(["--safe-zones"]);
  assert.equal(hint.code, 0);
  assert.equal(hint.out.trim().split("\n").length, 1);
  assert.match(hint.out, /https:\/\/github\.com\/viewgum\/short-form-video-specs$/m);
});

// End to end: two tiny clips made with ffmpeg lavfi.
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const hasFfmpeg = !spawnSync(ffmpeg, ["-version"]).error && !spawnSync(process.env.FFPROBE_PATH || "ffprobe", ["-version"]).error;
let e2e = "skipped: ffmpeg and ffprobe not found";
if (hasFfmpeg) {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-"));
  try {
    const make = (name, size, extra = []) => {
      const out = join(dir, name);
      const r = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=2`, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-shortest", ...extra, out], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return out;
    };
    const remux = (from, name, flags) => {
      const out = join(dir, name);
      const r = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", from, "-c", "copy", ...flags, out], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return out;
    };
    const v = make("vertical 1080x1920.mp4", "1080x1920");
    const h = make("horizontal-1920x1080.mp4", "1920x1080");
    const json = (args) => {
      const r = cli([...args, "--json"]);
      return { ...r, data: r.out ? JSON.parse(r.out) : null };
    };

    t("e2e: vertical clip passes app rules", () => {
      const r = json([v]);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.data.ok, true);
      assert.equal(r.data.probe.video.width, 1080);
      assert.equal(r.data.probe.video.height, 1920);
      assert.equal(r.data.probe.container, "mp4");
      assert.ok(Math.abs(r.data.probe.durationSeconds - 2) < 0.1);
      assert.equal(row(r.data, "youtube-shorts", "shape").status, "pass");
    });
    t("e2e: horizontal clip fails YouTube Shorts", () => {
      const r = json([h]);
      assert.equal(r.code, 1);
      assert.equal(row(r.data, "youtube-shorts", "shape").status, "fail");
      const md = cli([h, "--markdown"]);
      assert.equal(md.code, 1);
      assert.match(md.out, /\| YouTube Shorts \| aspect ratio \| \*\*fail\*\* \| 16:9 \|/);
    });
    t("e2e: --api fails the 2 s clip on Instagram and Facebook, not TikTok", () => {
      const r = json([v, "--api"]);
      assert.equal(r.code, 1);
      assert.equal(row(r.data, "instagram-reels", "length").status, "fail");
      assert.equal(row(r.data, "facebook-reels", "length").status, "fail");
      assert.equal(json([v, "--api", "--platform", "tiktok"]).code, 0);
    });
    t("e2e: several files give an array and the worst exit code", () => {
      const r = json([v, h, "--platform", "youtube-shorts"]);
      assert.equal(r.code, 1);
      assert.equal(r.data.length, 2);
      assert.deepEqual(r.data.map((x) => x.ok), [true, false]);
    });
    t("e2e: --loudness reports a measurement and no status", () => {
      const r = json([v, "--loudness", "--platform", "tiktok"]);
      assert.equal(r.code, 0, r.err);
      assert.ok(Number.isFinite(r.data.loudness.integratedLufs));
      assert.ok(Number.isFinite(r.data.loudness.truePeakDbtp));
      assert.equal(r.data.counts.fail, 0);
    });
    t("e2e: moov position and edit lists are read from the file", () => {
      const tail = remux(v, "tail.mp4", ["-use_editlist", "1"]);
      const fast = remux(v, "fast.mp4", ["-movflags", "+faststart", "-use_editlist", "0"]);
      assert.equal(probe(tail).moovFirst, false);
      assert.equal(probe(tail).editList, true);
      assert.equal(probe(fast).moovFirst, true);
      assert.equal(probe(fast).editList, false);
      const r = json([fast, "--api", "--platform", "instagram-reels"]);
      assert.equal(row(r.data, "instagram-reels", "moov-first").status, "pass");
      assert.equal(row(r.data, "instagram-reels", "edit-list").status, "pass");
    });
    t("e2e: a file that is not a video exits 2", () => {
      const txt = join(dir, "notes.txt");
      writeFileSync(txt, "not a video\n");
      const r = cli([txt]);
      assert.equal(r.code, 2);
      assert.match(r.err, /could not read/);
    });
    const version = spawnSync(ffmpeg, ["-version"], { encoding: "utf8" }).stdout.split("\n")[0].split(" ").slice(0, 3).join(" ");
    e2e = `end to end with ${version}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

process.stdout.write(`ok: ${count} tests passed (${e2e})\n`);
