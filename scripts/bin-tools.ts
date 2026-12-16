/**
 * The mechanics the `.bin` installers share: check for an installed file, and
 * install under a lock when a binary is missing. jscpd and stripe-mock both
 * fetch a native binary into `.bin/`, so the pieces they repeat live here.
 */

/** Whether a regular file sits at `path`. */
export const isFileAt = async (path: string): Promise<boolean> => {
  try {
    return (await Deno.stat(path)).isFile;
  } catch {
    return false;
  }
};

/**
 * Always-install-once: run `install` when no usable binary sits at
 * `binaryPath`, serializing the check against other processes through `lock`.
 * `isUsable` decides whether the file already there can be kept — the plain
 * regular-file check by default, or a checksum test when the binary is
 * pinned. Both installers check again inside the lock, so two of them cannot
 * both install.
 */
export const ensureInstalled = async ({
  binaryPath,
  install,
  isUsable = isFileAt,
  lock,
}: {
  binaryPath: string;
  install: () => Promise<void>;
  isUsable?: (path: string) => Promise<boolean>;
  lock: <Result>(body: () => Promise<Result>) => Promise<Result>;
}): Promise<void> => {
  if (await isUsable(binaryPath)) return;
  await lock(async () => {
    if (await isUsable(binaryPath)) return;
    await install();
  });
};
