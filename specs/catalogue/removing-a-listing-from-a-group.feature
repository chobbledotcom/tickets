@story:catalogue.removing-a-listing-from-a-group
@owner:catalogue @risk:low
@actor:organiser
@edition:managed @edition:self-hosted
@surface:admin
Feature: The organiser sets a group's listings on its own page
  An organiser with a group of listings opens the group's page to change its
  members. One checkbox list shows every listing. A listing in the group is
  checked. The organiser clears a member to remove it, or ticks another listing
  to add it, then saves the whole list once. A listing removed this way keeps
  its bookings and its money, and keeps every other group it belongs to.

  @rule:catalogue.group-page-removes-a-listing
  Rule: The group's page saves the checked listings as its members
    The group's page lists every listing with one checkbox each. Members start
    checked and other listings start clear. Saving sets the group to the
    checked listings. A listing taken out this way appears clear, and a listing
    added this way appears checked.

    @case:catalogue.group-page-removes-one-chosen-listing
    Scenario: The organiser removes one listing from the group
      Given the site has a group called "Shows" with "Friday Social" on sale
      And the site has a group called "Shows" with "Saturday Gig" on sale
      When the organiser unchecks "Saturday Gig" on the "Shows" group's page and saves
      Then the organiser is told the listings were saved to the group
      And the "Shows" group's page shows "Saturday Gig" unchecked
      And the "Shows" group's page shows "Friday Social" checked
      And the "Shows" group's page says unchecked listings leave the group

    @case:catalogue.group-page-adds-a-chosen-listing
    Scenario: The organiser adds a listing to the group
      Given the site has a group called "Shows" with "Friday Social" on sale
      And the site has a listing called "Saturday Gig" on sale with no group
      When the organiser checks "Saturday Gig" on the "Shows" group's page and saves
      Then the organiser is told the listings were saved to the group
      And the "Shows" group's page shows "Saturday Gig" checked
      And the "Shows" group's page shows "Friday Social" checked

  @rule:catalogue.group-page-removal-keeps-other-groups
  Rule: A listing removed from one group keeps its other groups
    One listing can sit in several groups. Removing it from one group
    leaves every other group untouched.

    @case:catalogue.group-page-removal-keeps-every-other-group
    Scenario: The organiser removes a listing from one of its two groups
      Given the site has a group called "Early Shows" with "Meet and Greet" on sale
      And the site also has "Meet and Greet" in the "Late Night" group
      When the organiser unchecks "Meet and Greet" on the "Early Shows" group's page and saves
      Then the organiser is told the listings were saved to the group
      And the "Early Shows" group's page shows "Meet and Greet" unchecked
      And the "Late Night" group's page shows "Meet and Greet" checked
