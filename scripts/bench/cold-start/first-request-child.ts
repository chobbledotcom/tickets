/**
 * Child for the first-request benchmark: one freshly booted isolate against
 * the parent's prepared database, every statement paying a fake network
 * delay. Serves the parent's scenario path twice (cold, warm) and prints
 * timings + a per-query timeline as one JSON line.
 * Usage: first-request-child.ts <latencyMs> [path]
 */

import {
  type Client,
  createClient,
  type InStatement,
  type Transaction,
  type TransactionMode,
} from "@libsql/client";
import { setDb } from "#db/client.ts";
import { beginTransaction, wrapExecute } from "#db/libsql-call.ts";
import { stateCell } from "#scripts/fp.ts";
import { timedRunner } from "#scripts/timed-run.ts";
import { setSuppressRequestLogs } from "#shared/logger/index.ts";
import { setSuppressDebugLogs } from "#shared/logger/settings.ts";
import { delay } from "#shared/now.ts";
import { proxyMembers } from "#shared/proxy-members.ts";
import {
  setBuildCommitForTest,
  setBuildTimestampForTest,
} from "#shared/update/index.ts";
import { bunnyServeHandler } from "#src/serve-app.ts";
import { serveAndDrain } from "./serve-request.ts";
import {
  benchmarkBookingMarkers,
  benchmarkCatalogueMarkers,
  requiredEnv,
  requireMarkers,
} from "./support.ts";

// Keep stdout clean for the JSON result line the parent parses.
setSuppressDebugLogs(true);
setSuppressRequestLogs(true);

// Carry the parent's build markers: steady-state read-only boot path.
const benchBuildIso = Deno.env.get("BENCH_BUILD_ISO");
if (benchBuildIso) setBuildTimestampForTest(benchBuildIso);
const benchBuildCommit = Deno.env.get("BENCH_BUILD_COMMIT");
if (benchBuildCommit) setBuildCommitForTest(benchBuildCommit);

type QueryEvent = {
  ms: number;
  sql: string;
  startOffsetMs: number;
};

type RequestRecorder = {
  events: QueryEvent[];
  startMs: number;
};

const createRecorder = (): RequestRecorder => ({
  events: [],
  startMs: performance.now(),
});

const latencyMs = Number(Deno.args[0] ?? 0);
const path = Deno.args[1] ?? "/listings";
// Query offsets are measured from the start of the request being timed.
const currentRecorder = stateCell(createRecorder());

const pushEvent = (sql: string, start: number): void => {
  const recorder = currentRecorder.get();
  // single-assignment-ignore: records query event across database callbacks
  recorder.events.push({
    ms: performance.now() - start,
    sql: sql.replace(/\s+/g, " ").slice(0, 80),
    startOffsetMs: start - recorder.startMs,
  });
};

/** Pay the fake latency, run the query, land it on the timeline. */
const record = timedRunner({
  after: (sql, startedAt) => pushEvent(sql, startedAt),
  before: async () => {
    if (latencyMs > 0) await delay(latencyMs);
  },
});

/* jscpd:ignore-start -- one-line string/object statement unwrap */
const statementSql = (statement: InStatement): string =>
  typeof statement === "string" ? statement : statement.sql;
/* jscpd:ignore-end */

/** The `execute` override for a wrapped client or transaction — runs either
 * overload through the delay + timeline. */
const recordedExecute = (target: Pick<Client, "execute">) =>
  wrapExecute(target, (statement, execute) =>
    record(statementSql(statement), execute),
  );

/** Wrap a transaction so each statement inside it also pays the delay. */
const wrapTransaction = (tx: Transaction): Transaction =>
  proxyMembers(tx, {
    commit: () => record("COMMIT", () => tx.commit()),
    execute: recordedExecute(tx),
  });

/** Wrap the client so every round trip pays the delay and lands on the timeline. */
const wrapClient = (client: Client): Client =>
  proxyMembers(client, {
    batch: (statements: InStatement[], mode?: TransactionMode) =>
      record(
        `batch[${statements.length}]: ${statements
          .map(statementSql)
          .join(" | ")}`,
        () => client.batch(statements, mode),
      ),
    execute: recordedExecute(client),
    transaction: async (mode?: TransactionMode) =>
      wrapTransaction(
        await record("BEGIN", () => beginTransaction(client, mode)),
      ),
  });

setDb(wrapClient(createClient({ url: requiredEnv("DB_URL") })));

const timedRequest = async (): Promise<{
  ms: number;
  status: number;
  timeline: QueryEvent[];
}> => {
  const recorder = currentRecorder.write(createRecorder());
  const response = await serveAndDrain(bunnyServeHandler, path);
  const ms = performance.now() - recorder.startMs;
  // A booking page carries the nav for its own target instead of the whole
  // catalogue, so its completeness markers differ from the listings page's.
  const markers = path.startsWith("/ticket/")
    ? benchmarkBookingMarkers()
    : benchmarkCatalogueMarkers();
  requireMarkers(response, `GET ${path}`, markers);
  return { ms, status: response.status, timeline: recorder.events };
};

const first = await timedRequest();
const second = await timedRequest();

console.log(
  JSON.stringify({
    firstMs: first.ms,
    firstRoundTrips: first.timeline.length,
    firstStatus: first.status,
    firstTimeline: first.timeline,
    latencyMs,
    secondMs: second.ms,
    secondRoundTrips: second.timeline.length,
    secondStatus: second.status,
    secondTimeline: second.timeline,
  }),
);
