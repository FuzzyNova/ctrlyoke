import type { Shot } from "../lib/shot.ts";
import type { VideoShot } from "../lib/video.ts";
import { cliRun } from "./cli-run.capture.ts";
import { dashboardDocs } from "./dashboard-docs.capture.ts";
import { fileChanges } from "./file-changes.capture.ts";
import { harnessDeck } from "./harness-deck.capture.ts";
import { hero } from "./hero.capture.ts";
import { history } from "./history.capture.ts";
import { license } from "./license.capture.ts";
import { onboarding } from "./onboarding.capture.ts";
import { promptEditorDocs } from "./prompt-editor-docs.capture.ts";
import { promptEditor } from "./prompt-editor.capture.ts";
import { propertiesTabs } from "./properties-tabs.capture.ts";
import { serverSetupShot, serverSetupVideo } from "./server-setup.capture.ts";
import { settingsDocs } from "./settings-docs.capture.ts";
import { terminal } from "./terminal.capture.ts";
import { visualOrYaml } from "./visual-or-yaml.capture.ts";
import {
  walkthroughCreateWorkflow,
  walkthroughGetHelp,
  walkthroughInstallCli,
  walkthroughOpenPanel,
  walkthroughRunWorkflow,
  walkthroughVerifyHarness,
} from "./walkthrough.capture.ts";
import { workflowDocs } from "./workflow-docs.capture.ts";
import { workspaceViewer } from "./workspace-viewer.capture.ts";

export const SHOTS: Shot[] = [
  propertiesTabs,
  walkthroughVerifyHarness,
  walkthroughOpenPanel,
  walkthroughCreateWorkflow,
  walkthroughRunWorkflow,
  walkthroughInstallCli,
  walkthroughGetHelp,
  harnessDeck,
  history,
  workspaceViewer,
  license,
  fileChanges,
  dashboardDocs,
  settingsDocs,
  serverSetupShot,
  promptEditorDocs,
  workflowDocs,
  onboarding,
  cliRun,
  terminal,
];
export const VIDEOS: VideoShot[] = [
  hero,
  promptEditor,
  visualOrYaml,
  serverSetupVideo,
];
