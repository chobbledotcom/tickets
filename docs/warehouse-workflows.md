# What warehouse operators can expect

Three warehouse apps answer three questions that also arise on our stock pages. The examples come from the vendors’ operator guides, not from customer interviews. They suggest expectations to test, not an industry standard.

| Operator question | What the other app shows | What to borrow for Warehouse |
| --- | --- | --- |
| Where do I move this item? | [Odoo Barcode: internal transfers](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/barcode/operations/transfers_scratch.html) shows the source and destination together. A worker can enter a product without its barcode. The worker confirms the line before they validate the transfer. | Give the scanner a direct entry point. Keep the current location, the chosen destination and the action visible together. Preserve manual lookup. A scan identifies stock. It does not mean that the stock moved. |
| Is the right stock in the right place? | The [ERPNext Pick List](https://docs.frappe.io/erpnext/pick-list) puts the item, warehouse, quantity and picked quantity on one row. In Scan Mode, submission does not assume that the worker picked the requested quantity. | Keep SKU, location, on-hand quantity and kit readiness visible at the point of choice. Show the quantity a listing needs on its link to the item. Do not treat that number as stock on hand. |
| What happened to this particular item? | [InvenTree stock tracking](https://docs.inventree.org/en/stable/stock/tracking/#stock-item-history) gives each stock item a History panel. With the audit log and history display on, a worker can see the event and its changes there. | Put History on the item, apart from the edit form. A worker who moves a speaker can check its From and To locations without a search through a site-wide log. |

## Where the comparison stops

Odoo validates a transfer document. Our scanner acts on a stock item. ERPNext can fulfil a sales order. Our warehouse can hold an item with no listing at all. InvenTree can install an item inside another item. Our kit links can name the same accessory on more than one kit.

Borrow the way each app puts evidence beside a decision. Do not add transfer documents, pick lists, or new kit rules to copy its screens.

## Questions for a preview session

Give an operator these tasks without menu names or instructions. Note their first choice and the evidence they use to decide that they finished.

- Find a spare speaker by SKU. Show its bin and tell whether its kit is ready.
- With a scanner login and no camera, find the speaker. Identify the destination before you confirm the move.
- With a manager login, verify that move from the speaker record. Name the old and new locations without opening an edit form.

If operators look for an order or mistake a needed quantity for stock on hand, revisit the labels before adding a workflow. The [Warehouse layout plan](warehouse-layout-plan.md) proposes one change to test these expectations.
