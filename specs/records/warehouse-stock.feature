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

  @rule:warehouse.pool-membership
  @surface:admin
  Rule: A pool lists only the items that staff put in it
    Two items can have the same use without sharing a pool.

    @case:warehouse.choose-an-item-pool
    Scenario: The owner puts one of two microphones in a pool
      Given the owner adds stock named "Stage Microphone" with SKU "MIC-01" to "B1"
      And the owner adds stock named "Vocal Microphone" with SKU "MIC-02" to "B1"
      And the owner creates a stock pool named "Stage Microphones"
      And the owner opens "Vocal Microphone" from the warehouse "items" list
      When the owner chooses "Stage Microphones" as the item's pool
      Then the stock pool "Stage Microphones" lists only "Vocal Microphone"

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
    Scenario: The owner puts away a speaker on hold and releases it before check-out
      Given the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner creates a warehouse bin named "B2"
      When the owner places a hold on "PA Speaker" for "Ada"
      Then Overview shows "PA Speaker" with SKU "PA-01" in "B1" as "Reserved"
      When the owner puts away "PA-01" in "B2" with the warehouse scanner
      And the owner releases the hold on "PA Speaker" for "Ada"
      And the owner changes the status of "PA Speaker" with "Check out"
      Then Overview shows "PA Speaker" with SKU "PA-01" in "B2" as "Checked out"
      And History shows these changes, newest first:
        | Status changed | Available | Checked out |
        | Moved          | B1        | B2          |
        | Added          | —         | B1          |

  @rule:warehouse.batch-holds
  @surface:admin
  Rule: A hold sets aside only the chosen quantity of a batch
    More than one group can hold stock from the same batch.

    @case:warehouse.two-groups-share-a-batch
    Scenario: Two groups need cables from the same batch
      Given the owner adds bulk stock named "XLR Cables" with SKU "CBL-01" and quantity "5" to "B1"
      When the owner holds 2 of "XLR Cables" for "Ada"
      And the owner holds 1 of "XLR Cables" for "Ben"
      Then the batch has 5 on hand, 3 held and 2 free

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

  @rule:warehouse.stock-needed-for-bookings
  @surface:admin
  Rule: The Stock tab shows one packing list for each booking
    A hold for someone else does not change how much stock the booking needs.

    @case:warehouse.customer-needs-held-stock
    Scenario: The owner checks what to pack when all the cables are on hold
      Given the site sells a Stage
      And the owner adds bulk stock named "XLR Cables" with SKU "CBL-01" and quantity "5" to "B1"
      And the owner links "XLR Cables" to listing "Stage" with needed quantity "2"
      And the owner holds 5 of "XLR Cables" for "Ben"
      And the batch has 5 on hand, 5 held and 0 free
      And the organiser adds "Alice Hart" as a customer for the Stage
      When the owner opens Stock on the customer record
      Then the "Stage" packing list needs 2 of "XLR Cables" with SKU "CBL-01" and shows 0 free

    @case:warehouse.customer-needs-empty-pool
    Scenario: The owner sees what the booking needs before any microphones arrive
      Given the site sells a Stage
      And the owner creates a stock pool named "Stage Microphones"
      And the owner links this pool to listing "Stage" with needed quantity "2"
      And the organiser adds "Alice Hart" as a customer for the Stage
      When the owner opens Stock on the customer record
      Then the "Stage" booking needs 2 from the "Stage Microphones" pool

  @rule:warehouse.booking-stock-availability
  @surface:admin
  Rule: A booking without dates shows how much stock is free today
    Units on hold for another customer are not free for this booking.

    @case:warehouse.check-partly-held-batch
    Scenario: The owner checks whether enough cables are free for the stage
      Given the site sells a Stage
      And the owner adds bulk stock named "XLR Cables" with SKU "CBL-01" and quantity "5" to "B1"
      And the owner links "XLR Cables" to listing "Stage" with needed quantity "4"
      And the owner holds 3 of "XLR Cables" for "Ben"
      And the organiser adds "Alice Hart" as a customer for the Stage
      When the owner opens Stock on the customer record
      Then 4 of "XLR Cables" are still needed and only 2 are free
      When the owner selects Browse all stock
      Then the "Stage" booking shows 3 held and 2 free today for "XLR Cables"

  @rule:warehouse.reserve-unit
  @surface:admin
  Rule: The owner can reserve a single item for a booking
    A reservation sets that item aside. The owner can cancel it on the same booking.

    @case:warehouse.reserve-and-release-speaker
    Scenario: The owner changes plans and frees the speaker
      Given the site sells a Stage
      And the owner adds stock named "Speaker" with SKU "SPK" to "B1"
      And the owner links "Speaker" to listing "Stage" with needed quantity "1"
      And the organiser adds "Alice Hart" as a customer for the Stage
      And the owner opens Stock on the customer record
      When the owner selects "Reserve" for the speaker
      Then the "Stage" booking has "Speaker" with SKU "SPK" reserved
      When the owner opens "Speaker" from the customer's Overview
      Then the owner can return to the "Stage" booking for "Alice Hart" from Stock reservations
      When the owner selects "Cancel reservation" for the speaker
      Then the "Stage" booking offers "Speaker" with SKU "SPK" again

  @rule:warehouse.return-unit
  @surface:admin
  Rule: Staff return a checked out item to a bin on its booking
    The return frees the item for another booking and records where staff put it.

    @case:warehouse.return-speaker
    Scenario: The speaker comes back to a different bin
      Given the site sells a Stage
      And the owner creates a warehouse bin named "B2"
      And the owner adds stock named "Speaker" with SKU "SPK" to "B1"
      And the owner links "Speaker" to listing "Stage" with needed quantity "1"
      And the organiser adds "Alice Hart" as a customer for the Stage
      And the owner opens Stock on the customer record
      When the owner selects "Reserve" for the speaker
      And the owner selects "Check out" for the speaker
      Then Stock says "Speaker checked out."
      When the owner returns the speaker to bin "B2"
      Then the speaker is back in bin "B2"

  @rule:warehouse.direct-batch-checkout
  @surface:admin
  Rule: Staff can check out part of a batch without a separate reservation
    The whole quantity comes back to the same location as the rest of the batch.

    @case:warehouse.return-two-cables
    Scenario: The owner hands over two cables and puts them back with the other three
      Given the site sells a Stage
      And the owner adds bulk stock named "XLR Cables" with SKU "CBL-01" and quantity "5" to "B1"
      And the owner links "XLR Cables" to listing "Stage" with needed quantity "3"
      And the organiser adds "Alice Hart" as a customer for the Stage
      And the owner opens Stock on the customer record
      When the owner selects "Check out now" for 2 cables
      Then the "Stage" packing list shows 2 of "XLR Cables" with SKU "CBL-01" checked out and 1 still needed
      When the owner selects "Return 2 to B1" for the cables
      Then the "Stage" packing list needs 3 of "XLR Cables" with SKU "CBL-01" and shows 5 free
      When the owner selects Browse all stock
      Then the "Stage" booking shows 0 held and 5 free today for "XLR Cables"

  @rule:warehouse.mark-lost
  @surface:admin
  Rule: Marking stock lost shows upcoming shortages and lowers batch quantity
    Staff review upcoming shortages before confirming that checked-out stock is lost.

    @case:warehouse.mark-lost-batch-warns-shortage
    Scenario: The owner checks out cables and marks them lost with a future reservation
      Given the site sells a Stage by the day
      And the owner adds bulk stock named "XLR Cables" with SKU "CBL-LOSS" and quantity "5" to "B1"
      And the owner links "XLR Cables" to listing "Stage" with needed quantity "3"
      And the organiser books "Alice Hart" on the Stage in 0 days
      And the organiser books "Carol Diaz" on the Stage in 3 days
      And the owner opens Stock for "Carol Diaz"
      When the owner selects "Reserve" for 4 cables
      And the owner opens Stock for "Alice Hart"
      And the owner selects "Check out now" for 3 cables
      And the owner selects "Mark lost" for the cables
      Then the loss preview shows "Carol Diaz" under upcoming shortages
      When the owner confirms marking the stock lost
      Then the Stock tab warns of an upcoming shortage of 2 on "CBL-LOSS"
      And the stock list shows "XLR Cables" with quantity 2

  @rule:warehouse.reserve-batch-with-parts
  @surface:admin
  Rule: The owner can reserve part of a batch with its required parts
    Each item takes its own set of parts. The booking shows what is still needed.

    @case:warehouse.reserve-two-microphones-with-clips
    Scenario: The owner reserves two microphones and then the last one with their clips
      Given the site sells a Stage
      And the owner adds bulk stock named "Microphones" with SKU "MIC" and quantity "5" to "B1"
      And the owner adds bulk stock named "Clips" with SKU "CLIP" and quantity "4" to "B1"
      And the owner attaches "Clips" as required to "Microphones"
      And the owner links "Microphones" to listing "Stage" with needed quantity "3"
      And the organiser adds "Alice Hart" as a customer for the Stage
      And the owner opens Stock on the customer record
      When the owner reserves 2 of "Microphones" with their required parts
      Then the "Stage" booking has 2 of "Microphones" with SKU "MIC" in 1 reservation and still needs 1
      And the "Stage" booking has 2 of "Clips" with SKU "CLIP" in 1 reservation and still needs 1
      When the owner reserves the suggested quantity of "Microphones" with their required parts
      Then the "Stage" booking has 3 of "Microphones" with SKU "MIC" in 2 reservations and still needs 0
      And the "Stage" booking has 3 of "Clips" with SKU "CLIP" in 2 reservations and still needs 0
      And Stock says "All stock reserved."

  @rule:warehouse.manual-hold-transfer
  @surface:admin
  Rule: A booking takes the whole hold and cancellation does not put it back
    The owner checks the name on the hold and the booking before the transfer.
    If the owner cancels the reservation, the stock becomes free again.

    @case:warehouse.transfer-manual-hold-to-order
    Scenario: The owner transfers a held speaker to Alice and then cancels
      Given the site sells a Stage
      And the owner adds stock named "Speaker" with SKU "SPK" to "B1"
      And the owner links "Speaker" to listing "Stage" with needed quantity "1"
      And the owner places a hold on "Speaker" for "Stage crew"
      And the organiser adds "Alice Hart" as a customer for the Stage
      And the owner opens Stock on the customer record
      When the owner reviews the hold for "Stage crew" on SKU "SPK"
      And the owner selects "Transfer hold" for the speaker
      Then the "Stage" booking has "Speaker" with SKU "SPK" reserved
      When the owner selects "Cancel reservation" for the speaker
      Then the "Stage" search offers "Speaker" with SKU "SPK" again

  @rule:warehouse.review-stock-changes
  @surface:admin
  Rule: The owner must confirm a change to the stock that a booking needs
    The owner sees how much stock each booking needs before and after the change.

    @case:warehouse.link-stock-after-booking
    Scenario: The owner adds cables to a listing after a customer books it
      Given the site sells a Stage
      And the owner adds bulk stock named "XLR Cables" with SKU "CBL-01" and quantity "5" to "B1"
      And the organiser adds "Alice Hart" as a customer for the Stage
      When the owner links "XLR Cables" to listing "Stage" with needed quantity "2"
      Then the owner sees that the "Stage" booking will need 2 of "CBL-01 — XLR Cables" instead of 0
      When the owner confirms the stock change
      Then the stock list shows "XLR Cables" linked to "Stage"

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
      Given the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      And the owner adds stock named "Vocal Mic" with SKU "MIC-01" to "B1"
      And the owner attaches "Vocal Mic" as required to "PA Speaker"
      And the owner places a hold on "Vocal Mic" for "Ada"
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
