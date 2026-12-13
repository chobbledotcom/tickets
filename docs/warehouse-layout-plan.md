# Warehouse: find stock before you edit it

Status: proposed for human approval. This document changes no page. The implementation follows [the PR workflow](pr-workflow.md) after the [scanner PR](https://github.com/chobbledotcom/tickets/pull/3419). The [warehouse examples](warehouse-workflows.md) explain the choice of tasks.

## Current-system value

A manager who opens a speaker from Stock can see where it is, whether its kit is ready and what last happened without opening a form. A worker with a scanner login can still go straight to the scanner.

## Page contract

| Surface | Today | Proposed result |
| --- | --- | --- |
| Warehouse → Stock, `/admin/stock/items` | Warehouse opens the stock list. The toolbar repeats Add and Open scanner on both collections. | Keep Stock as the landing page. Put Add stock, Locations and Open scanner under Warehouse. Put Add location under Locations. Remove the duplicate Stock child and the duplicate toolbar actions. Keep Print labels beside the result set, not in the menu. |
| Stock list | Search, filters, totals and the results table share one page. | Lead with SKU or name search. Group secondary filters under a disclosure. Open it when it contains a selection or error. Keep the active criteria, totals and results visible. Put identity, location, status and quantity before kind, kit and linked listings. |
| Stock record, `/admin/stock/items/:id` | Edit opens first. Status, linked listings, kit and History follow the form. | Open Overview first. In the rail, show name, SKU, location, status and quantity. In the main column, show allowed status actions, kit readiness and accessories, linked listings, then History. Keep each link or detach control beside its relationship. Edit contains only the existing fields and Save. |
| Locations, `/admin/stock/locations` | The table shows the location tree, status, on-hand count and capacity. Edit opens before the capacity panel. | Keep the tree as the index. Open a location on Overview. Put its name, full path, kind and status in the rail. Put Capacity, View stock here and allowed status actions in the main column. Edit holds Details and Limits. |
| Scanner and labels | The scanner has its own modes and keyboard input. Sheets take their scope from the collection. Each record also has a Label tab. | Keep these task screens, their controls and printed URLs. Staff enter the scanner from Warehouse. Scanner logins keep their entry from Doors. Keep location sheets separate from filtered stock sheets. |
| Setup and attachments | Warehouse settings, attribute definitions and record attachments have different audiences. | Leave setup under Settings. Keep the note banner, Label, conditional Images and scoped Attributes on the record. Keep deletion in Actions with its existing confirmation. |

## Shared contract

- Use [the Listings Overview](../src/ui/templates/admin/listings/overview.tsx) as the example for both records. Use `RecordSheet` with `KeyValueList` for identity and `Panel` for each task. Use `StatStrip` for stock totals, with the existing metric words and units. These [shared components](../src/ui/templates/components/dashboard.tsx) already put identity first on a phone. Do not copy the Listings template, its money fields or its CSS.
- Use `overviewTab` before Edit through the existing [entity page builder](../src/features/admin/entity-write-tab.ts). Keep the explicit Edit URL and its error renderer. Give records without Overview the same default as today. Reuse the stock relationship panels and movement table. Remove their former positions on Edit.
- Follow Listings and Settings → Attributes for Add links. Declare them in [the navigation tree](../src/shared/admin-surface/sections.ts), not in a warehouse menu renderer. Warehouse and its current Stock child share a destination. Use that destination once so the active path is unambiguous.
- Preserve `RecordAttributesPanel` from [Attributes](../src/ui/templates/admin/settings/attributes.tsx) and `renderAttributeFilterBars` in the stock filters. They already serve stock. Follow the Attributes pattern of named groups, real rows and a distinct empty message. Do not add drag handles: a bin path and an item location are facts, not a display order.
- Keep the stock row types and the shared table renderer. Do not add saved column preferences, a dashboard route, pick lists or order fulfilment.

## Trusted facts and valid states

The session and destination declare access. The database supplies stock status, location, links, movements and revisions. The existing calculators supply capacity and kit readiness. A URL, submitted field or scanned code is input, not proof of stock or authority.

| State | Required display |
| --- | --- |
| No stock yet | Explain the empty collection. An authorised operator can reach Add location and Add stock. A stock item still needs a location, not a listing. |
| Valid filters, no matches | Show the selection and the no-match message. Clear filters returns to all stock. |
| Invalid filters | Return 400 with the error at its control. Show no stock rows, totals or Print labels link. Never print a wider set. |
| Missing measures or excess load | Retain the existing unknown, partial and over-limit text. Do not display unknown weight as zero. The on-hand link keeps its subtree scope. |
| Stock with links | Distinguish quantity on hand from quantity needed. Show each parent for a shared accessory. Keep a listing link usable from either record. |

## Commands and events

Navigation, tab changes and filter requests are reads. They never submit an edit, move stock or change a status. Existing POST destinations remain the only writers. Status and relationship actions from Overview return to the affected record with their result. A detach from the listing side still returns to that listing. A rejected edit returns to Edit with the submitted values. No new lifecycle or migration.

| Boundary | Failure and operator response |
| --- | --- |
| Record or tab | An absent record or unavailable tab stays unavailable. Never substitute a different record. |
| Write refusal | Keep the existing refusal for a stale revision, blocked retirement or invalid destination. Do not announce a move or discard the form error. |
| Read failure | Propagate the failure. Do not substitute an empty kit, list or history. |

| Retry, replay or concurrency | Required result |
| --- | --- |
| Reload or reopen a link | Repeat the GET only. The URL identifies the record or filter set. No extra movement appears in History. |
| A scanner moves an item while Edit is open | The old form keeps its original revision. The server refuses the stale save. Reopen the item for its current location. |
| A scanner repeats a confirmed request | Keep the existing idempotency key and server result. No layout handler retries a write. |

## Owner choices, security and privacy

No new choice changes stock or money. An ambiguous code still requires an explicit choice. A capacity conflict keeps its existing confirmation. A count above a limit never grants permission to move stock.

- Owners and managers retain record and label access. Only owners can delete records or private notes. Keep the data conditions on Actions as well as the role check.
- Scanner logins get scanner operations, not staff record links or label sheets. Printed codes keep their role-specific destination. Editors, delivery agents and anonymous visitors gain no access.
- The Warehouse feature controls menu visibility. Preserve the route guards, read-only restrictions, storage gate and Attributes scope. Hide write controls on a view tab when writes are unavailable. Never expose a private note or scan token in a collection column.

## One follow-up PR and its proof

Base the UI PR on the scanner changes once they land. Budget: 450–750 changed `src/` lines, fewer than 1,000. Start in `src/features/admin/stock-{items,locations}.ts`, `src/ui/templates/admin/stock/` and the shared files above. Update the Warehouse guide and catalogue. No new effect roots or changes to `// effects: pure` declarations. No new provider call, database write, or query per row. Split the existing detail reads by active tab. Do not load edit choices for a read-only panel.

| Acceptance check | Evidence to obtain in the UI PR |
| --- | --- |
| Navigate as owner, manager and scanner, then with Warehouse off or writes unavailable. | Extend `test/blackbox/page-faces.test.ts` and `stock-warehouse-scanner.test.ts`. Follow the permitted links. Check the active menu, the guide link and the absence of forbidden actions. Keep Doors usable without staff navigation. |
| Find a speaker, open Overview, change its status, then move it from the scanner. | Extend `specs/records/warehouse-stock.feature` and the stock item black-box tests. Check the SKU, new location and exact History endpoints. Open Edit directly and submit invalid and stale values. |
| Open a bin with nested stock, missing measurements or excess weight. | Extend `test/blackbox/stock-calculators-filters.test.ts`. Follow View stock here. Compare the result rows with the on-hand count. Check the linked and empty kit cases on the item. |
| Print after a filter or follow an old QR label. | Keep `stock-filter-contract.test.ts`, `stock-label-sheet.test.ts` and `stock-qr-labels.test.ts` green. Prove a refused filter cannot expose an unfiltered sheet. Keep scanner replay coverage in `stock-warehouse-moves.test.ts`. |
| Open Attributes or Images, or follow a link back from Listings. | Retain the scope, permission and return-path checks in `stock-attributes.test.ts`, `stock-record-integrations.test.ts` and `listing-stock-tab.test.ts`. |
| Use the pages at phone and desktop widths. | Apply `has-preview` to the UI PR. Use the records from `scripts/preview/warehouse.ts`. Check keyboard order, the stacked rail, table access and filter errors. Run the three tasks in the [research note](warehouse-workflows.md) with an operator. |

**Decision for review:** keep Stock as the staff landing page and make Overview the default for each record. This avoids a new dashboard and keeps direct Edit links for frequent editors. Approval covers the layout only, not new warehouse operations.
