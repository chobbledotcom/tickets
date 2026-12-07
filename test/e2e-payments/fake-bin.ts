/** Shared temp executable + HarnessConfig override helper for e2e-payments tests. */

import { config, type HarnessConfig } from "#e2e/config.ts";
import { tempFile } from "#test-utils/files.ts";

/** Write an executable script, override selected harness config fields, and restore after. */
export const withFakeHarnessBin = async (
  prefix: string,
  scriptBody: string,
  overrides: (binPath: string) => Partial<HarnessConfig>,
  run: () => Promise<void>,
): Promise<void> => {
  using fakeBin = tempFile({ prefix });
  await Deno.writeTextFile(fakeBin.path, scriptBody);
  await Deno.chmod(fakeBin.path, 0o755);

  const patch = overrides(fakeBin.path);
  const previous = Object.fromEntries(
    Object.keys(patch).map((key) => [key, config[key as keyof HarnessConfig]]),
  ) as Partial<HarnessConfig>;

  Object.assign(config, patch);
  try {
    await run();
  } finally {
    Object.assign(config, previous);
  }
};
