/**
 * Shared child runner: spawn a fresh Deno process, parse one JSON line.
 * Cleared environment + small whitelist so the operator's shell cannot
 * change what the measured process boots; a hung child times out loudly.
 */

import { pick } from "@std/collections/pick";
import { captureOutput, denoCommand } from "#scripts/process.ts";

const INHERITED_KEYS = [
  "HOME",
  "PATH",
  "DENO_DIR",
  "DENO_TLS_CA_STORE",
] as const;

const childEnv = (extra: Record<string, string>): Record<string, string> => ({
  ...pick(Deno.env.toObject(), INHERITED_KEYS),
  ...extra,
});

export const spawnChildJson = async <T>(
  args: string[],
  extraEnv: Record<string, string>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  const command = denoCommand(args, {
    clearEnv: true,
    env: childEnv(extraEnv),
    signal: AbortSignal.timeout(timeoutMs),
    stderr: "piped",
    stdout: "piped",
  });
  const { code, stderr, stdout } = await captureOutput(command);
  if (code !== 0) {
    const detail = stderr.trim();
    throw new Error(
      detail
        ? `${label} failed (code=${code}): ${detail}`
        : `${label} failed (code=${code})`,
    );
  }
  return JSON.parse(stdout) as T;
};
