/** The list route can read the record rows or a model specific to this page. */

import {
  type AuthSession,
  authPage,
  type SessionGuard,
} from "#features/auth.ts";
import { getFlash } from "#shared/flash-context.ts";
import type {
  AdminRecord,
  ListRowOf,
  RecordActor,
  RecordShape,
} from "#shared/rest/record.ts";
import type { AdminSession } from "#types";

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

export type RecordListConfig<Shape extends RecordShape> = {
  renderList?: RenderList<ListRowOf<Shape>[]> | ReturnType<typeof listWith>;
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
        await record.getAll({ session }),
        session,
        getFlash().success,
        request,
      ),
    );
  }
  if (!renderList) return null;
  const page =
    typeof renderList === "function"
      ? listWith(record.getAll, renderList)
      : renderList;
  return authPage(guard)(page.render);
};
