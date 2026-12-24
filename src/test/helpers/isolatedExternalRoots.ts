import * as fs from "fs/promises";
import * as path from "path";
import { configService } from "../../config/CtrlYokeConfigService";
import { externalRootsTrustStore } from "../../config/ExternalRootsTrustStore";
import { FileConfigBackend } from "../../config/FileConfigBackend";
import {
  WorkspaceSettingsTrustStore,
  workspaceSettingsTrustStore,
} from "../../config/WorkspaceSettingsTrustStore";
import { makeTempDir, removeTempDir } from "./tempWorkspace";

export interface IsolatedExternalRoots {
  home: string;
  workspace: string;
  userSettingsPath: string;
  /** Write the user settings file, as editing it by hand would. */
  writeUserSettings(settings: object): Promise<void>;
  restore(): Promise<void>;
}

/**
 * Point the shared settings and trust singletons at temp files, so a test can
 * use the real `ConfigurationUtils` without reaching the real home folder.
 */
export async function isolateExternalRoots(): Promise<IsolatedExternalRoots> {
  const home = makeTempDir("cy-ext-roots-home-");
  const workspace = path.join(home, "ws");
  await fs.mkdir(workspace, { recursive: true });
  const userSettingsPath = path.join(home, "settings.json");
  const userBackend = Reflect.get(configService, "userBackend");
  const workspaceBackend = Reflect.get(configService, "workspaceBackend");
  // The singleton's path was fixed at import, under the real home.
  const storePath = Reflect.get(externalRootsTrustStore, "storePath");

  configService.setCliOverlay({});
  configService.setUserBackend(new FileConfigBackend(userSettingsPath));
  configService.setWorkspaceBackend(
    new FileConfigBackend(
      path.join(workspace, "workspace-settings.json"),
      workspace
    )
  );
  configService.setWorkspaceSettingsTrust(
    new WorkspaceSettingsTrustStore(path.join(home, "settings-trust.json"))
  );
  Reflect.set(
    externalRootsTrustStore,
    "storePath",
    path.join(home, "roots-trust.json")
  );

  return {
    home,
    workspace,
    userSettingsPath,
    writeUserSettings: (settings) =>
      fs.writeFile(userSettingsPath, JSON.stringify(settings), "utf-8"),
    restore: async () => {
      Reflect.set(externalRootsTrustStore, "storePath", storePath);
      configService.setWorkspaceSettingsTrust(workspaceSettingsTrustStore);
      Reflect.set(configService, "userBackend", userBackend);
      configService.setWorkspaceBackend(workspaceBackend);
      await removeTempDir(home);
    },
  };
}
