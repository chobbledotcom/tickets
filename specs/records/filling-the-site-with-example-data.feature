@story:records.filling-the-site-with-example-data
@owner:records @risk:low
@actor:organiser
@edition:managed @edition:self-hosted
@surface:admin
Feature: An organiser fills the site with example data
  A new site is easier to learn with something in it. The organiser can
  preview example listings, groups, and reviews, each listing with example
  attendees, and then create them. Everything made this way is stored the same way as a
  real booking, so every page reads it back like real data.

  @rule:records.example-data-reads-like-real-data
  Rule: Example data reads like real data everywhere the organiser looks
    Example attendees are locked away like real ones, and opened again on
    every page that shows them. The dashboard, the listing's own list of
    attendees, and each attendee's record all read back what was made.

    @case:seeds.what-was-made-can-be-read-everywhere
    Scenario: The organiser looks around after asking for example data
      When the organiser previews the example data and creates it
      Then they are told 1 listing, 1 group, 1 review, and 5 customers were created
      And an example listing is on the dashboard
      When the organiser opens an example attendee's record from that listing
      Then the record offers the attendee's example name to edit
