/** Read and hydration handlers shared by `recordApi`. */

import {
  type PagePart,
  readPage,
  readPart,
  readWhenPresent,
} from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { allIdsQuery } from "#db/record-table.ts";
import type { TableHandle, TableWithId } from "#db/select/tables.ts";
import { type AuthPolicy, type AuthSession, withAuth } from "#features/auth.ts";
import { jsonResponse } from "#features/response.ts";
import type { RouteHandlerFn } from "#features/router.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  HydratedRows,
  RecordHydration,
} from "#shared/rest/crud-api-types.ts";
import type { GetAllCommand } from "#shared/rest/record.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import type { AdminSession } from "#types";

type ReadSetup<Row extends { id: number }, Extra> = {
  readonly allPart?: (() => PagePart<Row[]>) | undefined;
  readonly getAll?: GetAllCommand<Row> | undefined;
  readonly hydrate?: RecordHydration<Row, Extra> | undefined;
  readonly listExtras?:
    | ((session: AdminSession) => Record<string, unknown>)
    | undefined;
  readonly name: string;
  readonly onePart?: ((id: number) => PagePart<Row | null>) | undefined;
  readonly paramName: string;
  readonly readPolicy: AuthPolicy<"json">;
  readonly responseKey: string;
  readonly responseRow: (
    row: Row,
    session: AdminSession,
    extraById?: HydratedRows,
  ) => Record<string, unknown>;
  readonly singular: string;
  readonly table?: TableHandle<TableWithId> | undefined;
};

export const createRecordReadHandlers = <Row extends { id: number }, Extra>(
  setup: ReadSetup<Row, Extra>,
) => {
  const { hydrate, responseKey, responseRow, singular } = setup;

  const hydrateOne = async (row: Row, hydration: RecordHydration<Row, Extra>) =>
    hydration.extras([row], await readPart(hydration.part([row.id])));

  const listJson = (
    rows: readonly Row[],
    session: AdminSession,
    extras: Record<string, unknown>,
    extraById?: HydratedRows,
  ) =>
    jsonResponse({
      [setup.name]: rows.map((row) => responseRow(row, session, extraById)),
      ...extras,
    });

  const readAllRows = (session: AuthSession) =>
    setup.allPart
      ? readPart(setup.allPart())
      : requireValue(setup.getAll, `${singular} lacks getAll`)({ session });

  const handleList: RouteHandlerFn = (request) =>
    withAuth(request, setup.readPolicy, async (session) => {
      const extras = setup.listExtras ? setup.listExtras(session) : {};
      if (!hydrate) {
        return listJson(await readAllRows(session), session, extras);
      }
      const allPart = requireValue(setup.allPart, `${singular} lacks allPart`);
      const extraPart = hydrate.listPart
        ? hydrate.listPart()
        : hydrate.part(
            allIdsQuery(requireValue(setup.table, `${singular} lacks table`)),
          );
      const { extra, rows } = await readPage({
        extra: extraPart,
        rows: allPart(),
      });
      return listJson(rows, session, extras, hydrate.extras(rows, extra));
    });

  const handleHydratedGet: RouteHandlerFn | undefined = hydrate
    ? (request, params) =>
        withAuth(request, setup.readPolicy, async (session: AuthSession) => {
          const id = params[setup.paramName] as number;
          const onePart = requireValue(
            setup.onePart,
            `${singular} lacks onePart`,
          );
          const loaded = await readWhenPresent(onePart(id), {
            extra: hydrate.part([id]),
          });
          if (loaded === null) {
            return apiFailureResponse(singular, { kind: "not-found" });
          }
          const extraById = hydrate.extras([loaded.primary], loaded.extra);
          return jsonResponse({
            [responseKey]: responseRow(loaded.primary, session, extraById),
          });
        })
    : undefined;

  // A replica can lack links that the write just saved.
  const respondWithRow = async (
    row: Row,
    status: number,
    session: AdminSession,
  ): Promise<Response> => {
    const extraById = hydrate
      ? await runWithPrimaryReads(() => hydrateOne(row, hydrate))
      : undefined;
    return jsonResponse(
      { [responseKey]: responseRow(row, session, extraById) },
      status,
    );
  };

  return { handleHydratedGet, handleList, respondWithRow };
};
