import { fetchText } from "#scripts/fetch-text.ts";
import { runDenoScript } from "#scripts/script-runner.ts";
import { runSiteCache } from "#scripts/site-cache-lib.ts";

await runDenoScript((io) => runSiteCache({ ...io, fetchText }));
