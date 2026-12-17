# How to merge the warehouse work into main

Proposal for [PR #3442](https://github.com/chobbledotcom/tickets/pull/3442). This is a plan, not permission to merge.

**Start with the attendee editor, not the warehouse schema.** Two people can edit the same booking today. A name correction must not undo a quantity change in another tab. The first stack protects those edits even if the site never enables Warehouse.

Keep #3442 as the reference for the finished behaviour. Do not merge it after the smaller pull requests. Start each stack from the current `main`. Take the smallest complete change from the reference, with its tests. Do not replay the branch commits in date order.

## Where we can stop

| After | What a site gains if we stop here | What the site does not need |
| --- | --- | --- |
| A | Safe changes to bookings, service events and listing dates | Warehouse, new tables or new permissions |
| B | Safer admin forms, route permissions and record updates | A warehouse rollout |
| C | Correct counts, kit limits and item edits on the current Warehouse pages | New tables or a change to manual reservations |
| D | Safe scanner retries and a reliable account of a move | Pools, order assignments or Forecast |
| E | Named holds with an end date and a quantity | An order, a pool or a solver |
| F | A list of what each order needs, with equipment choices and change warnings | Permission to assign stock |
| G | Staff can reserve stock, cancel a reservation and transfer a hold | Physical handover or automatic selection |
| H | Staff and drivers can hand over and recover stock | A planner |
| I | Forecast can explain shortages and suggest equipment without a write | Permission to approve a plan |
| J | Staff can approve the exact set of equipment they reviewed | The original large pull request |

**First release target: A and B.** Deploy and observe them on sites with Warehouse off. Finish C and D for current warehouse users before any new claim on stock. E is the first change to the meaning of a reservation. Stop there for a separate upgrade decision before its first deployment.

## What the numbers mean

Reference head `a79afacbc`, common ancestor `46c84875a`. The fetched `main` tip at review was `084714b39`. The comparison starts at the common ancestor. It excludes later changes that belong only to `main`.

| Scope | Files | Added | Removed | Total |
| --- | ---: | ---: | ---: | ---: |
| `src/` | 266 | 25,801 | 4,605 | 30,406 |
| `test/` | 164 | 20,915 | 797 | 21,712 |
| `scripts/` | 68 | 6,233 | 745 | 6,978 |
| `verification/` and `specs/` | 7 | 1,313 | 9 | 1,322 |
| Preview documentation and two working notes | 3 | 1,106 | 5 | 1,111 |
| **Git total** | **508** | **55,368** | **6,161** | **61,529** |

The repository counts code separately. `deno task diff-code-lines` excludes imports, comments and blank lines. It reports 24,258 source lines and 136,946 source tokens. Tests account for 18,908 code lines and 126,840 tokens. Other files account for 8,067 code lines.

At 999 source lines per pull request, the current source volume alone needs at least 25 pull requests if we retain it all. This is not a target. Of the 266 source files, 92 are new. The other 174 include edits, moves and deletions. An edit to an old file does not prove a benefit to an existing user.

For example, `payment-admit-move.ts` adds a stock check, not a payment fix. Most of the new run sheet code needs assignments. Neither belongs in A. The earlier `plan.txt` starts from a branch that already has Forecast. That is not the starting point on `main`.

## How to read the stacks

Each numbered row proposes one pull request. Read down each table. The next row targets its predecessor. Finish a stack before the next one. The second column names a production path and the change that replaces the old path. Paths are relative to `src/` unless the context names a test or script. Use the file names on the parent branch. The names here also locate the source on #3442.

The last column gives a **design ceiling** for changed source lines and a database budget. These are not measured sizes or timings. Count the actual diff against the direct parent before review.

- `0`: no extra database round trips on the same request and fixture. Reuse a batch. A move to the primary is not an extra trip.
- `R`: at most one additional bounded read batch. Name the keys or date range. No query per row.
- `W`: one write transaction. Batch the live checks and the dependent writes by phase. No new transaction per item. Include history and guards in the same commit.
- `S`: one consistent read snapshot. Bound the initial scope and each expansion. Record the number of batches on the largest supported example.
- `M`: a named migration, with a separate upgrade and restore test. The other letter covers normal requests.

All rows have a budget of zero new external provider calls on the application path. Count preview setup separately. For `W` and `S`, record actual SQL statements and round trips before and after. Reject a change that breaks the edge request budget. Use `test/blackbox/stock/allocations/` for allocation test names below. Test names without an extension denote the corresponding `.test.ts` file.

## A. Protect the bookings we already sell

Keep the `#db/stock` imports out of this stack. Test with Warehouse off and no stock tables beyond those on `main`.

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| A1 | Pin the existing row in `db/attendees/atomic-update.ts` and `booking-rows.ts`. Replace a slot-only update or delete with a check of row ID, full slot, end and quantity. Pass the same original rows from the form, API and service callers. | `atomic-update/guards` and `subscription-race`: replace a row in the same slot, change only its end, then try an old edit. Even an overbook must preserve the new row and its answers. | 650 / 0 |
| A2 | Protect an empty destination in the same batch as an insert or move. Use `booking-slot.ts` and the same vacancy rule in `listings/daily-switch.ts`. Do not rely on uniqueness for a null date. | Race two standard inserts and two daily inserts. Switch onto an occupied day. One write wins. The loser gets a conflict, not a duplicate or a server error. Check the whole batch. | 450 / 0 |
| A3 | In `attendee-form-lines.ts`, `attendee-form-review.ts` and `attendee-form-routes.ts`, compare the original review, the proposal and the primary rows. Replace the blind form rewrite. Keep the review through validation errors. Include `listing-editor.tsx` and the conflict messages. | `bookings/{direct-edit,edit-concurrency,edit-concurrency-paths}` and `attendees/editing-and-moving.feature`. Test the name correction, a real conflict, shared dates, a blank daily addition and a removed child. Check the visible row, proposed value and saved rows. | 950 / R |
| A4 | Preserve the parent and package path in `servicing-rules.ts`. Keep the event, holds and answers under the existing service revision guard in `servicing.ts`. Show saved dates beside the old draft in `servicing/page.tsx`. | `servicing/quantities` and `attendees/servicing/lifecycle-concurrency`. Change the dates in another tab. Keep the proposed quantity. An invalid quantity must not release a hold. | 500 / 0 |
| A5 | Move fixed daily range updates from the HTML success callback to `records/listings.ts` and `attendees/update.ts`. Use `nextFixedDailyDuration` for both form and API. Put this rule with listing dates, not under Forecast. | Save through both routes. Change a custom span to a fixed span. Keep visitor dates on a change to the custom maximum. Force a failed range write and check that the listing also rolls back. | 400 / W |

A1 protects the interval between a server read and the write. A3 protects the longer interval since a person saw the form. Neither replaces the other. Do not claim that a direct API request carries a browser review. Validate its supplied slot against the live row. Keep the existing API error contract distinct from the HTML 409 page.

If A3 approaches its limit, split at the review of shared dates. The first PR must still preserve every untouched line and reject a stale edit. Do not expose a review field that the server ignores.

## B. Fix shared admin behaviour

These changes do not depend on A. They can go first if review of A blocks progress. Keep a row only if an existing caller exercises it.

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| B1 | In `ui/client/admin/form-submit-disable.ts`, stop a second POST before the next frame. Release the lock after a cancelled submission or a return from browser history. | `ui/client/admin/form-submit-disable`: two submits in the same frame, a prevented submit and a restored page. Do not disable a valid retry. | 100 / 0 |
| B2 | Apply the declared feature after authentication and role checks in `auth.ts`, `route-gates.ts` and `admin-surface/`. Replace local checks on current destinations. Derive the links and the target from the same policy. | `contracts/{feature-gates,page-faces}`, `admin-role-matrix`. Test direct GET, form and JSON requests with each existing role. Preserve the difference between no session, wrong role and a disabled feature. | 650 / 0 |
| B3 | Use the declared set and upload routes in `item-images.ts` and `content-save.ts`. Remove hard-coded image policies. Never register an upload that the record does not declare. | Submit the same image operation as an editor and as staff on site content and on stock. Test multipart and direct POST, not just link visibility. | 300 / 0 |
| B4 | On the attendee Overview and Logistics pages, overlap independent note, answer and name reads. Replace date sorts with `intervalBounds`. Reuse loaded listing names on the service form. Omit stock reads and fields. | Check hidden answers, note images, package paths, overlapping jobs and service cost labels. Compare query counts on the same order. Omit any part with no demonstrated saving. | 350 / 0 |

Do not ship a generic REST rewrite here. In `parseApiBody`, the branch preserves extra keys for strict schemas. Carry this fix with the first real strict command. Test that a normal `v.object` keeps its existing policy. Apply the same rule to `field.min`, `schemaShape`, `apiRowBodyRoute` and new query helpers: take each with its first live use, not as a library PR.

## C. Make the current Warehouse reliable

Keep the current manual Reserve and Release actions. Do not import `stock_holds`, `stock_allocations`, pool fields or Forecast into these changes.

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| C1 | Use the primary item revision for partial edits in `stock/api.ts`, `db/stock/items.ts` and `revision-writes.ts`. Replace a merge against a stale replica. Keep a missing record distinct from a bad body. | `stock/items-api`: a new item that the replica lacks, an omitted field on an old replica, two edits at one revision. Check the saved fields and revision. | 450 / 0 |
| C2 | Use exact totals for weight, volume and packed items in `stock/calculators.ts` and `db/stock/query.ts`. Replace intermediate rounding. Reuse a location snapshot for a bin and its parents. | `capacity-scale` and `calculators-filters`: deep shelves, large products, zero versus unknown, packed accessories and parent limits. | 650 / 0 |
| C3 | Use one exact kit traversal for item details, list readiness and filters in `kit-rollup.ts` and `db/stock/accessories.ts`. Replace repeated path counts and avoid decryption for a status-only list. | `kit-rollup`, `filter-contract`: two paths to one cable add up. An optional edge does not become a requirement. An unsafe legacy kit remains visible for repair. | 800 / 0 |
| C4 | Reject a new unsafe link before the write. Apply the 10,000 limit to new quantities in the form and API for kit and direct listing links. Keep old values readable and removable. | `accessory-quantity` and the pre-cap cases in `merge-and-upgrade`. Test 10,000 and 10,001, a safe edge with an unsafe ancestor, and repair of an old link. | 750 / W |
| C5 | Align the current item and location pages, filters and counts in `stock/{filters,filter-parse}.ts` and the stock templates. Use the same physical count for a link and its destination. | `filter-contract`, `warehouse-overview-browser`: drill through a count, combine filters, keep a bad value visible and show no unfiltered result. Verify each role. | 700 / 0 |

Prefer C1 over a folder move. For example, `api-stock-links.ts` loses 304 lines while `stock/api-links.ts` gains 303. Review the link policy, not two copies of a route. Keep the parent path when the move adds no value.

## D. Make the current scanner safe to retry

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| D1 | In `stock-scanner.ts` and `stock-scanner-api.ts`, give the current action one request identity. Clear cancels the pending UI action and its retry. Distinguish a server error from a lost connection or an invalid reply. | `stock-scanner` and `stock-scanner-receipts`: double tap, late reply after Clear, broken response stream, invalid success body and a safe new scan. | 500 / 0 |
| D2 | In `scanner-ops.ts`, `tx-writes.ts` and `move-receipt.ts`, save the sealed receipt with the keyed move. Return the recorded outcome, not a reconstruction from the current bin. Add `stock_movements.receipt_json` and its codec here. | `warehouse-move-receipts`, migration and backup tests. Interrupt a kit move, move it again, retry the original key. Check counts, skip reasons, conflicting key use and old movements without receipts. | 900 / MW |
| D3 | Show the recorded action and current status separately in the scanner. Offer inspection after drift. Refresh the full path on sibling audit rows. Do not remove an item that a replay shows is present. | `stock-scanner-receipts` and `@rule:warehouse.scanner-move-receipts`. Test a renamed parent, a later status change and `legacy_unknown`. Never display an unknown count as zero. | 450 / 0 |

D2 is the first schema change. It is independent of the hidden order system. Do not copy the branch migration registry wholesale. D1 must work with the current response before D2 adds receipt evidence.

## E. Replace anonymous manual reservations

**Cutover decision:** I recommend a separate hold release before order assignments. This gives the current Reserve action a recipient and an end date. It also stops an old item badge from acquiring two meanings. It requires a different migration sequence from #3442. Approve that trade-off before the first schema split.

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| E1 | Give the owner a list of unresolved manual reservations and a path to each item on the old build. Use the existing reserved filter. Correct the guide and preview seed. Keep Release available. | Rehearse the upgrade with `MIC-01` from the old preview. Staff can find and resolve it before an update. Do not invent a recipient or release a real reservation automatically. | 250 / R |
| E2 | Replace status-only Reserve and Release for whole items with named, expiring holds. Include create, read, release, the staff form, item status rules, scanner restrictions, feature switch, API and restore. Use `holds.ts`, `hold-reads.ts` and `hold-wire.ts`. | `holds`, `hold-forms`, `warehouse-settings`. Race the last item against another hold and feature disable. Reject a legacy status-only write. Verify sealed names and expiry at site midnight. | 975 / MW |
| E3 | Allow separate quantities on a batch. Show the lowest free count and its day. Use the same interval calculation for save, review, item quantity reduction and availability. | `hold-calendar`: five cables, two recipients, unequal last days, maintenance and a clock change. A held cable stays on the shelf. A release must not clear another hold. | 850 / W |

The reference migration `2026-12-21_stock_holds` queries `stock_allocations`. Its table also references `allocation_id`. **It cannot run first as written.** For E2, check every legacy `reserved` item while no order system exists. Stop the upgrade if any remain. Repeat the check under the update barrier. Keep only open and released outcomes in this first schema. Derive expiry from the site day, not a background task.

Add the transfer outcome, allocation reference, check and unique index together in G4. Test the table conversion with open, expired and released holds. Preserve IDs, sealed values, keys and revisions. If the conversion cannot meet the upgrade budget, do not start E2. Re-plan the cutover with the owner. Never ship a reference to a table that does not exist.

## F. Show what the order needs before we let anyone promise it

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| F1 | Show direct item requirements and required accessories on the attendee Stock tab. Use `forecast/demand.ts` and `allocations/attendee-reads.ts` for this read. Keep booking identity on each line. | `deliveries-gates` and `forecast/demand`: multiple paths to a part, two dates and a broken legacy kit. No assignment buttons or Ready label. | 800 / R |
| F2 | Add pool records and item membership with staff edit and owner delete. Use `stock/pools.ts`, `db/stock/pools.ts`, item forms and the pool API. | `pools` and `pools-edges`: duplicate names, an absent pool, a pool in use and a restored member. No inferred membership from names. | 850 / MW |
| F3 | Link pools to listings and show the pooled quantity on the same Stock tab. Use `listing-links.ts`. Extend listing delete checks, link limits and anomaly checks to both link types. | `pools-forecast` and `merge-and-upgrade`: old large links, new limits, an empty pool and an attempt to delete a linked listing with Warehouse off. | 850 / MW |
| F4 | Preview the change to existing order requirements before a destructive catalogue edit. Use `forecast/catalog-impact.ts`, `impact-response.ts` and the same confirmation on the form and API. | `forecast/catalog-impact`: detach a required part, change a member, change another order before confirmation. A new impact needs a new decision. | 900 / W |
| F5 | Give staff a read-only availability check for an order. Search the full SKU or page through choices. Reuse `custody-calendar.ts` and `allocations/picker.ts` for site dates, holds and existing item custody. | `creation`, `custody-calendar`: SKU beyond the first page, undated booking, adjacent days, existing checkout and over-cap legacy data. The page makes no promise. | 800 / S |

Split `2026-12-19_stock_pools_and_allocations` by live use. F2 owns `stock_pools`, `stock_items.pool_id` and their indexes. F3 owns `stock_pool_listings`. G1 owns `stock_allocations`. Do not show a quantity as assigned merely because it is available.

## G. Create a commitment that every writer respects

**G1 is the highest-risk boundary.** No production route can create the first assignment until all the guards below work. Start with one unit, one order line and reserve or cancel only. Use the final collection path with one element. Do not create a second single-item implementation.

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| G1 | Reserve and cancel a unit from the Stock tab. Add the allocation machine, active row, unique key, revision, original status, stock history and the guards below. Use `createAllocationsOn` and `allocations/guards.ts`. | `guards`, `warehouse-off-guards`, `merge-and-upgrade`, `reviewed-commands`. Two requests for the last unit give one claim. A cancellation releases it. Race each destructive writer against the first insert. | 975 / MW |
| G2 | Extend the same command to batch quantities and required kit parts. Recheck every child. Include partial assignments and explicit substitutes. Use `checks.ts`, `writes.ts`, `pool-credits.ts` and `coverBooking`. | `creation`, `hardening`, `handover`. A missing cable leaves no partial kit. A fixed pool member gets credit once. An extra item cannot hide a gap. | 950 / W |
| G3 | Expose the reviewed reservation, list and cancellation API. Publish strict request and response examples. Bind keys to the original action and show the current outcome if it changed. | `api`, `reviewed-commands`, `admin-api/contracts`. A forged status, a swapped line and a reused key with another quantity create no rows. Retry after cancellation. | 800 / W |
| G4 | Transfer a whole hold to a reviewed booking in one transaction. Replace the hold claim with the order claim. Include the conversion described in E, the form, API and transfer history. | `manual-hold-transfer` and `@rule:warehouse.manual-hold-transfer`. Race release, expiry and transfer. Reject extra `status`. Retry after cancellation. A failed transfer leaves the original hold intact. | 950 / MW |
| G5 | Show active commitments on the attendee Overview, Logistics page, item and feature detail. Include blocking orders for the owner. Extend catalogue impact to saved credit, not just demand. | `warehouse-off-guards`, `forecast/catalog-impact`, `settings/features`. Check role-specific links and the exact rows that explain why a switch or edit failed. | 750 / R |

Guard checklist for the **first** write, not G5:

- Check the enabled feature and live booking facts inside the write transaction. A disable that wins first blocks the write. An active claim blocks disable.
- Protect a move, removal, replacement, zero quantity, merge and deletion. Check HTML, API, service, payment admission and direct database writers. Keep positive quantity edits distinct from date changes.
- Protect effective site dates in the listing save and the confirmed daily switch. A different time on the same site day is not a move.
- Protect item quantity, mode, status, direct checkout, scanner actions and deletion. No alternate action can take the reserved unit. A unit cannot lose its next reservation on a status change.
- Keep terminal history attached to the correct surviving row or prune it with its owner. Include `dependent-data.ts`, `attendee-merge-bookings.ts`, backup, restore and anomaly checks.
- Recheck a catalogue edit against active claims from the first reservation. Refuse an unsafe edit until the operator can review the full change. Never defer the guard to a later page.

## H. Hand over stock and get it back

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| H1 | Allow staff to check out and return a reserved unit. Commit custody, movement and the reviewed return bin together in `transitions.ts` and `transition-sync.ts`. Show a bin or parent overload after a successful return. | `returns-loss-switch`, `handover`, `custody-calendar`. Early checkout cannot steal Friday. A late return preserves Sunday. A stale path blocks the write. The next reservation survives a return. | 950 / W |
| H2 | Extend handover to batches, multiple targets and direct checkout. Use `on-hand.ts` for physical counts in items, locations, movement, kits and the scanner. Reuse the same occupancy calendar for holds and reservations. | `on-hand`, `edges`, `hardening`. Check the last free cable, duplicate targets and an invalid member of a batch. Return three cables to an overloaded shelf. Verify every count and link. | 950 / W |
| H3 | Require a separate loss preview and confirmation on the site and API. Use `loss-impact.ts` and `mark-lost.ts`. Bind the token to the allocation and its live impact. Never accept loss through a direct bulk action. | `loss`, `returns-loss-switch`. Race loss against return. Change a future claim without a revision change. Reject a wrong or absent token. Debit physical stock once. | 900 / W |
| H4 | Use `handoverFor` and `checkoutFor` for the Stock tab and the staff handover. Show missing parts, unused extras, partial custody and the next safe action. | `handover`: each row fits alone but the batch does not. All stock exists but none is assigned. A broken accessory prevents a ready claim. | 650 / R |
| H5 | Add the permitted actions to `deliveries.ts`, `logistics-run-sheet.ts` and `deliveries/run-sheet.tsx`. Preserve row IDs when legs collapse. Restrict the POST to the assigned driver, date and leg. | `ui`, `deliveries-gates`, `agent-deliveries`. Use different drivers, two dates and one combined leg. Show the correct kit error. Reject a forged action without a write. | 850 / W |

H1 must include a safe return path on day one. Do not present the old item check-in as a way to clear an order. Before H3, a missing unit stays out and unavailable. If staff cannot accept that interval, release H1 to H3 together after review. Never offer an unreviewed loss action.

## I. Explain demand before automatic selection

The reference `computeStockForecast` calls `planForecastGroups`. Do not copy that function wholesale for the first report. A committed requirement is a fact. A proposed choice is not. Split the outputs at that distinction. Do not implement a second, greedy planner.

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| I1 | Give staff a date report of actual commitments, holds and remaining supply. Use `forecast/reads.ts`, `supply.ts` and `wire.ts`. Limit a request to 90 days. | `forecast/custody-calendar` and `forecast/wire`: site midnight, exclusive end, overdue unit, undated claim and 90 versus 91 days. Reconcile with the item page. | 850 / S |
| I2 | Show direct and pool demand beside commitments. Use the Stock tab credit calculation in `forecast/compute.ts`. Explain an unassigned requirement without a claim of shortage. Include the read API. | `forecast/coverage`, `pools-forecast`, `forecast/compute`. A held accessory must not count twice. Reverse the input rows. Check totals against the Stock tab. | 900 / S |
| I3 | Show which orders compete for a resource. Use `plan/discovery.ts` and `groups.ts` to extend beyond the visible dates. Report incomplete scope explicitly. | `forecast/group-discovery`: Saturday connects to Monday through Sunday. A truncated search is not proof of shortage or supply. | 750 / S |
| I4 | Show a verified suggestion for a complete group. Use `candidates.ts`, `search.ts` and `verify.ts`. Leave a group unverified if a limit stops the search. No approval action yet. | `plan/search`, `plan/budget`, `cross-order-planner`. Verify every proposed kit across the full interval. Keep fixed assignments. Check that a read writes nothing. | 950 / S |
| I5 | Explain proven deficits and incompatible equipment with `plan/explain.ts` and the Forecast template. Show a resource, quantity and day only when the evidence supports them. | `cross-order-planner`: five cables fit, four prove one missing. Do not count the same part as a pool shortage too. Keep `not_verified` distinct from `short`. | 850 / 0 |

## J. Approve the exact plan that staff saw

| PR | Complete change | Proof before merge | Limit |
| --- | --- | --- | --- |
| J1 | Give staff a review of the selected group and a way to refresh it before a write. Use `plan/{review,decision,result}.ts`. Show only differences that affect the decision. | `plan/review`, `group-discovery`: a note or an unused alternative changes nothing. A different required part, conflicting hold or new competitor changes the review. No write. | 850 / S |
| J2 | Add approval to the review page. In `plan-approve.ts`, check authority and replay, validate scope, reload the connected group and verify the exact picks. Use G1's write path for all picks or none. | `approval`, `approval-replay`, `plan/approval`. Race a manual reservation and two approvals. Force a late failure. Assert all rows, stock effects and activities. No automatic substitution. | 950 / W |
| J3 | Publish the same approval command and decision evidence through the JSON API. Include examples and the guide. Complete the weekend rehearsal across the scanner, driver and operator views. | `admin-api/contracts`, `approval-replay`, `@rule:warehouse.cross-order-plan` and `@rule:warehouse.weekend-rehearsal`. Test reordered IDs and exact replay after a later return. | 750 / W |

## What must travel with each change

### Facts, failures and operator decisions

| Boundary | Authority and required result | Who acts next |
| --- | --- | --- |
| Form, JSON, QR or token | Validate untrusted input with the declared schema. A reviewed value is an expectation, not a live fact. A missing review is not an undated order. | The caller corrects invalid input. A refused command has no effect. |
| A stale form | Compare intent with the original and live rows. Preserve harmless changes. Show the affected row, the saved facts and the safe proposal. | The operator chooses again. Never put a removed child on a blank peer. |
| A write race | The primary transaction checks the current role scope, feature, revision, slot and relevant claims. Abort the entire write on a failed guard. | Refresh a conflict. Do not convert a database fault into a stale edit. |
| A lost response | A keyed command checks the stored identity under current authority. Distinguish the original effect from the current state. | The caller retries the same key and payload. For a revision-only action, read the current row before another action. |
| A shortage or uncertain search | Keep an existing claim. Do not infer a handover from free stock. Do not infer shortage from a search limit. | Staff can assign part, choose another item explicitly or wait. Show the gap. |
| A return or loss | A valid return can exceed a limit. Show the affected locations. A loss needs a separate current confirmation. | Staff move the returned stock or review the loss. A driver cannot confirm a loss. |
| Exposure of private data | Staff see only authorised orders. Protect names at rest. Do not put a recipient in scanner output, review payloads, logs or tokens. | Recheck permission on POST and replay. Do not show a link that its target refuses. |

Use `STOCK_ITEM_MACHINE` and `STOCK_ALLOCATION_MACHINE` for the valid transitions. Add only events that the slice actually supports. The latter keeps `reserved` and `checked_out` active. `cancelled`, `returned` and `lost` are terminal. A manual hold consumes availability, not custody or order credit. Hold expiry includes the last day. Order windows exclude their end day.

### Evidence and source ownership

- A: move the booking tests and the attendee story with the edit. Keep the capacity, answer and subscription observers on real saves. Add the stock cases of `StockBookingGuards` in G1, not A.
- B to D: carry the role matrix, API examples, browser tests and relevant item, kit, location and link controls. Keep the existing scanner tests on the response that each release serves.
- E to H: introduce the relevant laws of `StockSupplyConservation` with the first dated claims. Introduce `StockAllocations` with G1. Extend the machines and the negative controls as checkout, transfer and loss become possible.
- I and J: extend supply evidence to proposals and approval. Observe `approveStockPlan` against the database. A fabricated success result cannot prove a write. Keep `invalid_plan` distinct from `plan_changed`.
- Each model change includes its registry, guide, observer, negative controls and direct tests. Keep the limits of each claim explicit. See [Model verification](model-verification.md).
- Put each Cucumber scenario and its steps with the first release that can run it. Keep direct tests for every branch. Do not move all of `warehouse-stock.feature` at once.
- Update the operator guide, messages, API examples and preview fixture with the corresponding action. Use the same records for the next stack. Test a new preview and another seed on existing data.
- Do not add effect roots. A owns pure `booking-review.ts` and the listing date rule. D owns `move-receipt.ts`. E owns hold rules and wire schemas. F to J own their pure allocation, forecast and plan rules. Record exact `// effects: pure` changes and imports per PR. Keep database access, clocks and decryption outside those rules.

### Size and release gates

E2, G1, H1 and I4 need a size check **before** a stack starts. For scale, the reference has 4,743 added lines under the two `stock/allocations/` directories alone. The ten `stock/plan/` files add 2,577. Those are raw lines, not estimates for a release.

1. Assemble the smallest runnable vertical diff against its real parent. Measure it before a full port. Include deletions. If a row exceeds its ceiling, narrow the supported operation, not its safety checks.
2. For E2, first try a unit-only cutover that leaves no anonymous reserve command. For G1, omit batch, direct checkout, transfer and API creation. For I4, start with groups with one feasible choice per requirement. Report other cases as unverified.
3. If the smallest safe change still exceeds 999 source lines, stop. Present its measured diff and request an explicit exception or a new design. The size exception for #3442 does not transfer.
4. Never split a guard from the first writer, a return from the first checkout, or a migration from its first consumer. Do not hide half a feature behind a new flag.
5. Before any migration, inventory every database that ran #3442. Use new ordered migration IDs for new releases. Never change the meaning of an applied ID. If a site contains branch data, require a tested forward upgrade from that exact schema before deployment.
6. Test fresh installation, upgrade from the previous release, a restored backup and the next upgrade. Compare row identities, history, keys and private fields. Never reset a database to pass an upgrade test.
7. If a code-only release fails, revert that PR and any dependent changes together. After a new write format reaches a site, stop affected writes and fix forward. Do not deploy a writer that ignores newer claims. Do not use the Warehouse switch as a rollback.

## Procedure for the maintainer

1. Obtain approval for the first stack under the [pull request workflow](pr-workflow.md). Use `a79afacbc` as the stable reference. Keep later fixes in a list against the row they affect.
2. Use `gh stack` for one stack at a time. Target `main` at the bottom. Target the previous branch above it. Never target #3442. Keep three to seven PRs in a stack. Regroup if a row drops out.
3. Start each PR with its failing example on the parent. Port only the necessary changes. Remove the displaced code in the same PR. Keep registry counts and equivalent mutant records with their owner.
4. Run `git fetch origin main`. Run `devenv shell -- deno task diff-code-lines <parent>` and `git diff --shortstat <parent>...HEAD`. Record both source counts, total churn, database calls and the result of the named proof in the PR.
5. Run affected files through `job-submit` where available. Run the relevant features, browser contracts and light gates. Check effects and the contract diff. For model changes, run the model checks and their negative controls. Require hosted coverage and CI on the final head.
6. Review against the [checklist](review-checklist.md). Use focused mutation checks above the bottom. Run the branch mutation gate on the final bottom commit after the parent lands. Check the merged tree before approval.
7. Merge from the bottom. Run `gh stack sync` after each merge. Repeat the parent diff and gates after a rebase. Keep one receipt per row in the PR description: PR link, merge SHA, proof, remaining differences and release decision.
8. At each stop, compare the reference with the result by behaviour, not file equality. Record each difference as delivered, deliberately omitted with a reason, or still due under a named row. Include shared files that appear in several rows.
9. Close #3442 without a merge only after the final reconciliation. Link the replacement PRs and the weekend rehearsal. Do not import `plan.txt`, `reply.txt`, local notes or historical mutation runs as product changes. Close the parent issue only when its full scope is complete.

**Approval requested now:** start A1 to A5 only. The next review decides which B changes earn a separate PR. Approval of A does not authorise a schema change, an API removal or a preview reset.
