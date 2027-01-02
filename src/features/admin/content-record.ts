/** A content-editing GET on one record: the audience the listing and group
 * create-edit pages use, the load, and the 404 dance in one shared gate. */

import { requireContentOr } from "#features/auth/index.ts";
import { notFoundResponse } from "#features/http/response.ts";

/** A record load behind the content gate. */
export type ContentRecordLoad<T> = (id: number) => Promise<T | null>;

/** Gate a content-editing GET on a record: refuse outside the content
 * audience, 404 a null load, then hand the loaded record to `then`. */
export const contentRecordPage = <T>(
  request: Request,
  id: number,
  load: ContentRecordLoad<T>,
  then: (record: T) => Promise<Response>,
): Promise<Response> =>
  requireContentOr(request, async () => {
    const record = await load(id);
    if (record === null) return notFoundResponse();
    return then(record);
  });
