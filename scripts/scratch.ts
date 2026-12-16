import { join } from "node:path";
import { type TempDirBody, withTempDirectory } from "#scripts/cleanup.ts";
import { projectRoot } from "#scripts/project-root.ts";

const ensureScratchRoot = async (): Promise<string> => {
  const dir = join(projectRoot, ".scratch");
  await Deno.mkdir(dir, { recursive: true });
  return dir;
};

export const makeScratchDir = async (prefix: string): Promise<string> =>
  Deno.makeTempDir({ dir: await ensureScratchRoot(), prefix });

/** Run `body` inside a fresh scratch directory and clean it up afterwards. */
export const withScratchDir = async <Result>(
  prefix: string,
  body: TempDirBody<Result>,
): Promise<Result> =>
  withTempDirectory({ dir: await ensureScratchRoot(), prefix }, body);
