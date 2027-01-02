import { knownPart, type PagePart, projectPart } from "#db/fill-together.ts";
import { primaryBatchPart } from "#db/read.ts";
import {
  equal,
  inQuery,
  notEqual,
  or,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { typedSql } from "#db/sql.ts";
import { requiredMapValue } from "#fp";
import { dailyBookingSpan } from "#shared/dates/index.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type BookingLogisticsLeg = {
  readonly agentName: string | null;
  readonly date: DateString | null;
  readonly done: boolean;
  readonly time: string;
};

export type BookingLogisticsSummary = {
  readonly collection: BookingLogisticsLeg;
  readonly dropOff: BookingLogisticsLeg;
};

const legRowFields = [
  "endAgentId",
  "endAt",
  "endDone",
  "endTime",
  "id",
  "startAgentId",
  "startAt",
  "startDone",
  "startTime",
] as const;

type LogisticsLegRow = Pick<
  DecodedRowOf<"listing_attendees">,
  (typeof legRowFields)[number]
>;

const logisticsByBooking = (
  rows: readonly LogisticsLegRow[],
  agents: readonly { readonly id: number; readonly name: string }[],
): Map<number, BookingLogisticsSummary> => {
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
  const nameOf = (id: number | null) =>
    id === null ? null : requiredMapValue(agentNames, id);
  return new Map(
    rows.map((row) => {
      const span = row.startAt
        ? dailyBookingSpan(row.startAt, row.endAt)
        : null;
      return [
        row.id,
        {
          collection: {
            agentName: nameOf(row.endAgentId),
            date: span?.lastDay ?? null,
            done: row.endDone === 1,
            time: row.endTime,
          },
          dropOff: {
            agentName: nameOf(row.startAgentId),
            date: span?.start ?? null,
            done: row.startDone === 1,
            time: row.startTime,
          },
        },
      ];
    }),
  );
};

export const bookingLogisticsPart = (
  bookingIds: number[],
  enabled: boolean,
): PagePart<Map<number, BookingLogisticsSummary>> => {
  if (!enabled) return knownPart(new Map());
  const legRows = from(tables.listing_attendees, { listing: {} })
    .where({ id: bookingIds })
    .where((row) => equal(row.listing.usesLogistics, 1));
  const agentIds = (pick: "startAgentId" | "endAgentId") =>
    typedSql<ValuesStatement<number>>(
      legRows
        .where((row) => notEqual(row[pick], null))
        .values((row) => row[pick]),
    );
  const agentRows = from(tables.logistics_agents)
    .where((agent) =>
      or(
        inQuery(agent.id, agentIds("startAgentId")),
        inQuery(agent.id, agentIds("endAgentId")),
      ),
    )
    .pick("id", "name");
  return projectPart(
    primaryBatchPart([legRows.pick(...legRowFields), agentRows]),
    ([rows, agents]) => logisticsByBooking(rows, agents),
  );
};
