/** The commit and cleanliness a guide build records. A dirty tree may still
 * make a video, but it must not replace the committed freshness baseline. */

import {
  gitHeadCommit,
  gitWorktreeStatus,
  runCommand,
} from "#scripts/precommit/git.ts";
import { projectRoot } from "#scripts/project-root.ts";

export interface GuideGitState {
  commit: string;
  dirty: boolean;
}

export const guideGitState = async (): Promise<GuideGitState> => {
  const status = await gitWorktreeStatus(runCommand, projectRoot);
  const commit = await gitHeadCommit(runCommand, projectRoot);
  return { commit, dirty: status !== "" };
};
