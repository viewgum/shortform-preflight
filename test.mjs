import assert from "node:assert/strict";
import fs, { readFileSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { uploadSpecs, lengthLimits, platformIds, routeIds, normalize, check, parsePlatforms, probe, readDocType, readLayout, measures } from "./index.mjs";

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
    index: 0,
    codec_type: "video",
    codec_name: o.codec ?? "h264",
    profile: o.profile ?? "High",
    width: o.width ?? 1080,
    height: o.height ?? 1920,
    sample_aspect_ratio: o.sar ?? "1:1",
    avg_frame_rate: o.fps ?? "30/1",
    r_frame_rate: o.rfps ?? o.fps ?? "30/1",
    pix_fmt: o.pix ?? "yuv420p",
    field_order: o.field ?? "progressive",
    bit_rate: o.vbr === null ? undefined : o.vbr ?? "8000000",
    color_transfer: o.transfer,
  };
  if (o.rotation !== undefined) video.side_data_list = [{ side_data_type: "Display Matrix", rotation: o.rotation }];
  if (o.rotateTag !== undefined) video.tags = { rotate: o.rotateTag };
  const audio = o.audio === null ? null : { index: 1, codec_type: "audio", codec_name: "aac", profile: "LC", sample_rate: "48000", channels: 2, bit_rate: "128000", ...(o.audio ?? {}) };
  return {
    streams: [video, ...(audio ? [audio] : []), ...(o.more ?? [])],
    format: {
      format_name: o.format ?? "mov,mp4,m4a,3gp,3g2,mj2",
      duration: o.duration === null ? undefined : String(o.duration ?? 30),
      size: String(o.size ?? 10e6),
      bit_rate: o.fileRate,
      tags: { major_brand: o.brand ?? "isom" },
    },
  };
}
const P = (o = {}, extra = {}) => normalize(ff(o), { file: o.file ?? "clip.mp4", sizeBytes: o.size ?? 10e6, moovFirst: true, editList: false, ...extra });
const run = (p, opts) => check(p, opts);
const row = (r, platform, id) => r.platforms.find((x) => x.id === platform).rows.find((x) => x.id === id);
const rowsOf = (r, platform) => r.platforms.find((x) => x.id === platform).rows;
const st = (p, platform, id, opts = {}) => row(run(p, opts), platform, id)?.status;
const API = { route: "api" };
const WEB = { route: "web" };
const DATA = ["upload-specs", "length-limits"].map((f) => readFileSync(new URL(`./data/${f}.json`, import.meta.url), "utf8"));

// Data: every figure names a dated first-party source and quotes it.
t("sources are dated https pages", () => {
  for (const [key, s] of Object.entries(uploadSpecs.sources)) {
    assert.ok(s.publisher && s.title, key);
    assert.ok(s.url.startsWith("https://"), key);
    assert.match(s.checked, /^\d{4}-\d{2}-\d{2}$/, key);
  }
});
t("source links use the pages' current paths (Meta /documentation/, TikTok /docs/en/)", () => {
  for (const text of DATA) {
    assert.doesNotMatch(text, /developers\.facebook\.com\/docs\//);
    assert.doesNotMatch(text, /developers\.tiktok\.com\/doc\//);
  }
});
t("every rule is complete", () => {
  for (const p of uploadSpecs.platforms) {
    assert.equal(typeof p.webUsesApp, "boolean", `${p.id} webUsesApp`);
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
      if (r.option) assert.equal(r.option, "tiktokMaxSeconds");
      if (r.endpoint) assert.ok(["upload", "direct"].includes(r.endpoint));
    }
  }
  for (const n of uploadSpecs.notChecked) {
    assert.ok(platformIds.includes(n.platform));
    if (n.source) assert.ok(Object.hasOwn(uploadSpecs.sources, n.source));
  }
  assert.deepEqual(routeIds, ["app", "web", "api"]);
});
t("no en or em dashes in the data", () => {
  for (const text of DATA) assert.doesNotMatch(text, /[\u2013\u2014]/);
});
t("durations agree with length-limits.json", () => {
  const len = Object.fromEntries(lengthLimits.platforms.map((p) => [p.id, p]));
  const rule = (pid, id) => uploadSpecs.platforms.find((p) => p.id === pid).rules.find((r) => r.id === id);
  assert.equal(rule("youtube-shorts", "length").max, len["youtube-shorts"].maxSeconds);
  assert.equal(rule("tiktok", "length-app").max, len.tiktok.maxSeconds);
  assert.equal(rule("tiktok", "length-app").route, "app");
  assert.equal(rule("tiktok", "length-web").max, len.tiktok.webMaxSeconds);
  assert.equal(rule("tiktok", "length-web").route, "web");
  assert.equal(rule("tiktok", "length-upload").max, len.tiktok.apiMaxSeconds);
  assert.equal(len.tiktok.maxSeconds, 3600);
  assert.equal(len.tiktok.webMaxSeconds, 1800);
  assert.equal(len.tiktok.recordMaxSeconds, 600);
  assert.equal(len["instagram-reels"].maxSeconds, null, "Instagram Help gives no upload length");
  assert.equal(rule("instagram-reels", "length-app").max, len["instagram-reels"].recordMaxSeconds);
  assert.equal(rule("instagram-reels", "length-app").kind, "indirect");
  assert.equal(rule("instagram-reels", "length").min, len["instagram-reels"].apiMinSeconds);
  assert.equal(rule("instagram-reels", "length").max, len["instagram-reels"].apiMaxSeconds);
  assert.equal(rule("facebook-reels", "length").min, len["facebook-reels"].apiMinSeconds);
  assert.equal(rule("facebook-reels", "length").max, len["facebook-reels"].apiMaxSeconds);
  assert.equal(len["facebook-reels"].maxSeconds, null);
  assert.equal(rule("facebook-reels", "length-app").max, undefined);
});

// A clean 9:16 file passes everything, on every route.
t("a clean vertical file has no fail, unknown or warn", () => {
  for (const opts of [{}, WEB, API]) {
    const r = run(P(), opts);
    assert.equal(r.ok, true, opts.route);
    assert.equal(r.complete, true, opts.route);
    assert.deepEqual([r.counts.fail, r.counts.unknown, r.counts.warn], [0, 0, 0], opts.route);
  }
  assert.equal(run(P(), { api: true }).route, "api", "api: true is route api");
});

t("YouTube Shorts length: 180.0 s passes, 180.05 s fails", () => {
  assert.equal(st(P({ duration: 180.0 }), "youtube-shorts", "length"), "pass");
  assert.equal(st(P({ duration: 180.05 }), "youtube-shorts", "length"), "fail");
  assert.equal(st(P({ duration: 180.05 }), "youtube-shorts", "length", API), "fail");
  assert.equal(run(P({ duration: 180.05 }), { platforms: "youtube-shorts" }).ok, false);
});

t("TikTok app uploads: 60 minutes, and no API length rows", () => {
  assert.equal(st(P({ duration: 3600 }), "tiktok", "length-app"), "pass");
  assert.equal(st(P({ duration: 3600.05 }), "tiktok", "length-app"), "fail");
  assert.equal(st(P({ duration: 3660 }), "tiktok", "length-app"), "fail", "61 minutes");
  const eleven = run(P({ duration: 660 }));
  assert.equal(row(eleven, "tiktok", "length-app").status, "pass", "11 minutes fits the app");
  assert.deepEqual(rowsOf(eleven, "tiktok").filter((x) => x.measure === "duration").map((x) => x.id), ["length-app"]);
  assert.equal(eleven.counts.warn, 0);
  assert.ok(!rowsOf(run(P()), "tiktok").some((x) => x.route === "web"), "web figures never apply to app uploads");
});

t("TikTok web uploads: MP4 or WebM, 720 px, 30 minutes, under 10 GB", () => {
  assert.equal(st(P({ duration: 1800 }), "tiktok", "length-web", WEB), "pass");
  assert.equal(st(P({ duration: 1800.05 }), "tiktok", "length-web", WEB), "fail");
  assert.equal(row(run(P({ duration: 1800 }), WEB), "tiktok", "length-app"), undefined);
  assert.equal(st(P({ brand: "qt  " }), "tiktok", "container-web", WEB), "fail", "MOV is not listed for web uploads");
  assert.equal(st(P({ brand: "qt  " }), "tiktok", "container", API), "pass");
  const webm = P({ format: "matroska,webm", codec: "vp9" }, { docType: "webm", moovFirst: null, editList: null });
  assert.equal(st(webm, "tiktok", "container-web", WEB), "pass");
  assert.equal(st(P({ width: 720, height: 1280 }), "tiktok", "min-side-web", WEB), "pass");
  assert.equal(st(P({ width: 719, height: 1280 }), "tiktok", "min-side-web", WEB), "fail");
  assert.equal(st(P({ size: 9.99e9 }), "tiktok", "file-size-web", WEB), "pass");
  for (const [width, height, status] of [[720, 800, "fail"], [720, 1279, "fail"], [720, 1280, "pass"], [1280, 720, "pass"]]) {
    assert.equal(st(P({ width, height }), "tiktok", "max-side-web", WEB), status);
  }
  const binary = 10 * 1024 ** 3;
  for (const [size, status] of [[10e9 - 1, "pass"], [10e9, "unknown"], [10e9 + 1, "unknown"], [binary - 1, "unknown"], [binary, "fail"], [binary + 1, "fail"]]) {
    const r = run(P({ size }), { ...WEB, platforms: "tiktok" });
    assert.equal(row(r, "tiktok", "file-size-web").status, status);
    assert.equal(r.complete, status !== "unknown");
    assert.equal(r.ok, status === "pass");
  }
  assert.equal(row(run(P(), WEB), "tiktok", "frame-rate").otherRoute, true, "no web frame rate: the API figure warns");
});

t("TikTok API checks only the selected endpoint's duration", () => {
  const upload = { ...API, platforms: "tiktok" };
  const direct = { ...upload, tiktokEndpoint: "direct" };
  const durations = (r) => r.platforms[0].rows.filter((x) => x.measure === "duration").map((x) => x.id);
  for (const opts of [upload, { ...upload, tiktokEndpoint: "upload", tiktokMaxSeconds: 900 }]) {
    assert.deepEqual(durations(run(P(), opts)), ["length-upload"]);
    assert.equal(run(P({ duration: 600 }), opts).ok, true);
    assert.equal(run(P({ duration: 650 }), opts).ok, false);
  }
  const unknown = run(P(), direct);
  assert.deepEqual(durations(unknown), ["length-account"]);
  assert.equal(row(unknown, "tiktok", "length-account").status, "unknown");
  assert.match(row(unknown, "tiktok", "length-account").note, /max_video_post_duration_sec/);
  assert.equal(unknown.platforms[0].status, "incomplete");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.complete, false);
  const given = { ...direct, tiktokMaxSeconds: "900" };
  assert.equal(run(P({ duration: 650 }), given).ok, true);
  assert.equal(run(P({ duration: 900 }), given).ok, true);
  assert.equal(run(P({ duration: 900.01 }), given).ok, false);
  assert.equal(run(P({ duration: null }), given).complete, false);
  assert.throws(() => run(P(), { ...API, tiktokEndpoint: "both" }), RangeError);
  for (const bad of [0, -1, "x", Number.NaN]) assert.throws(() => run(P(), { ...direct, tiktokMaxSeconds: bad }), RangeError);
});

t("Instagram app: aspect 9:16 to 1.91:1 fails, 30 fps and 720 px warn", () => {
  const wide = P({ width: 1500, height: 500, fps: "24/1" });
  const r = run(wide);
  assert.equal(row(r, "instagram-reels", "aspect-app").status, "fail");
  assert.equal(row(r, "instagram-reels", "frame-rate-app").status, "warn");
  assert.equal(row(r, "instagram-reels", "min-side-app").status, "warn");
  assert.equal(r.ok, false);
  assert.equal(st(P({ width: 1080, height: 566 }), "instagram-reels", "aspect-app"), "pass", "1.908:1");
  assert.equal(st(P({ width: 1920, height: 1004 }), "instagram-reels", "aspect-app"), "fail", "1.912:1");
  assert.equal(st(P({ width: 1080, height: 1921 }), "instagram-reels", "aspect-app"), "fail", "taller than 9:16");
  assert.equal(st(P({ fps: "30000/1001" }), "instagram-reels", "frame-rate-app"), "warn", "29.97 is under 30");
  assert.equal(st(P({ width: 720, height: 1280 }), "instagram-reels", "min-side-app"), "pass");
  assert.equal(row(run(P()), "instagram-reels", "aspect-range"), undefined, "the app has its own aspect figure");
  assert.equal(st(wide, "instagram-reels", "aspect-app", WEB), "fail", "Instagram's help does not split app and web");
  assert.equal(row(run(wide, API), "instagram-reels", "aspect-app"), undefined, "app figures stay off API checks");
});

t("Instagram app: technical details warn, and the 20 minute recording figure only warns", () => {
  assert.equal(st(P({ audio: { sample_rate: "44100" } }), "instagram-reels", "sample-rate-app"), "warn");
  assert.equal(st(P({ audio: { sample_rate: "96000" } }), "instagram-reels", "sample-rate-app"), "pass");
  assert.equal(st(P({ profile: "Main" }), "instagram-reels", "video-profile-app"), "warn");
  assert.equal(row(run(P({ codec: "hevc", profile: "Main" })), "instagram-reels", "video-profile-app"), undefined, "the profile figure is for H.264");
  assert.equal(st(P({ field: "tt" }), "instagram-reels", "scan-app"), "warn");
  const long = run(P({ duration: 1200.05 }), { platforms: "instagram-reels" });
  assert.equal(row(long, "instagram-reels", "length-app").status, "warn");
  assert.match(row(long, "instagram-reels", "length-app").note, /recording and editing/);
  assert.equal(long.ok, true);
  assert.equal(st(P({ duration: 1200 }), "instagram-reels", "length-app"), "pass");
  assert.equal(st(P({ duration: 2.99 }), "instagram-reels", "length", API), "fail");
  assert.equal(st(P({ duration: 3 }), "instagram-reels", "length", API), "pass");
  assert.equal(st(P({ duration: 900 }), "instagram-reels", "length", API), "pass");
  assert.equal(st(P({ duration: 900.01 }), "instagram-reels", "length", API), "fail");
  assert.equal(row(run(P({ duration: 30 }), API), "instagram-reels", "length-app"), undefined);
});

t("Instagram API: no edit lists, moov first, progressive and 4:2:0 are requirements", () => {
  assert.equal(st(P({}, { editList: true }), "instagram-reels", "edit-list", API), "fail");
  assert.equal(st(P({}, { moovFirst: false }), "instagram-reels", "moov-first", API), "fail");
  assert.equal(st(P({ field: "tt" }), "instagram-reels", "scan", API), "fail");
  assert.equal(st(P({ pix: "yuv422p" }), "instagram-reels", "chroma", API), "fail");
  assert.equal(st(P({}, { editList: true }), "instagram-reels", "edit-list"), "warn", "an API figure on an app check warns");
  const unread = row(run(P({ field: "unknown" }), API), "instagram-reels", "scan");
  assert.equal(unread.status, "unknown");
});

t("Facebook: no app length or format limit, 3 to 90 s and 9:16 to 16:9 through the API", () => {
  assert.equal(st(P({ duration: 3600 }), "facebook-reels", "length-app"), "pass");
  assert.equal(st(P({ duration: 90 }), "facebook-reels", "length", API), "pass");
  assert.equal(st(P({ duration: 90.5 }), "facebook-reels", "length", API), "fail");
  const wide = run(P({ width: 2000, height: 1000 }));
  assert.equal(row(wide, "facebook-reels", "format-app").status, "pass");
  assert.equal(row(wide, "facebook-reels", "aspect-range"), undefined);
  assert.equal(row(wide, "facebook-reels", "aspect-9x16"), undefined);
  assert.equal(rowsOf(wide, "facebook-reels").filter((x) => x.status !== "pass" && x.status !== "info").length, 0);
});

t("Facebook app and web need no measurement for an unrestricted row", () => {
  const p = P({ duration: null });
  p.video.aspect = null;
  for (const route of ["app", "web"]) {
    const result = run(p, { route, platforms: "facebook-reels" });
    assert.equal(result.complete, true);
    assert.equal(result.ok, true);
    for (const id of ["length-app", "format-app"]) {
      const x = row(result, "facebook-reels", id);
      assert.equal(x.status, "pass");
      assert.equal(x.shown, "not needed");
    }
  }
  assert.equal(st(p, "facebook-reels", "length", API), "unknown");
  assert.equal(st(p, "facebook-reels", "aspect-range", API), "unknown");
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

t("Shorts compares the display aspect before rounding", () => {
  const square = { width: 720, height: 720, sar: "2001:2000" };
  const shape = row(run(P(square)), "youtube-shorts", "shape");
  assert.equal(shape.status, "fail");
  assert.equal(shape.shown, "1.0005");
  assert.equal(st(P({ ...square, sar: "2000000001:2000000000" }), "youtube-shorts", "shape"), "fail");
  assert.equal(st(P({ ...square, rotation: 90 }), "youtube-shorts", "shape"), "pass");
});

t("Instagram counts encoded columns before rotation", () => {
  const rotated = P({ width: 2560, height: 1440, rotation: 90 });
  const result = run(rotated, API);
  const width = row(result, "instagram-reels", "width");
  assert.equal(width.status, "fail");
  assert.equal(width.shown, "2560 px");
  assert.equal(row(result, "instagram-reels", "aspect-9x16").shown, "9:16");
  assert.equal(st(P({ width: 1440, height: 2560, rotation: 90 }), "instagram-reels", "width", API), "pass");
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

t("still images are not videos", () => {
  const png = normalize({ streams: [{ index: 0, codec_type: "video", codec_name: "png", width: 448, height: 448, avg_frame_rate: "0/0", r_frame_rate: "25/1" }], format: { format_name: "png_pipe" } });
  assert.equal(png.still, true);
  assert.throws(() => check(png, { platforms: "youtube-shorts" }), RangeError);
  const jpeg = normalize({ streams: [{ index: 0, codec_type: "video", codec_name: "mjpeg", width: 448, height: 448 }], format: { format_name: "image2", duration: "0.04" } });
  assert.equal(jpeg.still, true);
  const timed = ff({ duration: 5 });
  timed.streams[0].nb_frames = "1";
  assert.equal(normalize(timed).still, false);
  timed.streams[0].disposition = { still_image: 1 };
  assert.equal(normalize(timed).still, false);
  delete timed.format.duration;
  assert.equal(normalize(timed).still, true);
  delete timed.streams[0].disposition;
  assert.equal(normalize(timed).still, false);
  assert.equal(P().still, false);
});

t("a limit that cannot be read is unknown, and the result is incomplete, never a pass", () => {
  const noLength = P({ duration: null });
  assert.equal(noLength.durationSeconds, null);
  const r = run(noLength, { platforms: "youtube-shorts" });
  assert.equal(row(r, "youtube-shorts", "length").status, "unknown");
  assert.equal(r.platforms[0].status, "incomplete");
  assert.equal(r.ok, false);
  assert.equal(r.complete, false);
  assert.equal(r.counts.unknown, 1);
  const unread = run(normalize({ streams: [{ codec_type: "video", codec_name: "h264", width: 1080, height: 1920 }], format: { format_name: "mov,mp4", duration: "5" } }), API);
  assert.equal(row(unread, "tiktok", "frame-rate").status, "unknown");
  assert.equal(row(unread, "tiktok", "frame-rate").shown, "not read");
  assert.equal(row(run(P({ fps: "0/0", rfps: "0/0" })), "tiktok", "frame-rate").status, "info", "an API figure on an app check is info when unread");
  assert.equal(P({ fps: "0/0", rfps: "30/1" }).video.fps, 30, "falls back to r_frame_rate");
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

t("YouTube file size: 256 GB on uploads and through the Data API", () => {
  for (const [opts, id] of [[{}, "file-size"], [WEB, "file-size"]]) {
    assert.equal(st(P({ size: 256e9 }), "youtube-shorts", id, opts), "pass", id);
    assert.equal(st(P({ size: 256e9 + 1 }), "youtube-shorts", id, opts), "warn", id);
    assert.equal(st(P({ size: 275e9 }), "youtube-shorts", id, opts), "fail", id);
  }
  for (const [size, status] of [[256e9 + 1, "pass"], [274877906944, "pass"], [274877906945, "fail"]]) {
    const x = row(run(P({ size }), API), "youtube-shorts", "file-size-api");
    assert.equal(x.status, status);
    assert.equal(x.source.url, "https://www.googleapis.com/discovery/v1/apis/youtube/v3/rest");
  }
  assert.equal(row(run(P(), API), "youtube-shorts", "file-size"), undefined);
  assert.equal(row(run(P()), "youtube-shorts", "file-size-api"), undefined);
});

t("bitrates: a pass means at or over the figure", () => {
  assert.equal(st(P({ vbr: "25000000" }), "instagram-reels", "video-bitrate", API), "pass");
  assert.equal(st(P({ vbr: "26000000" }), "instagram-reels", "video-bitrate", API), "fail");
  assert.equal(st(P({ audio: { bit_rate: "128000" } }), "facebook-reels", "audio-bitrate", API), "pass");
  for (const near of ["127999", "126720"]) {
    const x = row(run(P({ audio: { bit_rate: near } }), API), "facebook-reels", "audio-bitrate");
    assert.equal(x.status, "warn", near);
    assert.match(x.note, /within 1% under 128 kbps/, near);
  }
  const low = row(run(P({ audio: { bit_rate: "96000" } }), API), "facebook-reels", "audio-bitrate");
  assert.equal(low.status, "fail");
  assert.equal(st(P({ audio: { bit_rate: "126719" } }), "facebook-reels", "audio-bitrate", API), "fail");
  assert.equal(st(P({ audio: { bit_rate: "96000" } }), "facebook-reels", "audio-bitrate"), "warn");
  assert.equal(low.note, null, "a plain miss, not the 1% note");
  assert.equal(st(P({ audio: { bit_rate: "320000" } }), "instagram-reels", "audio-bitrate", API), "info");
});

t("a longer audio track cannot lower the measured video bitrate", () => {
  const raw = ff({ duration: 100, vbr: null, fileRate: "3138000", audio: { duration: "100" } });
  raw.streams[0].duration = "10";
  const p = normalize(raw);
  assert.equal(p.video.bitrate, null);
  assert.equal(p.video.bitrateFrom, null);
  assert.equal(st(p, "instagram-reels", "video-bitrate", API), "unknown");
  p.video.bitrate = 3010000;
  p.video.bitrateFrom = "file";
  assert.equal(st(p, "instagram-reels", "video-bitrate", API), "unknown");
  raw.streams[0].bit_rate = "30000000";
  assert.equal(st(normalize(raw), "instagram-reels", "video-bitrate", API), "fail");
  raw.streams[0].bit_rate = "0";
  assert.equal(st(normalize(raw), "instagram-reels", "video-bitrate", API), "unknown");
});

t("YouTube bitrate table: a published row and column, or none", () => {
  const x = row(run(P()), "youtube-shorts", "video-bitrate");
  assert.match(x.note, /1080p at 24, 25 or 30 fps: 8 Mbps/);
  assert.equal(x.quote, "Recommended video bitrates for SDR uploads | 1080p | Video Bitrate, Standard Frame Rate (24, 25, 30) | 8 Mbps");
  assert.match(row(run(P({ fps: "60/1" })), "youtube-shorts", "video-bitrate").note, /1080p at 48, 50 or 60 fps: 12 Mbps/);
  assert.match(row(run(P({ fps: "30000/1001" })), "youtube-shorts", "video-bitrate").note, /1080p at 24, 25 or 30 fps/);
  const hdr = row(run(P({ width: 2160, height: 3840, fps: "60/1", transfer: "smpte2084" })), "youtube-shorts", "video-bitrate");
  assert.match(hdr.note, /HDR 2160p \(4K\) at 48, 50 or 60 fps: 66 to 85 Mbps/);
  assert.match(hdr.quote, /^Recommended video bitrates for HDR uploads \| 2160p \(4K\) \| Video Bitrate, High Frame Rate \(48, 50, 60\) \| 66 to 85 Mbps$/);
  for (const o of [{ width: 200, height: 356, fps: "40/1" }, { width: 200, height: 356 }, { fps: "40/1" }, { width: 1200, height: 2000 }]) {
    const none = row(run(P(o)), "youtube-shorts", "video-bitrate");
    assert.match(none.note, /^no published row for a \d+ px shorter side at [\d.]+ fps/, JSON.stringify(o));
    assert.equal(none.quote, "The bitrates below are recommendations for uploads.");
    assert.equal(none.status, "info");
  }
  const sizeless = normalize({ streams: [{ codec_type: "video", codec_name: "h264", avg_frame_rate: "30/1", bit_rate: "8000000" }], format: { format_name: "mov,mp4", duration: "5", tags: { major_brand: "isom" } } });
  assert.match(row(run(sizeless), "youtube-shorts", "video-bitrate").note, /frame size could not be read/);
});

t("YouTube bitrate recommendations include both ends of each published range", () => {
  for (const [side, fps, transfer, low, high] of [
    [2160, 30, "bt709", 35, 45], [2160, 60, "bt709", 53, 68], [4320, 30, "bt709", 80, 160], [4320, 60, "bt709", 120, 240],
    [2160, 30, "smpte2084", 44, 56], [2160, 60, "smpte2084", 66, 85], [4320, 30, "smpte2084", 100, 200], [4320, 60, "smpte2084", 150, 300],
  ]) {
    for (const rate of [low - 1, low, high, high + 1, 100]) {
      const p = P({ width: side, height: side, fps: `${fps}/1`, transfer, vbr: rate * 1e6 });
      const x = row(run(p), "youtube-shorts", "video-bitrate");
      assert.equal(x.status, "info");
      assert.equal(x.note.includes("differs"), rate < low || rate > high);
    }
  }
});

t("YouTube distinguishes recognized audio, unread metadata and known mismatches", () => {
  const audioRow = (p) => row(run(p), "youtube-shorts", "audio-codec");
  for (const profile of [undefined, "unknown", "N/A"]) {
    const x = audioRow(P({ audio: { profile } }));
    assert.equal(x.status, "info");
    assert.match(x.note, /profile unverified/);
    assert.doesNotMatch(x.note, /differs/);
  }
  for (const codec_name of [undefined, "unknown", "none"]) {
    const x = audioRow(P({ audio: { codec_name } }));
    assert.equal(x.shown, "not read");
    assert.match(x.note, /format unverified/);
    assert.doesNotMatch(x.note, /differs/);
  }
  for (const audio of [{}, { codec_name: "opus" }, { codec_name: "iamf" }, { codec_name: "pcm_s16le", codec_tag_string: "iamf" }]) {
    assert.equal(audioRow(P({ audio })).note, null);
  }
  const raw = ff({ audio: { codec_name: "pcm_s16le" } });
  assert.match(audioRow(normalize(raw)).note, /format unverified/);
  raw.stream_groups = [{ type: "IAMF Audio Element", streams: [{ index: 1 }] }];
  assert.equal(audioRow(normalize(raw)).shown, "Eclipsa Audio (IAMF)");
  assert.equal(audioRow(normalize(raw)).note, null);
  raw.stream_groups[0].streams[0].index = 2;
  assert.match(audioRow(normalize(raw)).note, /differs/);
  for (const audio of [{ profile: "HE-AAC" }, { codec_name: "mp3" }]) assert.match(audioRow(P({ audio })).note, /differs/);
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
  assert.equal(st(P({ pix: "yuv422p" }), "facebook-reels", "chroma", API), "warn");
  assert.equal(st(P({ pix: "yuv422p" }), "youtube-shorts", "chroma", API), "info");
  assert.equal(P({ field: "unknown" }).video.scan, null);
  assert.equal(st(P({}, { moovFirst: false }), "youtube-shorts", "moov-first", API), "info");
  const webm = P({ format: "matroska,webm", file: "a.webm", codec: "vp9" }, { docType: "webm", moovFirst: null, editList: null });
  assert.equal(webm.container, "webm");
  assert.equal(row(run(webm, API), "instagram-reels", "edit-list"), undefined, "layout rows only for MP4 and MOV");
  assert.equal(st(webm, "instagram-reels", "container", API), "fail");
  assert.equal(st(webm, "tiktok", "container", API), "pass");
});

t("container names come from the file, never its name", () => {
  assert.equal(P({ brand: "qt  " }).container, "mov");
  assert.equal(P({ brand: "isom" }).container, "mp4");
  assert.equal(P({ brand: "mp42" }).container, "mp4");
  assert.equal(P({ brand: "3gp4" }).container, "3gp");
  assert.equal(P({ brand: "", file: "a.mp4" }).container, "mov", "no ftyp brand is QuickTime");
  assert.equal(P({ format: "matroska,webm", file: "a.webm" }, { docType: "matroska" }).container, "mkv", "a Matroska file named .webm");
  assert.equal(P({ format: "matroska,webm", file: "a.mkv" }, { docType: "webm" }).container, "webm", "a WebM file named .mkv");
  const blind = P({ format: "matroska,webm", file: "a.webm" });
  assert.equal(blind.container, null, "no DocType, no guess from the name");
  assert.equal(st(blind, "tiktok", "container", API), "unknown");
  assert.equal(P({ format: "avi", file: "a.avi" }).container, "avi");
  assert.equal(st(P({ brand: "qt  " }), "instagram-reels", "container", API), "pass");
  assert.equal(st(P({ format: "avi", file: "a.avi" }), "tiktok", "container", API), "fail");
});

t("readLayout handles short reads and truncated boxes", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-layout-"));
  const file = join(dir, "layout.mp4");
  const read = fs.readSync;
  try {
    const box = (type, payload) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(8 + payload.length);
      header.write(type, 4);
      return Buffer.concat([header, payload]);
    };
    const entry = Buffer.alloc(8);
    entry.writeUInt32BE(1, 4);
    const track = box("trak", box("edts", box("elst", entry)));
    const extended = Buffer.alloc(16);
    extended.writeUInt32BE(1);
    extended.write("moov", 4);
    extended.writeBigUInt64BE(BigInt(16 + track.length), 8);
    const complete = Buffer.concat([extended, track]);
    for (const truncated of [extended.subarray(0, 12), complete.subarray(0, -1), box("moov", track).subarray(0, -1)]) {
      writeFileSync(file, truncated);
      assert.deepEqual(readLayout(file), { moovFirst: null, editList: null });
    }
    writeFileSync(file, complete);
    let available = complete.length;
    fs.readSync = (fd, buf, offset, length, pos) => read(fd, buf, offset, Math.min(3, length, available - pos), pos);
    syncBuiltinESMExports();
    assert.deepEqual(readLayout(file), { moovFirst: true, editList: true });
    available -= 1;
    assert.deepEqual(readLayout(file), { moovFirst: null, editList: null });
  } finally {
    fs.readSync = read;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

t("readDocType reads the EBML header", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-ebml-"));
  try {
    const header = (doc) => {
      const d = Buffer.from(doc, "latin1");
      const body = Buffer.concat([Buffer.from([0x42, 0x86, 0x81, 0x01]), Buffer.from([0x42, 0x82, 0x80 | d.length]), d]);
      return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | body.length]), body, Buffer.alloc(64)]);
    };
    const write = (name, buf) => {
      const f = join(dir, name);
      writeFileSync(f, buf);
      return f;
    };
    assert.equal(readDocType(write("a.webm", header("matroska"))), "matroska");
    assert.equal(readDocType(write("b.mkv", header("webm"))), "webm");
    assert.equal(readDocType(write("c.webm", Buffer.from("not ebml at all"))), null);
    assert.equal(readDocType(write("d.webm", Buffer.alloc(0))), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

t("recommendations never fail or warn; API figures never fail the app route", () => {
  const bad = P({ codec: "prores", pix: "yuv422p10le", fps: "120/1", width: 4320, height: 7680, field: "tt", audio: { codec_name: "pcm_s24le", sample_rate: "96000", channels: 8 }, size: 9e9, vbr: "900000000" }, { editList: true, moovFirst: false });
  for (const opts of [{}, API]) {
    for (const pl of run(bad, opts).platforms) {
      for (const x of pl.rows) if (["recommended", "listed"].includes(x.kind)) assert.equal(x.status, "info", `${pl.id} ${x.id}`);
    }
  }
  const app = run(bad);
  for (const pl of app.platforms) {
    for (const x of pl.rows) if (x.otherRoute) assert.notEqual(x.status, "fail", `${pl.id} ${x.id}`);
  }
  assert.equal(app.ok, true, "nothing the app publishes is broken");
  assert.equal(run(bad, API).ok, false);
});

t("platform lists and routes", () => {
  assert.deepEqual(parsePlatforms(), platformIds);
  assert.deepEqual(parsePlatforms("all"), platformIds);
  assert.deepEqual(parsePlatforms(["all"]), platformIds);
  assert.deepEqual(parsePlatforms(" tiktok , youtube-shorts "), ["tiktok", "youtube-shorts"]);
  assert.deepEqual(parsePlatforms(["facebook-reels", "facebook-reels"]), ["facebook-reels"]);
  for (const bad of ["snapchat", "", "toString", "all,typo", "all,tiktok", "tiktok,all"]) assert.throws(() => parsePlatforms(bad), RangeError, bad);
  assert.throws(() => check({ video: null }), RangeError);
  assert.deepEqual(run(P(), { platforms: "tiktok" }).platforms.map((p) => p.id), ["tiktok"]);
  assert.throws(() => run(P(), { route: "mobile" }), RangeError);
  assert.throws(() => run(P(), { route: "web", api: true }), RangeError);
});

t("the Action never pipes into head under pipefail", () => {
  for (const f of ["action.yml", "action/run.sh"]) assert.doesNotMatch(readFileSync(new URL(`./${f}`, import.meta.url), "utf8"), /\|\s*head\b/, f);
});

// The CLI, without ffmpeg.
const CLI = fileURLToPath(new URL("./bin/shortform-preflight.mjs", import.meta.url));
const cli = (args, env = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const SELF = fileURLToPath(import.meta.url);

t("the Action checks the Node major version before processing files", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-node-"));
  try {
    const script = fileURLToPath(new URL("./action/run.sh", import.meta.url));
    writeFileSync(join(dir, "node"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "$TEST_NODE_VERSION"; else exec "$TEST_NODE" "$@"; fi\n', { mode: 0o755 });
    for (const version of ["v17.9.1", "v18.0.0"]) {
      const result = spawnSync("bash", [script], { encoding: "utf8", env: { ...process.env, PATH: dir + ":" + process.env.PATH, TEST_NODE: process.execPath, TEST_NODE_VERSION: version, PREFLIGHT_FILES: "", PREFLIGHT_FAIL_ON: "fail" } });
      assert.equal(result.status, 2);
      assert.match(result.stdout, version === "v17.9.1" ? /::error::Node.js 18 or newer/ : /::error::No file matches any line/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

t("the Action checks files at zero, one and several folder levels", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-globs-"));
  try {
    fs.mkdirSync(join(dir, "videos", "one", "two"), { recursive: true });
    for (const file of ["top.mp4", "one/middle.mp4", "one/two/deep clip.mp4", "one/two/skip.mov"]) {
      writeFileSync(join(dir, "videos", file), "");
    }
    const stub = join(dir, "ffprobe");
    writeFileSync(stub, '#!/bin/sh\nprintf "%s" "$TEST_PROBE_JSON"\n', { mode: 0o755 });
    const script = fileURLToPath(new URL("./action/run.sh", import.meta.url));
    const action = (patterns) => spawnSync("bash", [script], { cwd: dir, encoding: "utf8", env: {
      ...process.env, FFPROBE_PATH: stub, TEST_PROBE_JSON: JSON.stringify(ff()), PREFLIGHT_FILES: patterns,
      PREFLIGHT_PLATFORMS: "youtube-shorts", GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "", RUNNER_TEMP: dir,
    } });
    const result = action("missing/**/*.mp4\nvideos/**/*.mp4");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /::notice::No file matches missing/);
    assert.deepEqual(result.stdout.match(/^### .+$/gm).sort(), ["### deep clip.mp4", "### middle.mp4", "### top.mp4"]);
    const none = action("videos/*/*.mov");
    assert.equal(none.status, 2);
    assert.match(none.stdout, /::error::No file matches any line/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

t("the CLI rejects still pictures even when ffprobe reports a duration", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-pictures-"));
  try {
    const stub = join(dir, "ffprobe");
    writeFileSync(stub, '#!/bin/sh\nprintf "%s" "$TEST_PROBE_JSON"\n', { mode: 0o755 });
    for (const [format, brand, codec] of [["gif", "", "gif"], ["mov,mp4", "avif", "av1"], ["mov,mp4", "heic", "hevc"],
      ["mov,mp4", "mif1", "hevc"], ["webp_pipe", "", "webp"], ["png_pipe", "", "png"], ["jpeg_pipe", "", "mjpeg"]]) {
      const data = ff({ format, brand, codec, duration: 0.1, audio: null });
      data.streams[0].nb_frames = "1";
      assert.notEqual(normalize(data).container, "mp4", brand);
      const result = cli([SELF, "--platform", "youtube-shorts"], { FFPROBE_PATH: stub, TEST_PROBE_JSON: JSON.stringify(data) });
      assert.equal(result.code, 2, format + brand);
      assert.match(result.err, /still image/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

t("CLI summaries identify unknown container and codecs in text and Markdown", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-summary-"));
  try {
    const stub = join(dir, "ffprobe");
    const metadata = ff();
    delete metadata.format.format_name;
    for (const stream of metadata.streams) delete stream.codec_name;
    writeFileSync(stub, '#!/bin/sh\nprintf "%s" "$TEST_PROBE_JSON"\n', { mode: 0o755 });
    for (const flags of [[], ["--markdown"]]) {
      const r = cli([SELF, "--platform", "youtube-shorts", ...flags], { FFPROBE_PATH: stub, TEST_PROBE_JSON: JSON.stringify(metadata) });
      assert.equal(r.code, 0, r.err);
      const summary = r.out.split("\n").find((line) => line.includes("1080 x 1920"));
      assert.match(summary, /container unknown, .*video codec unknown 4:2:0, audio codec unknown 48 kHz stereo/);
      assert.doesNotMatch(summary, /\bnull\b/i);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

t("CLI input errors exit 2 with one line on stderr", () => {
  assert.equal(cli(["--help"]).code, 0);
  const cases = [[], ["--bogus", SELF], ["missing-file.mp4"], [SELF, "--platform", "snapchat"], [SELF, "--platform", "all,typo"], [SELF, "--platform"], [SELF, "--json", "--markdown"], [SELF, "--route", "mobile"], [SELF, "--api", "--route", "web"], [SELF, "--tiktok-endpoint", "both"], [SELF, "--tiktok-max-seconds", "ten"], [SELF, "--tiktok-max-seconds", "0"], [SELF, "--route", "app", "--route", "web"]];
  for (const args of cases) {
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

t("older ffprobe builds can leave the Eclipsa format unverified", () => {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-groups-"));
  try {
    const stub = join(dir, "ffprobe");
    writeFileSync(stub, '#!/bin/sh\nif [ "$1" = "-show_stream_groups" ]; then echo "Unrecognized option show_stream_groups" >&2; exit 1; fi\nprintf "%s" "$TEST_PROBE_JSON"\n', { mode: 0o755 });
    const raw = ff({ audio: { codec_name: "pcm_s24le" } });
    const r = cli([SELF, "--json", "--platform", "youtube-shorts"], { FFPROBE_PATH: stub, TEST_PROBE_JSON: JSON.stringify(raw) });
    assert.equal(r.code, 0, r.err);
    assert.match(row(JSON.parse(r.out), "youtube-shorts", "audio-codec").note, /format unverified/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// End to end: tiny clips made with ffmpeg lavfi.
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const hasFfmpeg = !spawnSync(ffmpeg, ["-version"]).error && !spawnSync(process.env.FFPROBE_PATH || "ffprobe", ["-version"]).error;
let e2e = "skipped: ffmpeg and ffprobe not found";
if (hasFfmpeg) {
  const dir = mkdtempSync(join(tmpdir(), "shortform-preflight-"));
  try {
    const ff = (args) => {
      const r = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    const make = (name, size, extra = []) => {
      const out = join(dir, name);
      ff(["-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=2`, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-shortest", ...extra, out]);
      return out;
    };
    const remux = (from, name, flags) => {
      const out = join(dir, name);
      ff(["-i", from, "-c", "copy", ...flags, out]);
      return out;
    };
    const v = make("vertical 1080x1920.mp4", "1080x1920");
    const h = make("horizontal-1920x1080.mp4", "1920x1080");
    const json = (args) => {
      const r = cli([...args, "--json"]);
      return { ...r, data: r.out ? JSON.parse(r.out) : null };
    };
    const encoders = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout;

    t("e2e: vertical clip passes app rules", () => {
      const r = json([v]);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.data.ok, true);
      assert.equal(r.data.probe.video.width, 1080);
      assert.equal(r.data.probe.video.height, 1920);
      assert.equal(r.data.probe.container, "mp4");
      assert.equal(r.data.probe.video.bitrateFrom, "stream");
      assert.ok(Math.abs(r.data.probe.durationSeconds - 2) < 0.1);
      assert.equal(row(r.data, "youtube-shorts", "shape").status, "pass");
      assert.equal(row(r.data, "youtube-shorts", "video-profile").shown, "High");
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
      assert.equal(json([v, "--route", "api", "--platform", "tiktok", "--tiktok-endpoint", "direct", "--tiktok-max-seconds", "1"]).code, 1);
      const direct = json([v, "--api", "--platform", "tiktok", "--tiktok-endpoint=direct"]);
      assert.equal(direct.code, 1);
      assert.equal(direct.data.complete, false);
      assert.equal(json([v, "--route=web", "--platform", "tiktok"]).data.route, "web");
    });
    t("e2e: several files give an array and the worst exit code", () => {
      const r = json([v, h, "--platform", "youtube-shorts"]);
      assert.equal(r.code, 1);
      assert.equal(r.data.length, 2);
      assert.deepEqual(r.data.map((x) => x.ok), [true, false]);
    });
    t("e2e: many files through a slow pipe give whole JSON", () => {
      const files = Array.from({ length: 24 }, () => v);
      const script = 'n="$1"; c="$2"; shift 2; { "$n" "$c" --json "$@"; echo "exit $?" >&2; } | { sleep 1; cat; }';
      const r = spawnSync("sh", ["-c", script, "sh", process.execPath, CLI, ...files], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      assert.ok(r.stdout.length > 65536, `only ${r.stdout.length} bytes: the test needs more than a pipe buffer`);
      assert.equal(JSON.parse(r.stdout).length, 24);
      assert.match(r.stderr, /exit 0/);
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
      const t2 = json([tail, "--api", "--platform", "instagram-reels"]);
      assert.equal(row(t2.data, "instagram-reels", "edit-list").status, "fail");
      assert.equal(row(t2.data, "instagram-reels", "moov-first").status, "fail");
    });
    t("e2e: Matroska and WebM are told apart by DocType, not the file name; bitrate from packets", () => {
      const mkv = remux(v, "real.mkv", []);
      const renamed = join(dir, "matroska named.webm");
      copyFileSync(mkv, renamed);
      for (const f of [mkv, renamed]) {
        const p = probe(f);
        assert.equal(p.container, "mkv", f);
        assert.equal(p.video.bitrateFrom, "packets", f);
        assert.ok(p.video.bitrate > 100000 && p.video.bitrate < 50e6, String(p.video.bitrate));
      }
      assert.equal(row(json([renamed, "--api", "--platform", "tiktok"]).data, "tiktok", "container").status, "fail");
      if (encoders.includes("libvpx-vp9") && encoders.includes("libopus")) {
        const webm = join(dir, "real.webm");
        ff(["-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-c:v", "libvpx-vp9", "-b:v", "300k", "-c:a", "libopus", "-shortest", webm]);
        const named = join(dir, "webm named.mkv");
        copyFileSync(webm, named);
        assert.equal(probe(webm).container, "webm");
        assert.equal(probe(named).container, "webm");
        assert.equal(probe(named).video.bitrateFrom, "packets");
      }
    });
    t("e2e: a timed one-frame H.264 MP4 with audio is a video", () => {
      const clip = join(dir, "one-frame.mp4");
      ff(["-f", "lavfi", "-i", "color=size=360x640:rate=1:duration=1", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-c:a", "aac", clip]);
      const r = json([clip, "--platform", "youtube-shorts"]);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.data.probe.still, false);
      assert.equal(r.data.probe.audio.codec, "aac");
    });
    t("e2e: a one-frame GIF is a still and a timed GIF is a video", () => {
      for (const frames of [1, 3]) {
        const clip = join(dir, `frames-${frames}.gif`);
        ff(["-f", "lavfi", "-i", "testsrc2=size=64x64:rate=5", "-frames:v", String(frames), clip]);
        const r = cli([clip, "--platform", "youtube-shorts"]);
        assert.equal(r.code, frames === 1 ? 2 : 0, r.err);
      }
    });
    t("e2e: a short video stream uses its packet span even with a longer soundtrack", () => {
      const clip = join(dir, "unequal-tracks.nut");
      ff(["-f", "lavfi", "-i", "color=size=360x640:rate=30:duration=1", "-f", "lavfi", "-i", "sine=duration=10", "-c:v", "rawvideo", "-c:a", "pcm_s16le", clip]);
      const p = probe(clip);
      assert.ok(p.sizeBytes * 8 / p.durationSeconds < 25e6);
      assert.equal(p.video.bitrateFrom, "packets");
      assert.ok(p.video.bitrate > 80e6 && p.video.bitrate < 85e6);
      assert.equal(st(p, "instagram-reels", "video-bitrate", API), "fail");
    });
    t("e2e: the JPEG reader accepts a sequence as video", () => {
      const clip = join(dir, "sequence.mjpeg");
      ff(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-frames:v", "3", "-f", "mjpeg", clip]);
      assert.equal(probe(clip).still, false);
    });
    t("e2e: a still image or a file that is not a video exits 2", () => {
      const png = join(dir, "still.png");
      const jpg = join(dir, "still.jpg");
      ff(["-f", "lavfi", "-i", "testsrc2=size=448x448:rate=1:duration=1", "-frames:v", "1", png]);
      ff(["-f", "lavfi", "-i", "testsrc2=size=448x448:rate=1:duration=1", "-frames:v", "1", jpg]);
      for (const f of [png, jpg]) {
        const r = cli([f, "--platform", "youtube-shorts"]);
        assert.equal(r.code, 2, f);
        assert.match(r.err, /still image/, f);
      }
      const txt = join(dir, "notes.txt");
      writeFileSync(txt, "not a video\n");
      const r = cli([txt]);
      assert.equal(r.code, 2);
      assert.match(r.err, /could not read/);
    });
    t("e2e: the Action skips a glob that matches nothing and stops only when nothing matches", () => {
      const root = fileURLToPath(new URL(".", import.meta.url));
      const action = (files, env = {}) => spawnSync("bash", [join(root, "action", "run.sh")], { encoding: "utf8", env: { ...process.env, GITHUB_ACTION_PATH: root, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "", PREFLIGHT_FILES: files, PREFLIGHT_PLATFORMS: "youtube-shorts", ...env } });
      const both = action(`${dir}/*.mov\n${dir}/vertical*.mp4`);
      assert.equal(both.status, 0, both.stdout + both.stderr);
      assert.match(both.stdout, /::notice::No file matches .*\*\.mov/);
      assert.match(both.stdout, /vertical 1080x1920\.mp4/);
      const none = action(`${dir}/*.mov`);
      assert.equal(none.status, 2);
      assert.match(none.stdout, /::error::No file matches any line/);
      const direct = { PREFLIGHT_ROUTE: "api", PREFLIGHT_PLATFORMS: "tiktok", PREFLIGHT_TIKTOK_ENDPOINT: "direct" };
      const missing = action(v, direct);
      assert.equal(missing.status, 1, missing.stdout + missing.stderr);
      assert.match(missing.stdout, /max_video_post_duration_sec/);
      assert.doesNotMatch(missing.stdout, /Upload endpoint/);
      assert.equal(action(v, { ...direct, PREFLIGHT_TIKTOK_MAX_SECONDS: "2" }).status, 0);
    });
    const version = spawnSync(ffmpeg, ["-version"], { encoding: "utf8" }).stdout.split("\n")[0].split(" ").slice(0, 3).join(" ");
    e2e = `end to end with ${version}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

process.stdout.write(`ok: ${count} tests passed (${e2e})\n`);
