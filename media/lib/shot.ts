import type { Locator, Page } from "playwright";
import type { HostOptions } from "./devHost.ts";
import type { SettingsPatch } from "./settings.ts";
import type { ThemeName } from "./themes.ts";
import type { Workbench } from "./workbench.ts";

/** A page region in CSS pixels. */
export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface StillBase {
  /**
   * Output file in images/screenshots/. Its `-<w>x<h>` suffix is checked
   * against the captured PNG, so a layout change can't silently resize it.
   */
  file: string;
  /** CSS viewport; the PNG is captured at `scale` times this. */
  viewport: { width: number; height: number };
  /**
   * Device scale factor, 2 when omitted. A still showing the WebGL terminal
   * needs 1: at any other scale headless Chromium draws its canvas too large
   * and stops repainting it.
   */
  scale?: 1 | 2;
  /** VS Code color theme the dashboard mirrors; the host's default (Dark 2026) when omitted. */
  theme?: ThemeName;
  /**
   * Only an input to a composite: written to the work folder, not to
   * images/screenshots/, and not size-checked on its own.
   */
  part?: boolean;
  /**
   * Scales the 2× capture down to this many pixels before it is written, for a
   * file whose name and size are fixed (README.md links it by URL). Same
   * aspect ratio as the viewport; sharper than capturing at 1×.
   */
  downscaleTo?: { width: number; height: number };
  /** Runs after the capture, pass or fail: stops what setup started outside the host. */
  teardown?(): void | Promise<void>;
}

/** A still of the hosted dashboard, in a fresh headless page of its own. */
export interface Still extends StillBase {
  workbench?: false;
  /**
   * Drives the open dashboard to the shot's state. Returns the element or
   * region to capture, or nothing for the whole viewport.
   */
  setup(page: Page): Promise<Locator | Clip | void>;
}

/**
 * A still of the capture host's VS Code window itself (lib/workbench.ts).
 * `viewport` is the window's CSS size. Every workbench still of a stage
 * shares the one window, so a still that only changes the theme can repeat
 * the arrangement through `Workbench.once`.
 */
export interface WorkbenchStill extends StillBase {
  workbench: true;
  /** Drives the window to the shot's state; returns a region, or nothing for the window. */
  setup(workbench: Workbench): Promise<Clip | void>;
}

export type AnyStill = Still | WorkbenchStill;

/** A stretch of a clip's recording, between two marks, played at `rate`. */
export interface ClipSegment {
  from: string;
  to: string;
  /** Playback speed: 1 is real time, 3 is three times as fast. */
  rate: number;
  /** Distinct frames a second for this stretch, below the GIF's rate (see `GifSegment`). */
  fps?: number;
}

/**
 * A short GIF of the capture host's VS Code window (lib/workbench.ts),
 * recorded from the screencast and cut into `segments`. It shares its stage's
 * window with the stage's workbench stills.
 */
export interface WorkbenchClip {
  /** Output file in images/screenshots/, `-<w>x<h>.gif`. */
  file: string;
  /** The window's CSS size. */
  viewport: { width: number; height: number };
  /** Device scale factor the window records at; 1 when omitted. */
  scale?: 1 | 2;
  /** Gets the window to the opening frame. Not recorded. */
  setup(workbench: Workbench): Promise<void>;
  /**
   * Performs the clip. `mark` names the current moment of the recording
   * (`start` and `end` are marked for it); `segments` refer to the names.
   */
  record(workbench: Workbench, mark: (name: string) => void): Promise<void>;
  /** The stretches the GIF plays, in order. */
  segments: ClipSegment[];
  /** GIF width in pixels (the height follows) and frame rate. */
  gif: { width: number; fps: number };
}

/** One dev host start and the stills captured from it. */
export interface Stage {
  host?: HostOptions;
  /** Files from fixtures/workflows/ installed into demo-app's .ctrlyoke/workflows/. */
  workflows?: string[];
  /** demo-app start tag (demo-app.json) to check out instead of the pinned ref. */
  startTag?: string;
  /** A later tag whose changes are laid over the start as uncommitted edits. */
  changesFrom?: string;
  /** Merged into demo-app's .ctrlyoke/settings.json (the Workspace scope). */
  workspaceSettings?: SettingsPatch;
  /**
   * The browser's clock, as an ISO time. Relative times ("3 days ago") in a
   * recorded history otherwise drift with every retake.
   */
  now?: string;
  stills: AnyStill[];
  /** GIFs of the window, recorded after the stills. */
  clips?: WorkbenchClip[];
}

/** Every still and clip file a stage writes or composes from. */
export function stageFiles(stage: Stage): string[] {
  return [
    ...stage.stills.map((still) => still.file),
    ...(stage.clips ?? []).map((clip) => clip.file),
  ];
}

/**
 * The host a stage starts. A stage with workbench stills gets the renderer
 * debugging port they attach to.
 */
export function stageHost(stage: Stage | undefined): HostOptions {
  const workbench =
    !!stage?.stills.some((still) => still.workbench) || !!stage?.clips?.length;
  return { ...stage?.host, workbench: stage?.host?.workbench || workbench };
}

/** Part stills (by file name) joined left to right into one image. */
export interface Composite {
  file: string;
  parts: string[];
}

export interface Shot {
  id: string;
  description: string;
  stages: Stage[];
  composites?: Composite[];
  /** Quantize every output PNG to a small palette (`quantizePng`, for media that ships in the VSIX). */
  quantize?: boolean;
}

export interface CaptureOptions {
  /** Capture only the still or composite with this file name. */
  only?: string;
  /** Where the PNGs go; images/screenshots/ unless previewing elsewhere. */
  outDir: string;
  /** Video shots: re-render and re-encode the last take instead of recording a new one. */
  editOnly?: boolean;
}

/** Every file a shot writes to the output folder. */
export function outputFiles(shot: Shot): string[] {
  const stills = shot.stages
    .flatMap((stage) => stage.stills)
    .filter((still) => !still.part)
    .map((still) => still.file);
  const clips = shot.stages.flatMap((stage) =>
    (stage.clips ?? []).map((clip) => clip.file)
  );
  return [
    ...stills,
    ...clips,
    ...(shot.composites ?? []).map((composite) => composite.file),
  ];
}

/**
 * The still and clip files to capture for `only` (a still, a clip or a
 * composite, whose parts it then means), or every one when `only` is unset.
 */
export function selectStills(
  shot: Shot,
  only: string | undefined
): Set<string> {
  const all = shot.stages.flatMap(stageFiles);
  if (!only) return new Set(all);
  const composite = shot.composites?.find(
    (candidate) => candidate.file === only
  );
  if (composite) return new Set(composite.parts);
  if (all.includes(only)) return new Set([only]);
  throw new Error(
    `shot '${shot.id}' has no still, clip or composite named '${only}'`
  );
}
