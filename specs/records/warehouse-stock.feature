@story:records.warehouse-stock
@owner:records @risk:medium
@actor:organiser
@edition:managed @edition:self-hosted
Feature: The owner keeps stock in the warehouse
  The owner can record stock without a listing. A place that holds stock
  must stay open until the stock leaves.

  Background:
    Given the owner enables "Warehouse"
    And the owner creates a warehouse bin named "B1"

  @rule:warehouse.stock-needs-no-listing
  @surface:admin
  Rule: A stock item needs a location but no listing
    The owner can keep spare stock without creating a listing for it.

    @case:warehouse.stock-with-no-listing
    Scenario: The owner keeps a spare tent in a bin
      When the owner adds stock named "Spare tent" with SKU "tent-01" to "B1"
      Then the stock list shows "Spare tent" with SKU "TENT-01" in "B1"

  @rule:warehouse.stock-blocks-retirement
  @surface:admin
  Rule: A location that holds stock cannot retire
    The owner must move or delete the stock before the location can retire.

    @case:warehouse.retirement-with-stock
    Scenario: The owner tries to retire a bin that holds a tent
      Given the owner adds stock named "Spare tent" with SKU "tent-01" to "B1"
      When the owner tries to retire the location "B1"
      Then the location is still In use and the page says why it cannot retire

  @rule:warehouse.item-status-history
  @surface:admin
  Rule: Overview shows where an item is and how it got there
    The owner sees the item's current location and status. History keeps each
    change, with its old and new values.

    @case:warehouse.status-moves-record-history
    Scenario: The owner reserves a speaker, puts it away and checks it out
      Given the site date is "2026-12-19"
      And the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner creates a warehouse bin named "B2"
      And the owner adds a daily hire listing named "PA Hire"
      And the owner records a daily booking on "PA Hire" for "Alice" on "2026-12-19"
      When the owner reserves "PA-01" for customer "Alice"
      And the owner puts away "PA-01" in "B2" with the warehouse scanner
      And the owner moves "PA-01" on customer "Alice" with "Check out"
      And the owner opens stock item "PA Speaker"
      Then Overview shows "PA Speaker" with SKU "PA-01" in "B2" as "Checked out"
      And History shows these changes, newest first:
        | Status changed | Reserved  | Checked out |
        | Moved          | B1        | B2          |
        | Status changed | Available | Reserved    |
        | Added          | —         | B1          |

  @rule:warehouse.item-kit-accessories
  @surface:admin
  Rule: One accessory can belong to more than one kit without loops
    The owner attaches an accessory to multiple items, sees both sides on each
    item's page, and cannot retire an item while kit links remain.

    @case:warehouse.shared-accessory-across-kits
    Scenario: The owner shares an accessory between two items and cannot retire either while linked
      Given the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner adds stock named "Backup Amp" with SKU "AMP-01" to "B1"
      And the owner adds stock named "XLR Cable" with SKU "CBL-01" to "B1"
      When the owner attaches "XLR Cable" to "PA Speaker"
      Then "XLR Cable" lists these parent items:
        | PA Speaker |
      When the owner attaches "XLR Cable" to "Backup Amp"
      Then "XLR Cable" lists these parent items:
        | PA Speaker |
        | Backup Amp |
      When the owner changes the status of "PA Speaker" with "Retire"
      Then the item cannot retire while kit links remain

  @rule:warehouse.item-listing-links
  @surface:admin
  Rule: One stock item can link to more than one listing with its own quantity
    The owner links a stock item to multiple listings with different needed
    quantities, sees those listings on the stock list, and cannot delete a
    listing while stock is linked to it.

    @case:warehouse.shared-stock-across-listings
    Scenario: The owner links one bulk stock item to two listings with different quantities
      Given the owner adds a listing named "Weekend Camp"
      And the owner adds a listing named "Festival Hire"
      And the owner adds bulk stock named "XLR Cables" with SKU "CBL-01" and quantity "12" to "B1"
      When the owner links "XLR Cables" to listing "Weekend Camp" with needed quantity "2"
      And the owner links "XLR Cables" to listing "Festival Hire" with needed quantity "4"
      Then the stock list shows "XLR Cables" linked to "Weekend Camp, Festival Hire"
      And "Weekend Camp" cannot be deleted while stock is linked to it

  @rule:warehouse.notes-match-api
  @surface:admin
  Rule: The warehouse and the admin API share private notes
    A note added from either place appears in both places.

    Scenario Outline: The owner and another system read the same notes
      Given the owner adds stock named "Spare tent" with SKU "tent-01" to "B1"
      And the owner makes a key called Warehouse
      When the owner opens "<record>" from the warehouse "<list>" list
      And the owner adds a warehouse note "Counted on Monday."
      Then Warehouse reads "Counted on Monday." on the same warehouse record
      When Warehouse adds a note "Ready for collection." to the same warehouse record
      Then the owner's warehouse record shows "Ready for collection."

      Examples:
        | case_id                         | record     | list      |
        | warehouse.item-notes-match-api  | Spare tent | items     |
        | warehouse.place-notes-match-api | B1         | locations |

  @rule:warehouse.kit-readiness-setting
  @surface:admin
  Rule: A reserved accessory blocks a kit until the warehouse setting allows it
    The owner sees a kit marked Not ready when a required accessory is
    Reserved, and Ready once Warehouse settings count reserved items as ready.

    @case:warehouse.reserved-setting-changes-kit-readiness
    Scenario: The owner lets reserved stock count as ready for a kit
      Given the site date is "2026-12-19"
      And the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner adds stock named "Vocal Mic" with SKU "MIC-01" to "B1"
      And the owner attaches "Vocal Mic" as required to "PA Speaker"
      And the owner adds a daily hire listing named "Mic Hire"
      And the owner records a daily booking on "Mic Hire" for "Alice" on "2026-12-19"
      And the owner reserves "MIC-01" for customer "Alice"
      When the owner filters the stock list by kit state "Not ready"
      Then the filtered stock list shows "PA Speaker"
      When the owner turns on reserved items counting as ready in Warehouse settings
      And the owner filters the stock list by kit state "Ready"
      Then the filtered stock list shows "PA Speaker"

  @rule:warehouse.location-capacity-meter
  @surface:admin
  Rule: A location shows its live weight usage against its limit
    The owner sets a weight limit on a bin and sees when the stock inside goes
    over the limit.

    @case:warehouse.bin-over-weight-limit
    Scenario: The owner sees a bin go over its weight limit
      Given the owner creates a warehouse bin named "B2" with weight limit "5000" grams
      When the owner adds stock named "Heavy Amp" with SKU "AMP-1" weighing "6000" grams to "B2"
      Then the locations list shows "B2" with "6 kg of 5 kg (120%)" and "Over limit"

  @rule:warehouse.weekend-pool-allocations
  @surface:admin
  Rule: One pooled item can serve adjacent weekend orders without overlap
    The owner groups identical stock into a pool, links the pool to a daily
    listing, checks the future-day forecast, reserves one unit across adjacent
    days, and moves each order through Check out and Return in turn.

    @case:warehouse.weekend-preassignment-and-forecast
    Scenario: The owner plans Saturday and Sunday bookings for one pooled tent
      Given the owner creates a stock pool named "Bell Tents"
      And the owner adds stock named "Tent one" with SKU "TENT-01" to "B1" in pool "Bell Tents"
      And the owner adds a daily hire listing named "Bell Tent Hire"
      And the owner links pool "Bell Tents" to listing "Bell Tent Hire" with needed quantity "1"
      And the owner records a daily booking on "Bell Tent Hire" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "Bell Tent Hire" for "Dave" on "2026-12-20"
      When the owner reserves "TENT-01" for customer "Alice"
      And the owner reserves "TENT-01" for customer "Dave"
      Then the stock forecast from "2026-12-19" to "2026-12-20" shows "Bell Tents" as "Enough for demand" on both days
      When the owner moves "TENT-01" on customer "Alice" with "Check out"
      And the owner moves "TENT-01" on customer "Alice" with "Return"
      And the owner opens stock item "Tent one"
      Then Overview shows "Tent one" with SKU "TENT-01" in "B1" as "Reserved"
      When the owner moves "TENT-01" on customer "Dave" with "Check out"
      And the owner moves "TENT-01" on customer "Dave" with "Return"
      And the owner opens stock item "Tent one"
      Then Overview shows "Tent one" with SKU "TENT-01" in "B1" as "Available"

  @rule:warehouse.manual-hold-transfer
  @surface:admin
  Rule: A hold keeps a named quantity for one person through its last day
    Staff can assign the rest of a batch. A transfer replaces only the chosen
    hold with a reservation for the order. If a kit lacks a required part, the
    hold stays in place. A cancellation does not put a hold back.

    @case:warehouse.transfer-manual-hold-to-order
    Scenario: The owner transfers a manually held speaker and its cable to Alice
      Given the site date is "2026-12-17"
      And the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner adds stock named "Power Cable" with SKU "CBL-01" to "B1"
      And the owner attaches "Power Cable" as required to "PA Speaker"
      And the owner holds 1 of "PA Speaker" for "Alice" through "2026-12-19"
      And the owner changes the status of "Power Cable" with "Report as missing"
      And the owner adds a daily hire listing named "PA Hire"
      And the owner records a daily booking on "PA Hire" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "PA Hire" for "Dave" on "2026-12-20"
      Then customer "Alice" cannot ordinarily assign "PA-01"
      When the owner tries to transfer the hold for "Alice" on "PA-01" to customer "Alice"
      Then the transfer is refused for "CBL-01" and "PA Speaker" stays held for "Alice"
      When the owner changes the status of "Power Cable" with "Check in"
      And the owner transfers the hold for "Alice" on "PA-01" to customer "Alice"
      And the owner moves "PA-01" on customer "Alice" with "Cancel"
      And the owner opens stock item "PA Speaker"
      Then Overview shows "PA Speaker" with SKU "PA-01" in "B1" as "Available"
      When the owner moves "CBL-01" on customer "Alice" with "Cancel"
      And the owner holds 1 of "PA Speaker" for "Alice" through "2026-12-19"
      And the owner transfers the hold for "Alice" on "PA-01" to customer "Alice"
      And the owner reserves "PA-01" for customer "Dave"
      And the owner moves "PA-01" on customer "Alice" with "Cancel"
      And the owner opens stock item "PA Speaker"
      Then Overview shows "PA Speaker" with SKU "PA-01" in "B1" as "Reserved"

    @case:warehouse.two-cable-holds
    Scenario: The owner transfers Alice's two cables to Carol's order and Bob's hold ends during the hire
      Given the site date is "2026-12-19"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-01" and quantity "5" to "B1"
      And the owner holds 1 of "Power Cables" for "Bob" through "2026-12-19"
      And the owner holds 2 of "Power Cables" for "Alice" through "2026-12-20"
      And the owner adds a "2"-day hire listing named "Cable Hire"
      And the owner links "Power Cables" to listing "Cable Hire" with needed quantity "3"
      And the owner records a daily booking on "Cable Hire" for "Carol" on "2026-12-19"
      Then "Power Cables" shows 3 held and 2 free today
      And the stock picker for customer "Carol" offers "CBL-01"
      When the owner transfers the hold for "Alice" on "CBL-01" to customer "Carol"
      Then "Power Cables" shows 1 held and 2 free today
      When the site date becomes "2026-12-20"
      Then "Power Cables" shows 0 held and 3 free today
      And customer "Carol" has exactly "2" of "CBL-01" assigned
      When the site date becomes "2026-12-21"
      Then "Power Cables" shows 0 held and 5 free today

  @rule:warehouse.custody-calendar-alignment
  @surface:admin
  Rule: Physical custody and the calendar stay aligned across adjacent days
    Early checkouts test the gap from today until the booked start, and early
    or late loans update both the stock picker and the forecast.

    @case:warehouse.early-handover-refused-for-reserved-day
    Scenario: On Thursday, the owner cannot hand Saturday's speaker to Alice while Bob has Friday reserved
      Given the site date is "2026-12-17"
      And the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner adds a daily hire listing named "PA Hire"
      And the owner links "PA Speaker" to listing "PA Hire" with needed quantity "1"
      And the owner records a daily booking on "PA Hire" for "Bob" on "2026-12-18"
      And the owner records a daily booking on "PA Hire" for "Alice" on "2026-12-19"
      And the owner reserves "PA-01" for customer "Bob"
      And the owner reserves "PA-01" for customer "Alice"
      When the owner checks why "PA-01" cannot leave with "Alice"
      Then the page shows conflict day "2026-12-18" and "PA Speaker" stays "Reserved"

    @case:warehouse.early-and-late-loans-update-forecast-and-stock
    Scenario: An early checkout blocks Friday, and a late return updates Forecast and Stock
      Given the site date is "2026-12-17"
      And the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner adds a daily hire listing named "PA Hire"
      And the owner links "PA Speaker" to listing "PA Hire" with needed quantity "1"
      And the owner records a daily booking on "PA Hire" for "Bob" on "2026-12-18"
      And the owner records a daily booking on "PA Hire" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "PA Hire" for "Carol" on "2026-12-20"
      When the owner checks out "PA-01" now for customer "Alice"
      Then the stock picker for customer "Bob" does not offer "PA-01"
      And the stock forecast on "2026-12-18" shows "PA Speaker" as "Short by 1"
      And the stock forecast on "2026-12-19" shows "PA Speaker" as "Enough for demand"
      When the site date becomes "2026-12-20"
      Then the stock picker for customer "Carol" does not offer "PA-01"
      And the stock forecast on "2026-12-20" shows "PA Speaker" as "Short by 1"
      When the owner moves "PA-01" on customer "Alice" with "Return"
      Then the stock picker for customer "Carol" offers "PA-01"
      And the stock forecast on "2026-12-20" shows "PA Speaker" as "Enough for demand"

  @rule:warehouse.cross-order-plan
  @surface:admin
  Rule: The forecast proposes feasible kit assignments across competing orders
    When competing orders share a pool and a scarce accessory across single or
    multi-day hires, Forecast proposes a feasible assignment without modifying
    orders until approval, proves real shortages, and refuses stale approvals.

    @case:warehouse.saturday-plan-includes-monday
    Scenario: The owner approves three orders from Saturday because Sunday connects them
      Given the site date is "2026-12-17"
      And the owner creates a stock pool named "Tents"
      And the owner adds stock named "Tent A" with SKU "TENT-A" to "B1" in pool "Tents"
      And the owner adds stock named "Tent B" with SKU "TENT-B" to "B1" in pool "Tents"
      And the owner adds a "2"-day hire listing named "Two days"
      And the owner adds a daily hire listing named "One day"
      And the owner links pool "Tents" to listing "Two days" with needed quantity "1"
      And the owner links pool "Tents" to listing "One day" with needed quantity "1"
      And the owner records a daily booking on "Two days" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "Two days" for "Bob" on "2026-12-20"
      And the owner records a daily booking on "One day" for "Carol" on "2026-12-21"
      When the owner opens the suggested stock plan on "2026-12-19"
      Then the plan includes "Alice", "Bob" and "Carol"
      When the owner submits the previously opened stock plan approval
      Then "Alice", "Bob" and "Carol" each have one reservation from "Tents"

    @case:warehouse.cross-order-five-cable-plan-and-drift
    Scenario: Five cables allow a suggested plan across competing speakers, and breaking B before approval reserves neither
      Given the site date is "2026-12-17"
      And the owner creates a stock pool named "Speakers"
      And the owner adds stock named "Speaker A" with SKU "SPK-A" to "B1" in pool "Speakers"
      And the owner adds stock named "Speaker B" with SKU "SPK-B" to "B1" in pool "Speakers"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-01" and quantity "5" to "B1"
      And the owner attaches "Power Cables" with quantity "2" as required to "Speaker A"
      And the owner attaches "Power Cables" with quantity "3" as required to "Speaker B"
      And the owner adds a "2"-day hire listing named "Any Speaker"
      And the owner adds a daily hire listing named "Speaker A Only"
      And the owner links pool "Speakers" to listing "Any Speaker" with needed quantity "1"
      And the owner links "Speaker A" to listing "Speaker A Only" with needed quantity "1"
      And the owner records a daily booking on "Any Speaker" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "Speaker A Only" for "Bob" on "2026-12-20"
      When the owner opens the suggested stock plan on "2026-12-19"
      Then the suggested plan proposes "SPK-B" for "Alice" and "SPK-A" for "Bob"
      And neither "Alice" nor "Bob" has assigned stock yet
      When the owner changes the status of "Speaker B" with "Report as damaged"
      And the owner submits the previously opened stock plan approval
      Then the stale plan approval is refused and neither "Alice" nor "Bob" has assigned stock

    @case:warehouse.cross-order-four-cable-shortage
    Scenario: Four cables prove a shortage of one cable across competing speaker kits
      Given the site date is "2026-12-17"
      And the owner creates a stock pool named "Speakers"
      And the owner adds stock named "Speaker A" with SKU "SPK-A" to "B1" in pool "Speakers"
      And the owner adds stock named "Speaker B" with SKU "SPK-B" to "B1" in pool "Speakers"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-01" and quantity "4" to "B1"
      And the owner attaches "Power Cables" with quantity "2" as required to "Speaker A"
      And the owner attaches "Power Cables" with quantity "3" as required to "Speaker B"
      And the owner adds a daily hire listing named "Any Speaker"
      And the owner adds a daily hire listing named "Speaker A Only"
      And the owner links pool "Speakers" to listing "Any Speaker" with needed quantity "1"
      And the owner links "Speaker A" to listing "Speaker A Only" with needed quantity "1"
      And the owner records a daily booking on "Any Speaker" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "Speaker A Only" for "Bob" on "2026-12-19"
      Then the stock forecast on "2026-12-19" shows "CBL-01 — Power Cables" as "Short by 1"

  @rule:warehouse.reviewed-commands
  @surface:admin
  Rule: Commands check the dates and quantities that staff reviewed
    A stock assignment form refuses to reserve a booking whose dates shifted
    after the tab opened, deduplicates accidental retries of the same form, and
    concurrent booking quantity edits show the current value while keeping the
    proposed change even with Warehouse disabled.

    @case:warehouse.stale-allocation-and-duplicate-submit
    Scenario: A moved booking blocks an old Stock form, and submitting two cables twice assigns two
      Given the site date is "2026-12-17"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-01" and quantity "6" to "B1"
      And the owner adds a daily hire listing named "Cable Hire"
      And the owner records a daily booking on "Cable Hire" for "Alice" on "2026-12-19"
      When the owner opens customer "Alice" Stock tab and keeps the assignment form
      And another staff member moves customer "Alice" to "2026-12-20"
      And the owner submits the held assignment form for "2" of "CBL-01"
      Then the stale assignment is refused showing "Saturday 19 December 2026" and "Sunday 20 December 2026" with quantity "2" kept and no stock assigned
      When the owner submits the reviewed assignment form for "2" of "CBL-01" twice
      Then customer "Alice" has exactly "2" of "CBL-01" assigned

    @case:warehouse.concurrent-edit-with-warehouse-off
    Scenario: With Warehouse off, a second staff quantity edit sees the current value and keeps its proposal
      Given the owner removes empty warehouse bin "B1" and disables "Warehouse"
      And the owner adds a daily hire listing named "Marquee Hire"
      And the owner records a daily booking on "Marquee Hire" for "Alice" on "2026-12-19"
      When the owner opens customer "Alice" Edit tab and keeps the edit form
      And another staff member changes customer "Alice" quantity to "2"
      And the owner submits the held edit form changing quantity to "3"
      Then the stale edit is refused showing current quantity "2" and retaining proposed quantity "3"
      When the owner saves the reviewed edit form
      Then customer "Alice" has quantity "3" on the Edit tab

  @rule:warehouse.returns-loss-switch
  @surface:admin
  Rule: Returns flag bin overloads, loss impact starts from today, and Warehouse disables after the last return
    Returns record stock in its named bin and flag overloads with a move action,
    marking a batch lost separates past unresolved reservations from upcoming
    deficits, and Warehouse can be disabled once no active assignments remain.

    @case:warehouse.return-overload-with-move-action
    Scenario: Returning three cables to a two-cable bin shows five on hand, over limit, and a move action
      Given the site date is "2026-12-16"
      And the owner creates a warehouse bin named "SMALL" with weight limit "2000" grams
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-5" quantity "5" and weight "1000" grams to "B1"
      And the owner adds a daily hire listing named "Cable Hire"
      And the owner records a daily booking on "Cable Hire" for "Alice" on "2026-12-18"
      And the owner checks out "3" of "CBL-5" now for customer "Alice"
      When the owner moves stock item "Power Cables" to bin "SMALL"
      And the owner moves "CBL-5" on customer "Alice" with "Return"
      Then warehouse bin "SMALL" shows "5 total" as "Over limit" with a "Move stock" action

    @case:warehouse.mark-lost-separates-past-from-upcoming
    Scenario: Marking a batch lost with one past and one future reservation shows only the future deficit as upcoming
      Given the site date is "2026-12-16"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-LOSS" and quantity "5" to "B1"
      And the owner adds a daily hire listing named "Cable Hire"
      And the owner records a daily booking on "Cable Hire" for "Alice" on "2026-12-16"
      And the owner records a daily booking on "Cable Hire" for "Bob" on "2026-12-14"
      And the owner records a daily booking on "Cable Hire" for "Carol" on "2026-12-19"
      And the owner checks out "3" of "CBL-LOSS" now for customer "Alice"
      And the owner reserves "5" of "CBL-LOSS" for customer "Bob"
      And the owner reserves "4" of "CBL-LOSS" for customer "Carol"
      When the owner opens mark lost for "CBL-LOSS" on customer "Alice"
      Then the mark-lost preview lists "Carol" under upcoming shortages and "Bob" under past unresolved reservations
      When the owner confirms marking the stock lost
      Then the page warns of an upcoming shortage of "2" on "CBL-LOSS"

    @case:warehouse.disable-before-and-after-last-return
    Scenario: Warehouse stays locked while stock is assigned and disables after the last return
      Given the site date is "2026-12-16"
      And the owner adds stock named "Marquee Tent" with SKU "TENT-SW" to "B1"
      And the owner adds a daily hire listing named "Tent Hire"
      And the owner records a daily booking on "Tent Hire" for "Alice" on "2026-12-19"
      And the owner checks out "TENT-SW" now for customer "Alice"
      Then the Warehouse feature page blocks disabling and lists customer "Alice"
      When the owner moves "TENT-SW" on customer "Alice" with "Return"
      And the owner disables "Warehouse" on its feature page
      Then the "Warehouse" feature is disabled and hidden from the admin menu

  @rule:warehouse.scanner-move-receipts
  @surface:admin
  Rule: Retrying a scanner move shows the original receipt even after a later move
    A keyed scanner move stores its moved accessories, partial counts, and
    reasons for accessories left in place so retries show what originally
    happened alongside where the item sits now.

    @case:warehouse.scanner-move-retry-preserves-receipt
    Scenario: Retrying an interrupted kit move preserves partial counts and skip reasons after a later move
      Given the site date is "2026-12-16"
      And the owner creates a warehouse bin named "B2"
      And the owner creates a warehouse bin named "B3"
      And the owner adds stock named "PA Speaker" with SKU "SPK-MV" to "B1"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-MV" and quantity "5" to "B1"
      And the owner adds stock named "Radio Mic" with SKU "MIC-MV" to "B1"
      And the owner attaches "Power Cables" with quantity "5" as required to "PA Speaker"
      And the owner attaches "Radio Mic" as required to "PA Speaker"
      And the owner adds a daily hire listing named "PA Hire"
      And the owner records a daily booking on "PA Hire" for "Alice" on "2026-12-19"
      And the owner checks out "3" of "CBL-MV" now for customer "Alice"
      And the owner checks out "MIC-MV" now for customer "Alice"
      When the owner starts a scanner putaway of "SPK-MV" with accessories to "B2" and loses the reply
      And the owner puts away "SPK-MV" in "B3" with the warehouse scanner
      And the owner retries the interrupted scanner putaway
      Then the replayed scanner receipt shows destination "B2", "2" moved with "3" out for "CBL-MV", "MIC-MV" left in place as "None on hand.", and current location "B3"

  @rule:warehouse.weekend-rehearsal
  @surface:admin
  Rule: Two weekend hires share a kit across early handover, late return, damage, shortage recovery, and scanner retry
    One connected weekend rehearsal checks that early handover refusal, overdue
    custody, damaged accessory recovery, shortage resolution, partial batch
    putaway, and scanner replay receipts agree at every handoff.

    @case:warehouse.weekend-rehearsal-handoffs
    Scenario: Two weekend hires share a kit through early refusal, late return, damaged mic, swap, and scanner receipt recovery
      Given the site date is "2026-12-17"
      And the owner creates a warehouse bin named "B2"
      And the owner creates a warehouse bin named "B3"
      And the owner creates a warehouse bin named "REPAIR"
      And the owner creates a stock pool named "Speakers"
      And the owner adds stock named "Speaker A" with SKU "SPK-A" to "B1" in pool "Speakers"
      And the owner adds stock named "Speaker B" with SKU "SPK-B" to "B1" in pool "Speakers"
      And the owner changes the status of "Speaker B" with "Start maintenance"
      And the owner adds bulk stock named "Power Cables" with SKU "CBL-W" and quantity "5" to "B1"
      And the owner adds stock named "Radio Mic" with SKU "MIC-W" to "B1"
      And the owner attaches "Power Cables" with quantity "2" as required to "Speaker A"
      And the owner attaches "Power Cables" with quantity "2" as required to "Speaker B"
      And the owner attaches "Radio Mic" as required to "Speaker A"
      And the owner adds a daily hire listing named "Weekend PA"
      And the owner links pool "Speakers" to listing "Weekend PA" with needed quantity "1"
      And the owner records a daily booking on "Weekend PA" for "Alice" on "2026-12-19"
      And the owner records a daily booking on "Weekend PA" for "Bob" on "2026-12-20"
      And the owner reserves "SPK-A" for customer "Alice"
      And the owner reserves "SPK-A" for customer "Bob"
      When the owner checks why "SPK-A" cannot leave with "Bob"
      Then the page shows conflict day "2026-12-19" and "Speaker A" stays "Reserved"
      When the site date becomes "2026-12-19"
      Then the handover for "Alice" shows "Ready to collect"
      When the owner moves "SPK-A" on customer "Alice" with "Check out"
      Then the handover for "Alice" shows "Partly checked out"
      When the owner moves "CBL-W" on customer "Alice" with "Check out"
      And the owner moves "MIC-W" on customer "Alice" with "Check out"
      And the site date becomes "2026-12-20"
      Then the stock picker for customer "Bob" does not offer "SPK-A"
      And the stock forecast on "2026-12-20" shows "Speakers" as "Short by 1"
      When the owner moves "SPK-A" on customer "Alice" with "Return"
      And the owner moves "CBL-W" on customer "Alice" with "Return"
      And the owner moves "MIC-W" on customer "Alice" with "Return"
      And the owner changes the status of "Radio Mic" with "Report as damaged"
      And the owner moves stock item "Radio Mic" to bin "REPAIR"
      And the owner changes the status of "Speaker B" with "Finish maintenance"
      And the owner moves "SPK-A" on customer "Bob" with "Cancel"
      And the owner checks out "SPK-B" now for customer "Bob"
      Then the stock forecast on "2026-12-20" shows "Speakers" as "Enough for demand"
      When the owner opens stock item "Speaker B"
      Then Overview shows "Speaker B" with SKU "SPK-B" in "B1" as "Checked out"
      When the owner starts a scanner putaway of "SPK-A" with accessories to "B2" and loses the reply
      And the owner puts away "SPK-A" in "B3" with the warehouse scanner
      And the owner retries the interrupted scanner putaway
      Then the replayed scanner receipt shows destination "B2", "3" moved with "2" out for "CBL-W", "MIC-W" left in place as "Stored at another location.", and current location "B3"
      When the owner opens stock item "Speaker A"
      Then Overview shows "Speaker A" with SKU "SPK-A" in "B3" as "Available"
