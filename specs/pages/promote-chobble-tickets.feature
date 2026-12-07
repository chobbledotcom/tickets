@story:pages.promote-chobble-tickets
@owner:pages @risk:low
@actor:organiser @actor:customer
@edition:managed @edition:self-hosted
Feature: Promote Chobble Tickets
  The owner can help more people find Chobble Tickets.

  @rule:pages.public-footer-attribution-is-optional
  @surface:public
  Rule: The owner chooses whether the footer gives credit to Chobble Tickets
    A visitor sees the credit only if the owner chooses to show it.

    @case:promotion.owner-adds-credit
    Scenario: The owner adds credit to the public site
      Given the public site is on
      When the owner ticks Promote Chobble Tickets and saves it
      Then a visitor on the front page sees Powered by Chobble Tickets in the footer
