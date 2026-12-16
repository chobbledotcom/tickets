import { defineGitHeadState, type RunCommand } from "#scripts/precommit/git.ts";

export const defineEvidenceCommit = (
  run: RunCommand,
): ((cwd: string) => Promise<string>) => {
  const readHeadState = defineGitHeadState(run);
  return async (cwd: string) => {
    const { commit, dirty, status } = await readHeadState(cwd);
    if (dirty) {
      throw new Error(
        `Evidence must be captured from a clean Git worktree:\n${status}`,
      );
    }
    return commit;
  };
};
