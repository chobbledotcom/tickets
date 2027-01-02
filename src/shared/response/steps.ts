// effects: pure
/**
 * Small building blocks for route steps that produce a Response.
 */

/** A callback that produces an HTTP response, now or asynchronously. */
export type ResponseHandler<Args extends unknown[] = []> = (
  ...args: Args
) => Response | Promise<Response>;

/** A finished route: takes the request, gives back the response. */
export type RequestRoute = (request: Request) => Promise<Response>;

/** A finished route that also receives its typed path params. */
export type ParamsRoute<TParams> = (
  request: Request,
  params: TParams,
) => Promise<Response>;

/** A gate that runs the caller's action, or returns the blocked response. */
export type FeatureGate = ResponseHandler<[action: ResponseHandler]>;

/** Build a page gate from a feature check. When the check passes, run the
 * caller's action. When it fails, return the blocked response instead: a 404
 * outside demo mode, a "storage is off" redirect, and so on. */
export const featureGate =
  (
    isOn: () => boolean,
    blocked: () => Response | Promise<Response>,
  ): FeatureGate =>
  (action: ResponseHandler) =>
    isOn() ? action() : blocked();
