/**
 * Everything the PR queue report asks GitHub for, through the `gh` command.
 *
 * The command itself is a parameter, so the query building, the error wording,
 * and the re-poll for GitHub's lazily-computed merge state can all be checked
 * without a network. A failure comes back as a message and an exit code for the
 * entry script to print, rather than ending the process from in here.
 */

import * as v from "valibot";
import { iterateUntilAsync } from "#fp";
import { captureOutput } from "#scripts/process.ts";
import { delay } from "#shared/now.ts";
import { parseJson, parseOrThrow } from "#shared/validation/parse.ts";
import { stripControlChars } from "./sanitize.ts";
import type { GraphQlPr } from "./types.ts";

/** Give a hung `gh` (network stall, auth prompt) a ceiling rather than blocking forever. */
const GH_TIMEOUT_MS = 60_000;

const GraphQlReplySchema = v.object({
  data: v.optional(v.unknown()),
  errors: v.optional(v.array(v.object({ message: v.string() }))),
});

const RepoViewSchema = v.object({
  nameWithOwner: v.string(),
});

const MergeableSchema = v.picklist(["CONFLICTING", "MERGEABLE", "UNKNOWN"]);
const MergeStateStatusSchema = v.picklist([
  "BEHIND",
  "BLOCKED",
  "CLEAN",
  "DIRTY",
  "DRAFT",
  "HAS_HOOKS",
  "UNKNOWN",
  "UNSTABLE",
]);

const RefetchPrSchema = v.object({
  mergeable: MergeableSchema,
  mergeStateStatus: MergeStateStatusSchema,
});

const RefetchDataSchema = v.object({
  repository: v.record(v.string(), v.nullable(RefetchPrSchema)),
});

const PrNodeBaseSchema = v.looseObject({
  ...RefetchPrSchema.entries,
  number: v.number(),
});

/** Pull request nodes carry fields read by summary/render alongside those
 * checked here; keep every field intact while validating what this shell reads. */
const GraphQlPrSchema = v.custom<GraphQlPr>(
  (input) => v.is(PrNodeBaseSchema, input),
  "Invalid pull request node",
);

const QueueDataSchema = v.object({
  repository: v.object({
    pullRequests: v.object({
      nodes: v.array(GraphQlPrSchema),
      pageInfo: v.object({
        hasNextPage: v.optional(v.boolean(), false),
      }),
    }),
  }),
});

export type GhRunner = (args: string[]) => Promise<{
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}>;

/** A failure the entry script should print and exit with. */
export class GhFailure extends Error {
  override readonly name = "GhFailure";

  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

/** Run `gh` through the real command, with a timeout that cannot be waited out. */
export const runGhCommand: GhRunner = async (args) => {
  const signal = AbortSignal.timeout(GH_TIMEOUT_MS);
  const captured = await captureOutput(
    new Deno.Command("gh", {
      args,
      // Deno rejects loader overrides when `--allow-run` permits only `gh`.
      env: { LD_LIBRARY_PATH: "" },
      signal,
      stderr: "piped",
      stdout: "piped",
    }),
  );
  return { ...captured, timedOut: signal.aborted };
};

/** Ask `gh` for something, turning any failure into a {@link GhFailure}. */
const askGh = async (
  run: GhRunner,
  args: string[],
  failMessage: string,
): Promise<string> => {
  const { code, stdout, stderr, timedOut } = await run(args);
  if (timedOut) {
    throw new GhFailure(
      `${failMessage}: gh timed out after ${GH_TIMEOUT_MS / 1000}s`,
      1,
    );
  }
  if (code !== 0) throw new GhFailure(`${failMessage}:\n${stderr}`, code);
  return stdout;
};

/**
 * Run a GraphQL query. Values go in as named variables, never spliced into the
 * query text, so a repo name holding a quote cannot malform it.
 */
const askGraphQL = async (
  run: GhRunner,
  query: string,
  variables: Record<string, string> = {},
): Promise<unknown> => {
  const varArgs = Object.entries(variables).flatMap(([key, value]) => [
    "-f",
    `${key}=${value}`,
  ]);
  const out = await askGh(
    run,
    ["api", "graphql", "-f", `query=${query}`, ...varArgs],
    "gh api graphql failed",
  );
  const json = parseJson(GraphQlReplySchema, out);
  if (json.errors?.length) {
    throw new GhFailure(
      `GraphQL errors:\n${json.errors.map((e) => e.message).join("\n")}`,
      1,
    );
  }
  return json.data;
};

/** Which repo the report is about, worked out from `--repo` or from `gh`. */
export const resolveRepo = async (
  run: GhRunner,
  override?: string,
): Promise<{ owner: string; name: string }> => {
  // An explicit empty value (`--repo ""`) must reach the error below, not fall
  // back to asking gh, so this checks for the flag being absent entirely.
  if (override !== undefined) return splitRepo(override, "--repo must be");
  const out = await askGh(
    run,
    ["repo", "view", "--json", "nameWithOwner"],
    "Could not detect repo (run inside a gh repo, or pass --repo)",
  );
  const { nameWithOwner } = parseJson(RepoViewSchema, out);
  return splitRepo(nameWithOwner, "Unexpected repo name, expected");
};

/** Exactly two non-empty parts, so "owner/name/extra" cannot slip through. */
const splitRepo = (
  value: string,
  problem: string,
): { owner: string; name: string } => {
  const parts = value.split("/");
  const [owner, name] = parts;
  if (parts.length !== 2 || !owner || !name) {
    // The value is echoed to the terminal, so strip control bytes first.
    throw new GhFailure(
      `${problem} "owner/name", got "${stripControlChars(value)}"`,
      1,
    );
  }
  return { name, owner };
};

/**
 * GitHub works out `mergeable` only when asked: the first read of a stale PR
 * says "UNKNOWN", which hides a real conflict. Ask again for just those PRs —
 * one batched query per try, a short wait between — until they settle or the
 * tries run out. PRs that settle drop out early.
 */
const REPOLL_ATTEMPTS = 3;
const REPOLL_WAIT_MS = 1500;
const FIRST_REPOLL_WAIT_MS = 500;

const refetchUnknownMergeability = (
  run: GhRunner,
  owner: string,
  name: string,
  initialPrs: readonly GraphQlPr[],
  wait: (ms: number) => Promise<void> = delay,
): Promise<GraphQlPr[]> =>
  iterateUntilAsync<{ attempt: number; prs: GraphQlPr[] }, GraphQlPr[]>(
    { attempt: 0, prs: [...initialPrs] },
    async ({ attempt, prs }) => {
      const pending = prs.filter((pr) => pr.mergeable === "UNKNOWN");
      if (attempt >= REPOLL_ATTEMPTS || pending.length === 0) {
        return { done: true, value: prs };
      }
      await wait(attempt === 0 ? FIRST_REPOLL_WAIT_MS : REPOLL_WAIT_MS);
      const aliases = pending
        .map(
          (pr) =>
            `pr${pr.number}: pullRequest(number: ${pr.number}) { mergeable mergeStateStatus }`,
        )
        .join("\n");
      // owner/name are variables; the numeric PR aliases are our own ints, safe to splice.
      const data = v.parse(
        RefetchDataSchema,
        await askGraphQL(
          run,
          `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${aliases} } }`,
          { name, owner },
        ),
      );
      const nextPrs = prs.map((pr) => {
        const fresh = data.repository[`pr${pr.number}`];
        if (!fresh || fresh.mergeable === "UNKNOWN") return pr;
        return {
          ...pr,
          mergeable: fresh.mergeable,
          mergeStateStatus: fresh.mergeStateStatus,
        };
      });
      return { done: false, next: { attempt: attempt + 1, prs: nextPrs } };
    },
  );

/** Fetch every open PR plus its review threads and CI checks. */
export const fetchQueue = async (
  run: GhRunner,
  query: string,
  owner: string,
  name: string,
  wait?: (ms: number) => Promise<void>,
): Promise<{ prs: GraphQlPr[]; morePrs: boolean }> => {
  const data = await askGraphQL(run, query, { name, owner });
  // Any GraphQL error has already thrown, so a good response for a real repo
  // always carries repository.pullRequests. Validate straight with no empty
  // default, so a malformed payload fails loudly instead of showing "0 open".
  const { pullRequests } = parseOrThrow(
    QueueDataSchema,
    data,
    (issues) => new TypeError(v.summarize(issues)),
  ).repository;
  const prs = await refetchUnknownMergeability(
    run,
    owner,
    name,
    pullRequests.nodes,
    wait,
  );
  return { morePrs: pullRequests.pageInfo.hasNextPage, prs };
};
