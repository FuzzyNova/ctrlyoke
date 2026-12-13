import React from "react";
import type { WorkspaceRepo } from "@root/types/HostedWorkspaceViewerTypes";
import { CustomSelect } from "@components/shared/CustomSelect";

interface RepoSelectProps {
  repos: readonly WorkspaceRepo[];
  selectedRepoId: string | null;
  onSelect: (id: string | null) => void;
}

/** The repository picker of a multi-repo workspace (Search and Source Control). */
export const RepoSelect: React.FC<RepoSelectProps> = ({
  repos,
  selectedRepoId,
  onSelect,
}) => (
  <CustomSelect
    triggerAriaLabel="Select repository"
    triggerIcon="repo"
    value={selectedRepoId ?? ""}
    onChange={(next) => onSelect(next || null)}
    options={repos.map((repo) => ({ value: repo.id, label: repo.label }))}
  />
);
