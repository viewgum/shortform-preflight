export type PlatformId = "tiktok" | "youtube-shorts" | "instagram-reels" | "facebook-reels";
export type Route = "app" | "api" | "any";
export type Kind = "limit" | "setting" | "account" | "recommended" | "listed";
export type Status = "pass" | "warn" | "fail" | "info";
export type Source = { publisher: string; title: string; url: string; checked: string };
export type Measure =
  | "container" | "videoCodec" | "duration" | "aspect" | "minSide" | "maxSide" | "width" | "size" | "fps" | "videoBitrate"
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
  oneOf?: Array<string | number>;
  equals?: string | number | boolean;
  note?: string;
  byChannels?: Record<string, number>;
  table?: {
    columns: [string, string];
    sdr: Array<{ type: string; side: number; mbps: [number | null, number | null]; text: [string, string] }>;
    hdr: Array<{ type: string; side: number; mbps: [number | null, number | null]; text: [string, string] }>;
  };
};

export declare const uploadSpecs: {
  name: string;
  version: string;
  routes: Record<Route, string>;
  kinds: Record<Kind, string>;
  quotes: string;
  sources: Record<string, Source>;
  platforms: Array<{ id: PlatformId; name: string; note: string; rules: Rule[] }>;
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
    nonSparkAdsMaxSeconds?: number;
    recommendedToNewAudiencesUpToSeconds?: number;
    apiMinSeconds?: number;
    apiMaxSeconds?: number;
  }>;
};

export declare const platformIds: PlatformId[];
export declare const measures: Record<Measure, { label: string; show: (value: any, probe: ProbeResult) => string }>;

export type ProbeResult = {
  file: string | null;
  sizeBytes: number | null;
  /** mp4, mov, webm, mkv, 3gp, avi, mpeg, ts, flv, or ffprobe's own format name. */
  container: string | null;
  formatName: string | null;
  durationSeconds: number | null;
  video: {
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
    bitrateFrom: "stream" | "file" | null;
    pixFmt: string | null;
    chroma: string | null;
    scan: "progressive" | "interlaced" | null;
    hdr: boolean;
  } | null;
  audio: { codec: string | null; profile: string | null; sampleRate: number | null; channels: number | null; bitrate: number | null } | null;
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
  route: "app" | "api";
  ok: boolean;
  counts: Record<Status, number>;
  platforms: Array<{ id: PlatformId; name: string; status: "pass" | "warn" | "fail"; note: string; rows: Row[] }>;
};

export type Loudness = { integratedLufs: number | null; rangeLu: number | null; truePeakDbtp: number | null };

/** Runs ffprobe on a file. Throws an Error with code "EBADINPUT" or "ENOTOOL". */
export declare function probe(file: string): ProbeResult;
/** Turns ffprobe JSON (-show_format -show_streams) into a ProbeResult. */
export declare function normalize(ffprobe: unknown, extra?: { file?: string; sizeBytes?: number; moovFirst?: boolean | null; editList?: boolean | null }): ProbeResult;
/** Reads the top-level boxes of an MP4 or MOV file. */
export declare function readLayout(file: string): { moovFirst: boolean | null; editList: boolean | null };
/** Checks a probe result. Pure. Throws RangeError on an unknown platform. */
export declare function check(probe: ProbeResult, opts?: { platforms?: string | string[]; api?: boolean }): CheckResult;
/** Integrated loudness, range and true peak from ffmpeg's ebur128 filter, or null when there is no audio. */
export declare function loudness(file: string): Loudness | null;
export declare function parsePlatforms(input?: string | string[] | null): PlatformId[];
