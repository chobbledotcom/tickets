# Repository Structure Reference

This document describes the current structure.

## `src/` layout

```text
src/
  features/
    admin/
    api/
    app/
    auth/
    http/
    public/
    tickets/
    wallet/
    ...                    # routes, db, forms/fields, and templates per feature

  shared/                  # reusable/server-side modules
    accounting/
    admin/
    booking/
    crypto/
    db/
    email/
    forms/
    jsx/
    logger/
    payment/
    response/
    rest/
    settings/
    ...

  ui/                      # presentation layer
    client/                # browser-side scripts
    static/                # static assets (+ generated bundles)
    templates/             # shared chrome and reusable components (admin/public/components/fields/email/attendee-table)

  docs/                    # API/doc endpoint content
  index.ts                 # local/server bootstrap
  edge.ts                  # Bunny edge bootstrap
  fp.ts                    # functional primitives
  static.d.ts              # static module declarations
```

## `test/` layout

- `test/features/<feature>/` mirrors `src/features/<feature>/`.
- `test/shared/<domain>/` mirrors `src/shared/<domain>/`.
- `test/blackbox/` tests the app over its public HTTP surface.
- `test/test-utils/` holds shared test helpers, factories, and mocks.

## Admin routes and paths

`src/shared/admin-surface/areas.ts` declares admin URL patterns, audiences, and
read-only exceptions.

- Use `adminRedirect(endpoint, params, message, succeeded, opts?)` for a
  response to a known admin endpoint. Static endpoints take `{}` as `params`.
- Use `adminPattern` for static URL values and route table keys.
- Use `adminPath` for link and form URLs with named parameters.
- Use an entity page's `.path` when its tab rules determine the destination.

`adminRedirect` uses the same flash cookies, return URL precedence, and form
anchors as `redirect`. Keep `redirect` for URLs that query, tab, or dynamic
return helpers already resolve.

Generated CRUD handlers read optional `afterSave` overrides from their routes.
The create override belongs on the collection route, because the form posts
there, not to `/new`. Without an override, a save returns to the collection
list.

The read-only guard reads `readOnlyWrite` from admin routes. Its public
exceptions live in `src/features/app/read-only-safe-routes.ts`. This table
stays separate from the lazy public handlers.

## Import conventions

- `#features/*` resolves to `src/features/*`.
- `#shared/*` resolves to `src/shared/*`.
- `#templates/*` resolves to `src/ui/templates/*`.
- `#static/*` resolves to `src/ui/static/*`.
- `#jsx/*` resolves to `src/shared/jsx/*`.
- Files in the same cohesive `src/` or `test/` subfolder import siblings with `./`. `deno task check:imports` enforces this rule.

## Build/tooling conventions

- Client bundle inputs live in `src/ui/client` and outputs are emitted to
  `src/ui/static`.
- Runtime entrypoints are `src/index.ts` and `src/edge.ts`.
- Static file route handlers read from `src/ui/static`.

## Contributor guidance

- Put every feature's routes, database module, record declaration, form or fields, and templates together under `src/features/<feature>/`.
- Put feature tests under `test/features/<feature>/`.
- Keep only shared chrome and reusable components in `src/ui/templates/`.
- Put shared server/domain logic in `src/shared`.
- Put browser scripts in `src/ui/client`.
- Put static assets in `src/ui/static`.

## Adding a new feature

- Put the feature modules under `src/features/<feature>/`. Copy the layout of `src/features/holidays/` or `src/features/modifiers/`.
- Register admin routes in `src/features/admin/area-loaders.ts`. Add admin paths, nav items, and audience rules in `src/shared/admin-surface/areas.ts`.
- If the feature adds admin API endpoints, mount them in `src/features/admin/api-mount.ts` and add examples in `src/shared/admin-api-example/`.
- If operators use the feature, add or update its section in `src/features/guide/`.
- Add tests under `test/features/<feature>/` or black-box tests under `test/blackbox/`.
