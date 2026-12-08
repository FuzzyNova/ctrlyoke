import {
  SETTING_WRITE_SCOPE_LABELS,
  type SettingWriteScope,
} from "@root/types/DashboardConstants";

export function newItemsGoToScope(scope: SettingWriteScope): string {
  return `New items go to ${SETTING_WRITE_SCOPE_LABELS[scope]}.`;
}
