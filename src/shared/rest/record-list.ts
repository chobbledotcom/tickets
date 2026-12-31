/** The list route can read the record rows or a model specific to this page. */

import { type PagePart, readPart } from "#db/fill-together.ts";
import {
  type AuthSession,
  authPage,
  type SessionGuard,
} from "#features/auth/index.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { AdminSession } from "#types";
import type {
  AdminRecord,
  ListRowOf,
  RecordActor,
  RecordShape,
} from "./record.ts";

type RenderList<Data, Extra extends unknown[] = []> = (
  data: Data,
  session: AdminSession,
  success?: string,
  ...extra: Extra
) => string | Promise<string>;

/** Bind the read to its renderer so that the list guard runs before either. */
export const listWith = <Data>(
  load: (actor: RecordActor) => Promise<Data>,
  render: RenderList<Data>,
) => ({
  render: async (session: AuthSession) =>
    render(await load({ session }), session, getFlash().success),
});

/** Bind a PagePart read to its renderer so independent reads share one batch. */
export const listWithPart = <Data>(
  part: (actor: RecordActor, request: Request) => PagePart<Data>,
  render: RenderList<Data, [request: Request]>,
) => ({
  render: async (session: AuthSession, request: Request) =>
    render(
      await readPart(part({ session }, request)),
      session,
      getFlash().success,
      request,
    ),
});

export type RecordListConfig<Shape extends RecordShape> = {
  renderList?:
    | RenderList<ListRowOf<Shape>[]>
    | ReturnType<typeof listWith>
    | ReturnType<typeof listWithPart>;
  renderListRequest?: RenderList<ListRowOf<Shape>[], [request: Request]>;
};

export const listRouteFor = <Shape extends RecordShape>(
  record: AdminRecord<Shape>,
  guard: SessionGuard<AuthSession>,
  { renderList, renderListRequest }: RecordListConfig<Shape>,
) => {
  if (renderListRequest) {
    return authPage(guard)(async (session, request) =>
      renderListRequest(
        await readPart(record.allPart({ session })),
        session,
        getFlash().success,
        request,
      ),
    );
  }
  if (!renderList) return null;
  const page =
    typeof renderList === "function"
      ? listWith((actor) => readPart(record.allPart(actor)), renderList)
      : renderList;
  return authPage(guard)(page.render);
};
