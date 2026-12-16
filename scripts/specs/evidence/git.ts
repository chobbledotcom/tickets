import {
  gitHeadCommit,
  gitWorktreeStatus,
  type RunCommand,
} from "#scripts/precommit/git.ts";

export const defineEvidenceCommit =
  (run: RunCommand): ((cwd: string) => Promise<string>) =>
  async (cwd: string) => {
    const status = await gitWorktreeStatus(run, cwd);
    if (status) {
      throw new Error(
        `Evidence must be captured from a clean Git worktree:\n${status}`,
      );
    }
    return gitHeadCommit(run, cwd);
  };
