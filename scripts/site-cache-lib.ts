import { parsePositiveScriptId } from "#scripts/bunny-api.ts";
import {
  configureSiteCache,
  readCacheTarget,
} from "#scripts/bunny-site-cache.ts";
import { withAccessKey } from "#scripts/deploy-edge-lib.ts";
import type { FetchText } from "#scripts/fetch-text.ts";
import type { ScriptIo } from "#scripts/script-runner.ts";

const USAGE =
  "Usage: deno task cache:site <script-id> [--apply <reported-hostname>]";

type CacheIo = ScriptIo & { fetchText: FetchText };

const reportCacheOutcome = (
  io: Pick<ScriptIo, "stderr" | "stdout">,
  apply: boolean,
  scriptId: number,
  canonical: string,
  result: { ok: true } | { ok: false; error: string },
): number => {
  if (!apply) io.stdout("Dry run. No changes made.");
  if (!result.ok) {
    io.stderr(result.error);
    return 1;
  }
  if (apply) {
    io.stdout("Applied the public-page cache policy.");
    return 0;
  }
  io.stdout("Deploy the build that sends public page ETags first.");
  io.stdout(
    "The command below updates the Tickets edge rules and pull zone settings. The rules bypass private requests and cache only explicit public responses.",
  );
  io.stdout(`deno task cache:site ${scriptId} --apply ${canonical}`);
  return 0;
};

export const runSiteCache = (io: CacheIo): Promise<number> => {
  const [id, flag, hostname] = io.args;
  const scriptId = parsePositiveScriptId(id);
  const apply =
    io.args.length === 3 &&
    flag === "--apply" &&
    !!hostname?.trim() &&
    !hostname.startsWith("-");
  if (scriptId === null || (io.args.length !== 1 && !apply)) {
    io.stderr(USAGE);
    return Promise.resolve(1);
  }

  return withAccessKey(io, async (accessKey) => {
    const bunny = { accessKey, fetchText: io.fetchText };
    const target = await readCacheTarget(bunny, scriptId);
    if (!target.ok) {
      io.stderr(target.error);
      return 1;
    }
    const { hostname: canonical, zoneId } = target.value;
    io.stdout(
      `Target: ${canonical} (script ${scriptId}, pull zone ${zoneId}).`,
    );
    if (apply && hostname !== canonical) {
      io.stderr(
        `Hostname does not match. Use the exact hostname: ${canonical}`,
      );
      return 1;
    }
    const result = await configureSiteCache(
      bunny,
      zoneId,
      apply ? "apply" : "check",
    );
    return reportCacheOutcome(io, apply, scriptId, canonical, result);
  });
};
