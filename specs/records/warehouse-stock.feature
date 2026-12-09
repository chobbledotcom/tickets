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
  Rule: Each status change of a stock item adds a row to its history
    The owner changes an item's status from its page and sees every change
    listed in the History table.

    @case:warehouse.status-moves-record-history
    Scenario: The owner reserves and checks out a stock item
      Given the owner adds stock named "PA Speaker" with SKU "PA-01" to "B1"
      When the owner changes the status of "PA Speaker" with "Reserve"
      And the owner changes the status of "PA Speaker" with "Check out"
      Then "PA Speaker" has status "Checked out" and its history records "Available" to "Reserved" then "Reserved" to "Checked out"
