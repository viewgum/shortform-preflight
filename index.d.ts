export type PlatformId = "tiktok" | "youtube-shorts" | "instagram-reels" | "facebook-reels";
export type Route = "app" | "web" | "api" | "any";
export type CheckRoute = "app" | "web" | "api";
export type TikTokEndpoint = "upload" | "direct";
export type Kind = "limit" | "setting" | "indirect" | "account" | "recommended" | "listed";
/** unknown: a limit on the checked route could not be verified. */
export type Status = "pass" | "warn" | "fail" | "unknown" | "info";
export type Source = { publisher: string; title: string; url: string; checked: string };
export type Measure =
  | "container" | "videoCodec" | "videoProfile" | "duration" | "aspect" | "minSide" | "maxSide" | "width" | "size" | "fps" | "videoBitrate"
  | "chroma" | "scan" | "moovFirst" | "editList" | "fileSize" | "audioCodec" | "aacProfile" | "sampleRate" | "channels" | "audioBitrate";

export type Rule = {
  id: string;
  measure: Measure;
  route: Route;
  kind: Kind;
  text: string;
  quote: string;
  source: string;
  min?: number;
  max?: number;
  unit?: "kB" | "MB" | "GB";
  /** With unit: the figure itself is outside (the page says "less than"). */
  below?: boolean;
  oneOf?: Array<string | number>;
  /** For a codec in oneOf, the profiles that count, such as { aac: ["LC"] }. */
  profiles?: Record<string, string[]>;
  endpoint?: TikTokEndpoint;
  unrestricted?: boolean;
  /** Supplies the account maximum. A missing maximum makes the result incomplete. */
  option?: "tiktokMaxSeconds";
  equals?: string | number | boolean;
  note?: string;
  byChannels?: Record<string, number>;
  table?: {
    columns: [{ text: string; fps: number[] }, { text: string; fps: number[] }];
    sdr: { title: string; rows: Array<{ type: string; side: number; mbps: [number | null, number | null]; maxMbps?: [number, number]; text: [string, string] }> };
    hdr: { title: string; rows: Array<{ type: string; side: number; mbps: [number | null, number | null]; maxMbps?: [number, number]; text: [string, string] }> };
  };
};

export declare const uploadSpecs: {
  name: string;
  version: string;
  routes: Record<Route, string>;
  kinds: Record<Kind, string>;
  quotes: string;
  sources: Record<string, Source>;
  /** webUsesApp: the platform's pages do not split app and web uploads, so its app figures apply to web checks. */
  platforms: Array<{ id: PlatformId; name: string; note: string; webUsesApp: boolean; rules: Rule[] }>;
  notChecked: Array<{ platform: PlatformId; what: string; why: string; source?: string }>;
};

export declare const lengthLimits: {
  name: string;
  version: string;
  platforms: Array<{
    id: PlatformId;
    name: string;
    maxSeconds: number | null;
    rule: string;
    sources: Source[];
    webMaxSeconds?: number;
    recordMaxSeconds?: number;
    nonSparkAdsMaxSeconds?: number;
    recommendedToNewAudiencesUpToSeconds?: number;
    apiMinSeconds?: number;
    apiMaxSeconds?: number;
  }>;
};

export declare const platformIds: PlatformId[];
export declare const tiktokEndpoints: TikTokEndpoint[];
export declare const routeIds: CheckRoute[];
export declare const measures: Record<Measure, { label: string; show: (value: any, probe: ProbeResult) => string }>;

export type ProbeResult = {
  file: string | null;
  sizeBytes: number | null;
  /** mp4, mov, webm, mkv, 3gp, avi, mpeg, ts, flv, or ffprobe's own format name. */
  container: string | null;
  formatName: string | null;
  durationSeconds: number | null;
  /** A single picture (PNG, JPEG and the like), not a video. probe() rejects it and check() throws. */
  still: boolean;
  video: {
    index: number | null;
    codec: string | null;
    profile: string | null;
    /** Pixels as shown: rotation applied, sample aspect ratio not. */
    width: number | null;
    height: number | null;
    codedWidth: number | null;
    codedHeight: number | null;
    rotation: number;
    sar: number;
    displayWidth: number | null;
    displayHeight: number | null;
    /** Display width over height, sample aspect ratio applied. */
    aspect: number | null;
    /** Average frame rate. */
    fps: number | null;
    bitrate: number | null;
    /** Stream and packet measurements are usable. Legacy file estimates are ignored. */
    bitrateFrom: "stream" | "packets" | "file" | null;
    pixFmt: string | null;
    chroma: string | null;
    scan: "progressive" | "interlaced" | null;
    hdr: boolean;
  } | null;
  audio: { codec: string | null; iamfUnverified?: boolean; profile: string | null; sampleRate: number | null; channels: number | null; bitrate: number | null } | null;
  /** MP4 and MOV only: is the moov box before the media data. */
  moovFirst: boolean | null;
  /** MP4 and MOV only: does any track carry an edit list. */
  editList: boolean | null;
};

export type Row = {
  id: string;
  check: string;
  measure: Measure | "audio";
  status: Status;
  value: unknown;
  shown: string;
  rule: string;
  kind: Kind;
  route: Route;
  /** True when the figure is for the other route because this route has none. Such a row warns instead of failing. */
  otherRoute: boolean;
  note: string | null;
  quote: string | null;
  source: Source | null;
};

export type CheckResult = {
  file: string | null;
  route: CheckRoute;
  /** No fail and no unknown. */
  ok: boolean;
  /** No unknown: every limit on this route was read. */
  complete: boolean;
  counts: Record<Status, number>;
  platforms: Array<{ id: PlatformId; name: string; status: "pass" | "warn" | "incomplete" | "fail"; note: string; rows: Row[] }>;
};

export type Loudness = { integratedLufs: number | null; rangeLu: number | null; truePeakDbtp: number | null };

/** Runs ffprobe on a file. Throws an Error with code "EBADINPUT" (also for a still image) or "ENOTOOL". */
export declare function probe(file: string): ProbeResult;
/** Turns ffprobe JSON (-show_format -show_streams) into a ProbeResult. */
export declare function normalize(ffprobe: unknown, extra?: { file?: string; sizeBytes?: number; moovFirst?: boolean | null; editList?: boolean | null; docType?: string | null }): ProbeResult;
/** The DocType of a Matroska or WebM file's EBML header ("webm" or "matroska"), or null. */
export declare function readDocType(file: string): string | null;
/** The bitrate of one stream, summed from its packet sizes over its time span, or null. */
export declare function packetBitrate(file: string, index: number): number | null;
/** Reads the top-level boxes of an MP4 or MOV file. */
export declare function readLayout(file: string): { moovFirst: boolean | null; editList: boolean | null };
/** Checks a probe result. Pure. Throws RangeError on an unknown platform or route, a bad tiktokMaxSeconds, or a still image. */
export declare function check(probe: ProbeResult, opts?: { platforms?: string | string[]; route?: CheckRoute; api?: boolean; tiktokEndpoint?: TikTokEndpoint; tiktokMaxSeconds?: number }): CheckResult;
/** Integrated loudness, range and true peak from ffmpeg's ebur128 filter, or null when there is no audio. */
export declare function loudness(file: string): Loudness | null;
export declare function parsePlatforms(input?: string | string[] | null): PlatformId[];
