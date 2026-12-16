import {
  type CleanupTask,
  failAfterCleanups,
  removeIfPresent,
} from "#scripts/cleanup.ts";
import { nullIfNotFound } from "#scripts/not-found.ts";

export const withGeneratedOutputRollback = async <Result>(
  outputFiles: string[],
  task: () => Promise<Result>,
  failureCleanups: () => CleanupTask[],
): Promise<Result> => {
  const originals = await Promise.all(
    outputFiles.map(async (file) => ({
      contents: await nullIfNotFound(Deno.readFile(file)),
      file,
    })),
  );
  try {
    return await task();
  } catch (error) {
    return failAfterCleanups(error, [
      ...failureCleanups(),
      ...originals.map(({ contents, file }) =>
        contents === null
          ? () => removeIfPresent(file)
          : () => Deno.writeFile(file, contents),
      ),
    ]);
  }
};
