import { spawnSync } from "node:child_process";
import { renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { run } from "./exec.ts";

const FFMPEG_QUIET = ["-hide_banner", "-loglevel", "error", "-y"];

/**
 * ffmpeg output options for video a browser will play: `filters` first, then
 * conversion to limited-range BT.709 4:2:0, tagged as such.
 *
 * Screencast JPEGs are full-range BT.601, and ffmpeg carries that through
 * untouched (`yuvj420p`, `bt470bg`) unless told otherwise. ffmpeg itself reads
 * those tags back correctly, so stills extracted with it look right, but
 * browsers treat web video as limited-range BT.709 and showed the 2026-10-18
 * hero with crushed, shifted colours. Every video stage uses this.
 */
export function webVideoColorArgs(filters: readonly string[] = []): string[] {
  return [
    "-vf",
    [...filters, WEB_VIDEO_COLOR_FILTER].join(","),
    ...WEB_VIDEO_COLOR_TAGS,
  ];
}

/**
 * The conversion half of `webVideoColorArgs`, to end a `-filter_complex`
 * chain with (ffmpeg takes `-vf` or `-filter_complex`, not both); add
 * `WEB_VIDEO_COLOR_TAGS` to the output options.
 */
export const WEB_VIDEO_COLOR_FILTER =
  "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";

export const WEB_VIDEO_COLOR_TAGS: readonly string[] = [
  "-colorspace",
  "bt709",
  "-color_primaries",
  "bt709",
  "-color_trc",
  "bt709",
  "-color_range",
  "tv",
];

/** The files a video shot ships, all from one edit. */
export interface VideoOutputs {
  /** AV1 in MP4 at the edit's full (2×) size: the first `<source>`. */
  av1: string;
  /**
   * H.264 fallback for browsers without AV1 decode (older Safari), scaled to
   * `width`: at 2× it would be about twice the AV1 file for a few visitors.
   */
  h264: { file: string; width: number };
  /**
   * WebP still at full size, shown while the video loads or when autoplay is
   * blocked. A negative `atSeconds` counts back from the end, for a poster of
   * the finished state when the take's length varies.
   */
  poster: { file: string; atSeconds: number };
  /**
   * An animated GIF of the edit's opening `seconds`, for places that can't
   * play video (the Marketplace README). See `encodeGif`.
   */
  gif?: { file: string; width: number; seconds: number; fps: number };
}

/**
 * The UI GIF recipe from SCREENSHOTS_AND_MEDIA_PLAN.md "GIF encoding": 128
 * colours so accent colours survive, no dithering on flat UI, and gifsicle's
 * lossy pass, which roughly halves the file.
 */
function encodeGif(
  edit: string,
  output: string,
  gif: NonNullable<VideoOutputs["gif"]>
): void {
  writeGif(["-t", String(gif.seconds), "-i", edit], "[0:v]", output, gif);
}

/**
 * Runs `input` (ffmpeg input options and files) through `chain`, a filter
 * graph ending in a labelled stream or the input's own label, then through the
 * GIF recipe at `fps` and `width`.
 */
function writeGif(
  input: readonly string[],
  chain: string,
  output: string,
  { fps, width }: { fps: number; width: number }
): void {
  const raw = `${output}.raw.gif`;
  run(
    "ffmpeg",
    [
      ...FFMPEG_QUIET,
      ...input,
      "-filter_complex",
      `${chain}fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];` +
        "[a]palettegen=max_colors=128:stats_mode=diff[p];" +
        "[b][p]paletteuse=dither=none:diff_mode=rectangle",
      raw,
    ],
    path.dirname(output)
  );
  run(
    "npx",
    ["-y", "gifsicle@7.0.1", "-O3", "--lossy=20", "-o", output, raw],
    path.dirname(output)
  );
  rmSync(raw);
}

/** A stretch of a recording in seconds, played at `rate` times real time. */
export interface GifSegment {
  start: number;
  end: number;
  rate: number;
  /**
   * Distinct frames a second for this stretch, below the GIF's own rate. A
   * fast-forward changes most of the frame every frame, so fewer frames there
   * save the most bytes; repeated frames cost gifsicle almost nothing.
   */
  fps?: number;
}

/**
 * Cuts `video` into `segments`, each sped up by its rate, joins them, and
 * encodes the result with the GIF recipe. Returns the GIF's length in seconds.
 */
export function encodeCutGif(
  video: string,
  output: string,
  segments: readonly GifSegment[],
  gif: { fps: number; width: number }
): number {
  if (!segments.length) throw new Error("a cut GIF needs a segment");
  const parts = segments.map(
    ({ start, end, rate, fps }, index) =>
      `[0:v]trim=start=${start.toFixed(3)}:end=${end.toFixed(3)},` +
      `setpts=(PTS-STARTPTS)/${rate}${fps ? `,fps=${fps}` : ""}[s${index}];`
  );
  const labels = segments.map((_, index) => `[s${index}]`).join("");
  const chain =
    `${parts.join("")}${labels}concat=n=${segments.length}:v=1:a=0[cut];` +
    "[cut]";
  writeGif(["-i", video], chain, output, gif);
  const seconds = segments.reduce(
    (sum, { start, end, rate }) => sum + (end - start) / rate,
    0
  );
  const kb = Math.round(statSync(output).size / 1024);
  console.log(
    `encoded ${path.basename(output)} (${kb} KB, ${seconds.toFixed(1)}s)`
  );
  return seconds;
}

/** Shipped frame rate: smooth enough for the camera moves, a fifth smaller than 30. */
const SHIPPED_FPS = "24";

/** The edit's duration in seconds, from ffprobe. */
function durationSeconds(file: string): number {
  const result = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { encoding: "utf8" }
  );
  if (result.error) throw result.error;
  const seconds = Number(result.stdout.trim());
  if (result.status !== 0 || !Number.isFinite(seconds)) {
    throw new Error(`ffprobe could not read the duration of ${file}`);
  }
  return seconds;
}

/**
 * Resolves the poster's `atSeconds` against the edit's length. ffmpeg writes
 * an empty file, without an error, for a time past the end, which takes
 * change length enough to reach.
 */
function posterSeconds(edit: string, atSeconds: number): number {
  const duration = durationSeconds(edit);
  const at = atSeconds < 0 ? duration + atSeconds : atSeconds;
  if (at < 0 || at >= duration) {
    throw new Error(
      `poster time ${atSeconds}s is outside the ${duration.toFixed(2)}s edit`
    );
  }
  return at;
}

/**
 * Encodes a rendered edit into the shipped formats and returns the poster's
 * time in seconds. Dashboard footage is flat
 * colour and mostly static between deliveries, which AV1 compresses far
 * better than H.264 at the same look. The CRFs were picked on the 2026-10-18
 * hero: at AV1 CRF 48 its 2× text is still sharp when paused, at about a third
 * of CRF 36's size. `+faststart` lets playback start before the file loads.
 */
export function encodeVideoOutputs(
  edit: string,
  outDir: string,
  outputs: VideoOutputs
): number {
  const posterAt = posterSeconds(edit, outputs.poster.atSeconds);
  const av1 = path.join(outDir, outputs.av1);
  run(
    "ffmpeg",
    [
      ...FFMPEG_QUIET,
      "-i",
      edit,
      "-an",
      "-r",
      SHIPPED_FPS,
      "-c:v",
      "libsvtav1",
      "-preset",
      "4",
      "-crf",
      "48",
      ...webVideoColorArgs(),
      "-movflags",
      "+faststart",
      av1,
    ],
    outDir
  );
  const h264 = path.join(outDir, outputs.h264.file);
  run(
    "ffmpeg",
    [
      ...FFMPEG_QUIET,
      "-i",
      edit,
      "-an",
      "-r",
      SHIPPED_FPS,
      ...webVideoColorArgs([`scale=${outputs.h264.width}:-2:flags=lanczos`]),
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "28",
      "-tune",
      "stillimage",
      "-movflags",
      "+faststart",
      h264,
    ],
    outDir
  );
  const poster = path.join(outDir, outputs.poster.file);
  writeWebpFrame(edit, posterAt, poster, outDir);
  const written = [av1, h264, poster];
  if (outputs.gif) {
    const gif = path.join(outDir, outputs.gif.file);
    encodeGif(edit, gif, outputs.gif);
    written.push(gif);
  }
  for (const file of written) {
    const kb = Math.round(statSync(file).size / 1024);
    console.log(`encoded ${path.basename(file)} (${kb} KB)`);
  }
  return posterAt;
}

const encoderSupport = new Map<string, boolean>();

/** Whether the ffmpeg on PATH was built with `encoder`. */
export function ffmpegHasEncoder(encoder: string): boolean {
  let supported = encoderSupport.get(encoder);
  if (supported === undefined) {
    const result = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], {
      encoding: "utf8",
    });
    supported = new RegExp(`^\\s*\\S+\\s+${encoder}\\s`, "m").test(
      result.stdout ?? ""
    );
    encoderSupport.set(encoder, supported);
  }
  return supported;
}

/**
 * Writes the frame of `video` at `seconds` as a WebP at quality 82. Some
 * ffmpeg builds have no WebP encoder (Homebrew's ffmpeg 9 dropped libwebp);
 * those write a PNG and convert it with `cwebp` from libwebp's tools.
 */
function writeWebpFrame(
  video: string,
  seconds: number,
  output: string,
  cwd: string
): void {
  const grab = ["-ss", String(seconds), "-i", video, "-frames:v", "1"];
  if (ffmpegHasEncoder("libwebp")) {
    run(
      "ffmpeg",
      [...FFMPEG_QUIET, ...grab, "-c:v", "libwebp", "-quality", "82", output],
      cwd
    );
    return;
  }
  const png = `${output}.frame.png`;
  try {
    run("ffmpeg", [...FFMPEG_QUIET, ...grab, png], cwd);
    run("cwebp", ["-quiet", "-q", "82", png, "-o", output], cwd);
  } finally {
    rmSync(png, { force: true });
  }
}

/**
 * Palette size for the walkthrough stills that ship in the VSIX. 256 was the
 * first choice (2026-10-16); the December retake's denser frames pushed the
 * walkthrough over its ~3 MB budget, and 128 shows no visible difference on
 * them (dev/implemented/SCREENSHOTS_AND_MEDIA_PLAN.md #13, "Budget").
 */
const QUANTIZE_COLORS = 128;

/**
 * Reduces a PNG to a palette in place, with no dithering. Flat UI loses
 * about half its bytes with no visible change. ffmpeg's default PNG row
 * filter suits true colour, not a palette: `-pred none` writes the same pixels
 * about 11% smaller. Needs ffmpeg on PATH.
 */
export function quantizePng(file: string): void {
  const temporary = `${file}.quantized.png`;
  run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      file,
      "-vf",
      `split[a][b];[a]palettegen=max_colors=${QUANTIZE_COLORS}:reserve_transparent=0[p];[b][p]paletteuse=dither=none`,
      "-pred",
      "none",
      "-compression_level",
      "9",
      temporary,
    ],
    process.cwd()
  );
  renameSync(temporary, file);
}
