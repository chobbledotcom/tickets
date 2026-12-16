/** The commit and cleanliness a guide build records. A dirty tree may still
 * make a video, but it must not replace the committed freshness baseline. */

import { defineGitHeadState, runCommand } from "#scripts/precommit/git.ts";
import { projectRoot } from "#scripts/project-root.ts";

export interface GuideGitState {
  commit: string;
  dirty: boolean;
}

const readHeadState = defineGitHeadState(runCommand);

export const guideGitState = async (): Promise<GuideGitState> => {
  const { commit, dirty } = await readHeadState(projectRoot);
  return { commit, dirty };
};
