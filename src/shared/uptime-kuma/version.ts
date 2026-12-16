import * as v from "valibot";
import { NonNegativeIntSchema } from "#shared/validation/number.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";
import { UptimeKumaError } from "./error.ts";
import { withEventTimeout } from "./event-capture.ts";
import type { SocketListener, UptimeKumaSocket } from "./socket.ts";

/**
 * Reading Uptime Kuma's post-login version event and checking the server is
 * supported (2.4 or later).
 *
 * Kuma sends an `info` event carrying the server version. The first `info`
 * frame after login is version-less, so the capture stays open until a
 * version-bearing one arrives.
 */

export const VersionSchema = v.pipe(
  v.string(),
  v.transform((version) => version.split(".")),
  v.tuple([NonNegativeIntSchema, NonNegativeIntSchema]),
);

const InfoSchema = v.object({ version: v.optional(VersionSchema) });

export const requireSupportedVersion = ([major, minor]: [
  number,
  number,
]): void => {
  if (major < 2 || (major === 2 && minor < 4)) {
    throw new UptimeKumaError("unsupported_version", `${major}.${minor}`);
  }
};

type VersionOutcome = { error: unknown; ok: false } | { ok: true };

type VersionCapture = {
  cancel: () => void;
  read: () => Promise<void>;
};

/**
 * Captures a `info` event from Kuma, staying open through the first
 * version-less frame until the version-bearing one arrives, then checks the
 * server is supported. Resolves on a supported version or throws once the
 * versioned `info` event is seen.
 */
export const captureVersion = (socket: UptimeKumaSocket): VersionCapture => {
  const outcome = Promise.withResolvers<VersionOutcome>();
  const listener: SocketListener = (value) => {
    try {
      const info = parseOrThrow(
        InfoSchema,
        value,
        () => new UptimeKumaError("unsupported_version", "invalid_info"),
      );
      if (info.version === undefined) {
        socket.once("info", listener);
        return;
      }
      requireSupportedVersion(info.version);
      outcome.resolve({ ok: true });
    } catch (error) {
      outcome.resolve({ error, ok: false });
    }
  };
  socket.once("info", listener);
  return {
    cancel: () => socket.off("info", listener),
    read: async (): Promise<void> => {
      const result = await withEventTimeout(outcome.promise, "info");
      if (!result.ok) throw result.error;
    },
  };
};
