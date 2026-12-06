import { loadConfig } from "#cli/config.ts";
import { fetchTransport } from "#cli/fetch-transport.ts";
import { requireApifyToken } from "#scripts/importers/apify.ts";
import { freshReads } from "#scripts/importers/site.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import { errorMessage } from "#shared/error-message.ts";

/** The handles a command uses: the network, its token, and the admin API. */
export type CommandDeps = {
  readonly fetch: typeof fetch;
  readonly token: string;
  readonly transport: AdminApiTransport;
};

export const siteTransport = async (): Promise<AdminApiTransport> =>
  freshReads(fetchTransport(await loadConfig(Deno.cwd())));

export const readToken = async ({
  tokenFile,
}: {
  readonly tokenFile: string | null;
}): Promise<string> => {
  const token =
    tokenFile === null
      ? (Deno.env.get("APIFY_TOKEN") ?? Deno.env.get("APIFY_API_TOKEN"))
      : await Deno.readTextFile(tokenFile);
  return requireApifyToken(token);
};

export const commandDeps = async (options: {
  readonly tokenFile: string | null;
}): Promise<CommandDeps> => ({
  fetch,
  token: await readToken(options),
  transport: await siteTransport(),
});

/** Keep an item fault in the report so other items can continue. */
export const attempt = async <T>(
  run: () => Promise<T>,
): Promise<{ value: T } | { error: string }> => {
  try {
    return { value: await run() };
  } catch (error) {
    return { error: errorMessage(error) };
  }
};

/** Print one command report and answer its exit code. */
export const printReport = (report: unknown, errors = 0): number => {
  console.log(JSON.stringify(report, null, 2));
  return errors > 0 ? 1 : 0;
};
