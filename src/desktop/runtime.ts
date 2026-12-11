import { validateBootChecks } from "#shared/boot-checks.ts";
import { denoServeHandler } from "#src/serve-app.ts";
import { resolveDesktopEnvironment } from "./env.ts";
import { createDesktopHandler } from "./handler.ts";
import { enableDesktopWindows, requireDesktopWindow } from "./windows.ts";

/** Prepare local desktop defaults, adopt the native window, and listen locally. */
export const startDesktop = (): void => {
  const defaults = resolveDesktopEnvironment({
    env: Deno.env,
    files: {
      ensurePrivateDir: (path) =>
        Deno.mkdirSync(path, { mode: 0o700, recursive: true }),
      isAlreadyExists: (error) => error instanceof Deno.errors.AlreadyExists,
      readTextFileSync: Deno.readTextFileSync,
      writePrivateNewFile: (path, data) =>
        Deno.writeTextFileSync(path, data, { createNew: true, mode: 0o600 }),
    },
    os: Deno.build.os,
  });
  for (const [name, value] of Object.entries(defaults)) {
    // single-assignment-ignore: apply desktop startup defaults to process env
    Deno.env.set(name, value);
  }
  validateBootChecks();
  enableDesktopWindows(requireDesktopWindow(Deno));
  Deno.serve({ hostname: "127.0.0.1" }, createDesktopHandler(denoServeHandler));
};
