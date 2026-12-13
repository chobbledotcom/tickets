import {
  configureSiteCache,
  readCacheTarget,
} from "#scripts/bunny-site-cache.ts";
import { withAccessKey } from "#scripts/deploy-edge-lib.ts";
import { type FetchText, fetchText } from "#scripts/fetch-text.ts";
import { runDenoScript, type ScriptIo } from "#scripts/script-runner.ts";

const USAGE =
  "Usage: deno task cache:site <script-id> [--apply <expected-hostname>]";

type CacheIo = ScriptIo & { fetchText: FetchText };

export const runSiteCache = (io: CacheIo): Promise<number> => {
  const [id, flag, hostname] = io.args;
  const scriptId = Number(id);
  const apply =
    io.args.length === 3 &&
    flag === "--apply" &&
    !!hostname?.trim() &&
    !hostname.startsWith("-");
  if (
    !Number.isSafeInteger(scriptId) ||
    scriptId < 1 ||
    String(scriptId) !== id ||
    (io.args.length !== 1 && !apply)
  ) {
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
    const result = await configureSiteCache(bunny, zoneId, apply);
    if (!result.ok) {
      io.stderr(result.error);
      return 1;
    }
    if (apply) {
      io.stdout("Applied the public-page cache policy.");
    } else {
      io.stdout("Dry run. No changes made.");
      io.stdout(
        "The command below updates the Tickets edge rules and pull zone settings. The rules bypass private requests and cache only explicit public responses.",
      );
      io.stdout(`deno task cache:site ${scriptId} --apply ${canonical}`);
    }
    return 0;
  });
};

if (import.meta.main) {
  await runDenoScript((io) => runSiteCache({ ...io, fetchText }));
}
