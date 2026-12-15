import type React from "react";
import {
  AbsoluteFill,
  interpolate,
  Series,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  CONVERSATION_BEATS as TALK,
  CONVERSATION_TAKE,
  HERO_BEATS,
  HERO_JUMPS,
  HERO_TAKE,
} from "../shots/hero.beats.ts";
import type { TimelineFile } from "../lib/timeline.ts";
import { Edit, editFrames, takeOf, type EditProps } from "./Edit.tsx";
import { typingCuts, type Cut, type EditSpec } from "./edit.ts";

const CODE = { focus: TALK.CODE, maxZoom: 1.4 } as const;
const EDITOR = { focus: TALK.EDITOR, maxZoom: 1.6 } as const;

/**
 * The conversation (first half): close on the code while the lines are
 * selected, on the editor while the prompt is written, then the answer
 * streams at real speed for a while, so the output's own animation shows,
 * before the rest of the turn and the commit play fast.
 * Times are recorded seconds; rates are how many play per second.
 */
export const CONVERSATION_EDIT: EditSpec = {
  cuts: [
    { from: "start", to: { beat: TALK.ADD_SELECTION, offset: 0.4 }, ...CODE },
    { from: { beat: TALK.ADD_SELECTION, offset: 0.4 }, to: TALK.EDITOR },
    ...typingCuts(
      TALK.EDITOR,
      [{ open: TALK.open("tests"), pick: TALK.pick("tests") }],
      TALK.WRITTEN,
      { rate: 1.8, ...EDITOR }
    ),
    { from: TALK.WRITTEN, to: { beat: TALK.SEND, offset: 0.3 } },
    // Claude Code starting up, before the first event.
    {
      from: { beat: TALK.SEND, offset: 0.3 },
      to: { beat: TALK.OUTPUT, offset: -0.4 },
      rate: 4,
    },
    // Real time: each event fades in and the pane scrolls as it did live.
    {
      from: { beat: TALK.OUTPUT, offset: -0.4 },
      to: { beat: TALK.OUTPUT, offset: 5.5 },
    },
    { from: { beat: TALK.OUTPUT, offset: 5.5 }, to: TALK.ANSWERED, rate: 8 },
    { from: TALK.ANSWERED, to: TALK.FOLLOW_UP },
    {
      from: TALK.FOLLOW_UP,
      to: { beat: TALK.SEND_FOLLOW_UP, offset: 0.3 },
      rate: 1.5,
    },
    {
      from: { beat: TALK.SEND_FOLLOW_UP, offset: 0.3 },
      to: TALK.DONE,
      rate: 4,
    },
    { from: TALK.DONE, to: { beat: TALK.DONE, offset: 1.5 } },
  ],
};

/** Leans in on the output's right side while the minimap jumps. */
const JUMP_CAMERA = { focus: HERO_BEATS.MINIMAP, maxZoom: 1.35 } as const;

/** Each minimap jump: glide to the marker, hover, click, read. */
const jumps: Cut[] = HERO_JUMPS.flatMap((name, index): Cut[] => [
  {
    from:
      index === 0
        ? HERO_BEATS.MINIMAP
        : { beat: HERO_BEATS.jump(HERO_JUMPS[index - 1]), offset: 2.4 },
    to: HERO_BEATS.peek(name),
    rate: 1.5,
    ...JUMP_CAMERA,
  },
  {
    from: HERO_BEATS.peek(name),
    to: { beat: HERO_BEATS.jump(name), offset: 2.4 },
    rate: 1,
    ...JUMP_CAMERA,
  },
]);

/**
 * The workflow (second half): the opening and the end at real speed, the six
 * steps fast, then the minimap jump at real speed.
 */
export const WORKFLOW_EDIT: EditSpec = {
  cuts: [
    { from: { beat: HERO_BEATS.RUN, offset: -0.6 }, to: HERO_BEATS.RUN },
    { from: HERO_BEATS.RUN, to: { beat: HERO_BEATS.RUN, offset: 2 } },
    {
      from: { beat: HERO_BEATS.RUN, offset: 2 },
      to: HERO_BEATS.step(3),
      rate: 4,
    },
    { from: HERO_BEATS.step(3), to: HERO_BEATS.step(6), rate: 12 },
    { from: HERO_BEATS.step(6), to: HERO_BEATS.DONE, rate: 8 },
    { from: HERO_BEATS.DONE, to: HERO_BEATS.MINIMAP },
    ...jumps,
    { hold: "end", seconds: 1 },
  ],
};

/** The card between the halves. */
const CARD_SECONDS = 1.6;
const CARD_FADE_SECONDS = 0.3;
const CARD_TEXT = "…or hand it a whole workflow";

const Card: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width } = useVideoConfig();
  const fade = CARD_FADE_SECONDS * fps;
  const opacity = Math.min(
    interpolate(frame, [0, fade], [0, 1], { extrapolateRight: "clamp" }),
    interpolate(frame, [durationInFrames - fade, durationInFrames], [1, 0], {
      extrapolateLeft: "clamp",
    })
  );
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#111214",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          opacity,
          color: "#e8e8e8",
          fontFamily:
            '-apple-system, "Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif',
          fontSize: width * 0.032,
          fontWeight: 600,
          letterSpacing: "-0.01em",
        }}
      >
        {CARD_TEXT}
      </div>
    </AbsoluteFill>
  );
};

interface HeroParts {
  conversation: TimelineFile;
  workflow: TimelineFile;
}

function heroParts(props: EditProps): HeroParts {
  return {
    conversation: takeOf(props, CONVERSATION_TAKE),
    workflow: takeOf(props, HERO_TAKE),
  };
}

/** Frames of each part, in order: conversation, card, workflow. */
function heroLengths({ conversation, workflow }: HeroParts, fps: number) {
  return {
    conversation: editFrames(CONVERSATION_EDIT, conversation, fps),
    card: Math.round(CARD_SECONDS * fps),
    workflow: editFrames(WORKFLOW_EDIT, workflow, fps),
  };
}

/** Size and length for Root.tsx: both takes share a viewport and scale. */
export function heroMetadata(props: EditProps, fps: number) {
  const parts = heroParts(props);
  const lengths = heroLengths(parts, fps);
  const { viewport, scale } = parts.conversation;
  return {
    fps,
    width: viewport.width * scale,
    height: viewport.height * scale,
    durationInFrames: lengths.conversation + lengths.card + lengths.workflow,
  };
}

/**
 * The landing hero (SCREENSHOTS_AND_MEDIA_PLAN.md #6): a conversation, a
 * card, then a whole workflow.
 */
export const Hero: React.FC<EditProps> = (props) => {
  const { fps } = useVideoConfig();
  const parts = heroParts(props);
  const lengths = heroLengths(parts, fps);
  return (
    <Series>
      <Series.Sequence durationInFrames={lengths.conversation}>
        <Edit spec={CONVERSATION_EDIT} timeline={parts.conversation} />
      </Series.Sequence>
      <Series.Sequence durationInFrames={lengths.card}>
        <Card />
      </Series.Sequence>
      <Series.Sequence durationInFrames={lengths.workflow}>
        <Edit spec={WORKFLOW_EDIT} timeline={parts.workflow} />
      </Series.Sequence>
    </Series>
  );
};
