import { pageFoundOr404 } from "#features/admin/page-route.ts";
import { htmlResponse } from "#features/http/response.ts";

export const pageHtml = (
  pattern: string,
  request: Request,
  render: () => string | null | Promise<string | null>,
): Promise<Response> =>
  pageFoundOr404(
    pattern,
    request,
    () => Promise.resolve(render()),
    (html) => htmlResponse(html),
  );

type TypeRefParams = { ref: string; type: string };

export const pageTypeRefHtml =
  (pattern: string) =>
  (
    render: (
      request: Request,
      params: TypeRefParams,
    ) => string | null | Promise<string | null>,
  ) =>
  (request: Request, params: TypeRefParams): Promise<Response> =>
    pageHtml(pattern, request, () => render(request, params));
