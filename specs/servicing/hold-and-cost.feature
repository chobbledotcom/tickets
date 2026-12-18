@story:servicing.hold-and-cost
@owner:servicing @risk:medium
@actor:organiser
@edition:managed @edition:self-hosted
Feature: An organiser holds and costs a service event
  The organiser can set places aside for work without a customer ticket.
  A service event can also record a cost when the work needs no places.

  @rule:servicing.hold-is-visible-and-private
  Rule: A service hold appears to the organiser but not to the customer
    The hold reserves capacity and never becomes a public listing or ticket.

    @case:servicing.hold-on-dashboard
    Scenario: The organiser creates a private studio floor hold
      Given Ceramics Studio Sessions is available for service work
      When the organiser creates a two-day Studio floor treatment hold for four places
      Then the admin dashboard shows the Studio floor treatment hold
      And the studio has twelve of its sixteen places free on both days
      And the public site does not show Studio floor treatment

  @rule:servicing.hold-can-be-duplicated
  Rule: A duplicated hold is an independent copy
    Duplicating a service event creates a second event with the same bookings.

    @case:servicing.duplicate-hold
    Scenario: The organiser duplicates an annual inspection
      Given an organiser has created an Annual Inspection hold on Annual Room
      When the organiser duplicates the service event
      Then the dashboard shows two Annual Inspection holds for one place each on Annual Room on 1 July 2099

  @rule:servicing.hold-can-be-deleted
  Rule: Deleting a hold frees the reserved capacity
    Customers can book the places again.

    @case:servicing.delete-hold
    Scenario: The organiser deletes a Boiler Service hold
      Given an organiser has created a Boiler Service hold on Room A
      When the organiser deletes the service event
      Then the admin dashboard no longer shows Boiler Service
      And the held listing has its full capacity restored

  @rule:servicing.replace-saved-holds
  Rule: An older draft cannot replace a newer hold without the organiser's consent
    The organiser can compare the draft with the saved hold before they choose.

    @case:servicing.release-from-older-tab
    Scenario: The organiser tries to release a hold that changed in another tab
      Given an organiser has created an Annual Inspection hold on Annual Room
      And the organiser increases the hold to two places in a second tab
      When the organiser tries to release the hold in the first tab
      Then the two places stay held and the organiser must choose whether to replace the saved event
      When the organiser confirms that the draft replaces the saved event
      Then Annual Inspection holds no places

  @rule:servicing.hold-can-be-costed
  Rule: The organiser chooses where to charge a cost
    Even with only one held listing, the organiser must choose between that
    listing and Other business cost.

    @case:servicing.no-default-charge
    Scenario: The only held listing is not the default
      Given an organiser has created a Boiler Service hold on Room A
      When the organiser opens Money out for Boiler Service
      Then Charge to requires a choice between Room A and Other business cost

    @case:servicing.record-cost
    Scenario: The organiser records a cost for a Boiler Service
      Given an organiser has created a Boiler Service hold on Room A
      When the organiser charges £90 to Room A for Boiler Service
      Then the service event page shows the recorded cost

    @case:servicing.standard-hold-cost-date
    Scenario: The job date applies to a cost on a standard listing
      Given the organiser schedules Boiler Service for 1 July 2099 on standard listing Room A
      When the organiser charges £90 to Room A for Boiler Service
      Then Money shows the Room A cost on 1 July 2099

    @case:servicing.edit-after-release
    Scenario: A correction still belongs to Room A after the organiser releases the hold
      Given an organiser has created a Boiler Service hold on Room A
      And the organiser charges £90 to Room A for Boiler Service
      When the organiser releases the Room A hold
      And the organiser changes the cost to £75
      Then the held listing has its full capacity restored
      And Money shows a cost of £75 for Room A

  @rule:servicing.permanent-reversal
  Rule: A reversed cost stays at zero
    To change where a cost belongs, reverse it and record a new cost.

    @case:servicing.cannot-revive-cost
    Scenario: An old tab cannot bring a reversed cost back
      Given an organiser has created a Boiler Service hold on Room A
      And the organiser charges £90 to Room A for Boiler Service
      When the organiser confirms the reversal of the Room A cost in a second tab
      And the organiser tries to change the amount in the first tab
      Then the site tells the organiser to record a new cost instead
      And the Room A cost stays at £0 with no option to change it

    @case:servicing.replace-cost
    Scenario: The organiser moves a cost from Room A to Other business cost
      Given an organiser has created a Boiler Service hold on Room A
      And the organiser charges £90 to Room A for Boiler Service
      And the organiser confirms the reversal of the Room A cost in a second tab
      When the organiser records the £90 again as Other business cost
      Then the Room A cost stays at £0 with no option to change it
      And Money shows £90 under Other business costs for "Boiler Service"

  @rule:servicing.other-business-cost
  Rule: A service event with no holds charges Other business cost
    The organiser only needs to enter the amount and an optional note.

    @case:servicing.record-other-business-cost
    Scenario: The organiser records a cost for Van MOT
      Given the organiser creates a Van MOT service event with no listing
      When the organiser records £55 for Van MOT without a choice of listing
      Then the service event page shows the other business cost
      And Money shows £55 under Other business costs for "Van MOT"

  @rule:servicing.money-keeps-costs
  Rule: Money keeps the costs of a deleted service event
    The event number identifies the cost after the event page goes away.

    @case:servicing.cost-after-deletion
    Scenario: The organiser deletes Van MOT but keeps the cost
      Given the organiser creates a Van MOT service event with no listing
      And the organiser records £55 for Van MOT without a choice of listing
      When the organiser deletes the service event
      Then Money still shows £55 under the deleted service event number
