# shortform-preflight

Checks a video file against the upload limits TikTok, YouTube Shorts, Instagram Reels and Facebook Reels publish, before you post it.

It reads the file with `ffprobe` and prints every check as pass, warn, fail or info, with the page the figure comes from. Each figure in
[`data/upload-specs.json`](data/upload-specs.json) quotes that page and the date it was read. A command line tool, a GitHub Action and a
JavaScript module, with no dependencies.

## Run it

Needs Node 18 or newer and FFmpeg (`ffprobe` on your PATH: `brew install ffmpeg`, `sudo apt install ffmpeg`, or
https://ffmpeg.org/download.html).

```sh
npx github:viewgum/shortform-preflight my-short.mp4
npx github:viewgum/shortform-preflight my-short.mp4 --api
npx github:viewgum/shortform-preflight renders/*.mp4 --platform tiktok,youtube-shorts --json
```

| Option | What it does |
|---|---|
| `--platform <ids>` | Comma-separated: `tiktok`, `youtube-shorts`, `instagram-reels`, `facebook-reels`. Default: all four. |
| `--api` | Check against the publishing API rules (what posting and scheduling tools use) instead of app uploads. |
| `--json` | JSON: an object for one file, an array for several. Every row carries its source and the page's own words. |
| `--markdown` | Markdown tables, as written to a GitHub job summary. |
| `--loudness` | Also measure integrated loudness and true peak with FFmpeg's `ebur128` filter. Reported only: none of these pages gives a loudness figure. |
| `--safe-zones` | Print where to find safe zones for text placement. |

Exit codes: `0` when no check failed, `1` when one did, `2` for bad input (a missing file, no `ffprobe`, an unknown platform or option),
with a one-line message on stderr. Set `FFPROBE_PATH` and `FFMPEG_PATH` to use binaries that are not on your PATH.

## Example

A 95 second 1080 x 1920 clip at 23.976 fps, written by FFmpeg with its default settings:

```
$ npx github:viewgum/shortform-preflight demo-1080x1920.mp4 --api --platform instagram-reels,facebook-reels
demo-1080x1920.mp4
MP4, 1080 x 1920 (9:16), 95 s, 23.976 fps, H.264 4:2:0, AAC 44.1 kHz stereo, 63.78 MB
Rules for the publishing APIs.

Instagram Reels: warn
  pass  length         95 s             3 s to 15 min                 api   [1]
  pass  container      MP4              MOV or MP4                    api   [1]
  warn  edit list      present          no edit lists                 api   [1]
  warn  moov atom      after the media  moov atom at the front        api   [1]
  pass  video codec    H.264            HEVC or H.264                 api   [1]
  pass  scan           progressive      progressive                   api   [1]
  pass  chroma         4:2:0 (yuv420p)  4:2:0                         api   [1]
  pass  frame rate     23.976 fps       23 to 60 fps                  api   [1]
  pass  width          1080 px          at most 1920 px wide          api   [1]
  pass  aspect ratio   9:16             0.01:1 to 10:1                api   [1]
  info  aspect ratio   9:16             9:16                          api   [1]
  pass  video bitrate  5.24 Mbps        at most 25 Mbps               api   [1]
  pass  file size      63.78 MB         at most 300MB                 api   [1]
  pass  audio codec    AAC              AAC                           api   [1]
  pass  sample rate    44.1 kHz         at most 48 kHz                api   [1]
  pass  channels       2 (stereo)       mono or stereo                api   [1]
  info  audio bitrate  128 kbps         listed as 128kbps             api   [1]

Facebook Reels: fail
  fail  length         95 s             3 to 90 s                     api   [2]
  info  container      MP4              MP4                           api   [2]
  pass  aspect ratio   9:16             9:16 to 16:9                  api   [2]
  pass  aspect ratio   9:16             9:16                          api   [2]
  pass  shorter side   1080 px          shorter side at least 540 px  api   [2]
  pass  longer side    1920 px          longer side at least 960 px   api   [2]
  info  frame size     1080 x 1920      1080 x 1920                   api   [2]
  fail  frame rate     23.976 fps       24 to 60 fps (average)        api   [2]
  pass  video codec    H.264            H.264, H.265, VP9 or AV1      api   [2]
  pass  chroma         4:2:0 (yuv420p)  4:2:0                         api   [2]
  pass  scan           progressive      progressive                   api   [2]
  pass  audio codec    AAC              AAC                           api   [2]
  pass  AAC profile    LC               Low Complexity                api   [2]
  warn  sample rate    44.1 kHz         48 kHz                        api   [2]
  pass  channels       2 (stereo)       stereo                        api   [2]
  pass  audio bitrate  128 kbps         128 kbps or more              api   [2]

Sources
  [1] Meta for Developers: Instagram Platform: IG User Media reference (Reel Specifications), checked 2026-11-18
      https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
  [2] Meta for Developers: Reels Publishing API (Video Specifications and error codes), checked 2026-11-18
      https://developers.facebook.com/docs/video-api/guides/reels-publishing

2 fail, 3 warn, 24 pass, 4 info
```

23.976 fps is under the 24 fps Facebook's Reels API asks for, which is easy to miss with film-rate footage.

## App uploads and API uploads

The platforms publish different figures for uploading in the app and for posting through their APIs, so every figure here is tagged
with its route, the way [`data/length-limits.json`](data/length-limits.json) keeps `maxSeconds` apart from `apiMinSeconds` and `apiMaxSeconds`.

- By default the checks use the app figures. `--api` uses the API figures.
- TikTok's developer page gives only API figures, and Instagram and Facebook give a length for the app and everything else for the API.
  Where the app has no figure, the API figure is used, shown as `api*`, and it warns instead of failing.
- YouTube's Shorts rule (square or vertical, up to three minutes) covers any upload, shown as `any`.

What the results mean:

- **fail**: outside a limit for the route you checked. A limit is a figure the page states as a maximum, minimum, range, required value or
  list of accepted formats, or one the platform enforces with a listed API error.
- **warn**: outside a setting the page lists without stating it that way (Facebook lists its codec, chroma, scan and audio under
  "Video Settings" and "Audio Settings"), an API figure on an app check, or a file size between the 1000-based and 1024-based reading of "4GB".
- **info**: a recommendation, such as YouTube's encoding settings, or a figure listed with no minimum or maximum. Never a fail.

## What it checks

`app`, `api` and `any` give the route. The result in brackets is what a file outside the figure gets on that route.

| Check | TikTok | YouTube Shorts | Instagram Reels | Facebook Reels |
|---|---|---|---|---|
| Length | api: 3 min for every account (warn), 10 min (fail) | any: up to 3 min (fail) | app: up to 20 min (fail); api: 3 s to 15 min (fail) | app: no limit; api: 3 to 90 s (fail) |
| Shape | | any: square or vertical (fail) | api: 0.01:1 to 10:1 (fail); 9:16 (info) | api: 9:16 to 16:9 (fail); 9:16 (warn) |
| Picture size | api: 360 to 4096 px each side (fail) | | api: at most 1920 px wide (fail) | api: at least 540 x 960 (fail); 1080 x 1920 (info) |
| Frame rate | api: 23 to 60 fps (fail) | | api: 23 to 60 fps (fail) | api: 24 to 60 fps average (fail) |
| Container | api: MP4, WebM or MOV (fail) | any: MP4 (info) | api: MOV or MP4 (fail) | api: MP4 (info) |
| Video codec | api: H.264, H.265, VP8 or VP9 (fail) | any: H.264 (info) | api: HEVC or H.264 (fail) | api: H.264, H.265, VP9 or AV1 (warn) |
| Chroma, scan | | any: 4:2:0, progressive (info) | api: 4:2:0, progressive (warn) | api: 4:2:0, progressive (warn) |
| Edit lists, moov atom | | any: none, at the front (info) | api: none, at the front (warn) | |
| Video bitrate | | any: YouTube's table by size and frame rate (info) | api: at most 25 Mbps (fail) | |
| File size | api: 4GB (fail) | | api: 300MB (fail) | |
| Audio codec | | any: AAC-LC, Opus or Eclipsa Audio (info) | api: AAC (fail) | api: AAC Low Complexity (warn) |
| Sample rate | | any: 48 kHz (info) | api: at most 48 kHz (fail) | api: 48 kHz (warn) |
| Channels | | | api: mono or stereo (fail) | api: stereo (warn) |
| Audio bitrate | | any: 128 kbps mono, 384 stereo, 512 for 5.1 (info) | api: listed as 128kbps (info) | api: 128 kbps or more (warn) |

Readings to know about:

- Facebook's "Minimum is 540 x 960 pixels" is read as a shorter side of at least 540 and a longer side of at least 960.
- YouTube's bitrate table is by "1080p" and so on; the row is picked by the frame's shorter side, so 1080 x 1920 reads the 1080p row.
- Bitrate floors allow 1%, since a stream encoded at 128k averages a little under it.
- Width, height and shape are read as shown: a phone clip stored as 1920 x 1080 with a 90 degree rotation counts as 1080 x 1920.
- A file with no audio stream gets one info row; none of these pages requires audio.

### Sources

All read on 2026-11-18.

- TikTok for Developers: [Content Posting API, Media Transfer Guide](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide) (Video restrictions)
- YouTube Help: [Understand three-minute YouTube Shorts](https://support.google.com/youtube/answer/15424877?hl=en)
- YouTube Help: [YouTube recommended upload encoding settings](https://support.google.com/youtube/answer/1722171?hl=en)
- Instagram Help: [Record a reel on Instagram](https://help.instagram.com/2720958398006062?cms_platform=iphone-app)
- Meta for Developers: [IG User Media reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media) (Reel Specifications)
- Meta Newsroom: [Making it Easier to Create Videos on Facebook](https://about.fb.com/news/2025/06/making-it-easier-create-videos-facebook/) (June 17, 2025)
- Meta for Developers: [Reels Publishing API](https://developers.facebook.com/docs/video-api/guides/reels-publishing) (Video Specifications and error codes)
- Read and not used: TikTok Business Help, [TikTok Auction In-Feed Ads](https://ads.tiktok.com/help/article/video-ads-specifications). Its figures are for ads, not posts.

## GitHub Action

Checks the videos in a pull request and writes the tables to the job summary. It installs FFmpeg on Ubuntu runners if it is missing.

```yaml
name: preflight
on:
  pull_request:
    paths: ["videos/**"]
jobs:
  preflight:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: viewgum/shortform-preflight@main
        with:
          files: |
            videos/**/*.mp4
            videos/**/*.mov
          platforms: tiktok,youtube-shorts,instagram-reels
```

| Input | Default | What it does |
|---|---|---|
| `files` | (required) | One path or glob per line. `**` matches any folder depth. A glob that matches nothing stops the step. |
| `platforms` | all four | Comma-separated platform ids. |
| `api` | `false` | `true` checks against the publishing API rules. |
| `loudness` | `false` | `true` adds the loudness measurement. |
| `fail-on` | `fail` | `fail` fails the step when any check fails; `none` reports and passes. |

The `result` output is `0` when no check failed and `1` when one did. Bad input (a missing file, an unknown platform) fails the step
whatever `fail-on` says.

## JavaScript

```sh
npm install github:viewgum/shortform-preflight
```

```js
import { probe, check, normalize, uploadSpecs } from "shortform-preflight";

const result = check(probe("my-short.mp4"), { platforms: ["youtube-shorts", "tiktok"], api: false });
result.ok;                       // false when a check failed
result.platforms[0].rows[0];     // { check, status, shown, rule, route, kind, note, quote, source, ... }

// check() is pure. normalize() takes ffprobe JSON you already have (-show_format -show_streams).
check(normalize(ffprobeJson, { file: "my-short.mp4" }), { api: true });
```

`probe()` runs `ffprobe` and also reads the MP4 or MOV box layout (moov position, edit lists). Types are in [`index.d.ts`](index.d.ts).

## Fixes with FFmpeg

```sh
# Move the moov atom to the front without re-encoding
ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4

# H.264 at 4:2:0 with 48 kHz AAC, moov at the front
ffmpeg -i in.mov -c:v libx264 -pix_fmt yuv420p -c:a aac -ar 48000 -b:a 192k -movflags +faststart out.mp4
```

FFmpeg's MP4 output often carries edit lists, as in the example above. `-use_editlist 0` leaves them out; check the audio sync of the result.

## What it does not check

- What is in the video: content, policy, captions, music rights.
- Where text sits. Safe zones for all four apps are in https://github.com/viewgum/short-form-video-specs
- Closed GOP, a fixed frame rate and H.264 profile details: they need a frame by frame read of the stream.
- Limits that depend on the account, such as each TikTok account's own maximum length, which its API returns per account.
- Figures the pages do not give: TikTok's app upload limits, Facebook's file size and video bitrate, YouTube's file size.
- Whether a platform accepts or re-encodes a file anyway. These are the published figures, not a test upload.

## Data and license

Code: MIT. Data in [`data/`](data): CC BY 4.0, credit "ViewGum, viewgum.com". See [LICENSE](LICENSE).
[`data/length-limits.json`](data/length-limits.json) is shared with
[short-form-video-specs](https://github.com/viewgum/short-form-video-specs), and the tests check the two files agree.

If a platform changes a figure, or a figure here does not match its page,
[open an issue](../../issues/new?template=changed-figure.yml) with the page, its exact words and the date you read it.

## Made by ViewGum

ViewGum makes vertical shorts from a topic.

https://viewgum.com
