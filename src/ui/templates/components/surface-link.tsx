// effects: pure
/**
 * Admin link gated by the viewer's role and site mode. Renders an anchor when
 * the destination is allowed, or falls back to plain text (default) or nothing
 * (`fallback="hide"`).
 */

import { type Child, Fragment, SafeHtml } from "#jsx/jsx-runtime.ts";
import { currentSurfaceAllows } from "#shared/admin-surface/context.ts";
import type {
  AdminDestinationId,
  AdminPathParams,
} from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface/index.ts";

type SurfaceLinkParams<Id extends AdminDestinationId> =
  Record<never, never> extends AdminPathParams<Id>
    ? { params?: AdminPathParams<Id> | undefined }
    : { params: AdminPathParams<Id> };

export type SurfaceLinkProps<Id extends AdminDestinationId> =
  SurfaceLinkParams<Id> & {
    children: Child;
    class?: string | undefined;
    fallback?: "hide" | "text";
    fragment?: string | undefined;
    /** Optional destination whose permission gates the link when the target
     *  route is a read-page shell around an edit-only view. */
    gate?: AdminDestinationId | undefined;
    route: Id;
  };

/** Link to an admin destination only when the active surface allows it. */
export const SurfaceLink = <Id extends AdminDestinationId>({
  children,
  class: className,
  fallback = "text",
  fragment,
  gate,
  params,
  route,
}: SurfaceLinkProps<Id>): JSX.Element => {
  if (!currentSurfaceAllows(gate ?? route)) {
    return fallback === "hide" ? new SafeHtml("") : Fragment({ children });
  }
  const base = adminPath(route, (params ?? {}) as AdminPathParams<Id>);
  const href = fragment === undefined ? base : `${base}#${fragment}`;
  return (
    <a class={className} href={href}>
      {children}
    </a>
  );
};
