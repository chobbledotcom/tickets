@story:catalogue.each-listing-type-has-a-guide
@owner:catalogue @risk:low
@actor:editor
@edition:managed @edition:self-hosted
@surface:admin
Feature: Each listing type has a guide
  A guide video uses the real form and public page of one listing type. The
  editor creates one listing of each type, so the guide has the form and the
  public page to show.

  @rule:catalogue.each-listing-type-leaves-its-pages
  Rule: Each listing type leaves a form and a public page for its guide
    The editor chooses the type on the picker, fills the form the site offers,
    and saves. The saved listing then has its own public page. The guide names
    a capture of each page.

    @case:guide-listing-type.one-off-event
    Scenario: The editor adds an event for its guide
      Given Sam is signed in as an editor
      When Sam adds a "one-off-event" listing called Concert for its guide
      Then Concert is one of the things the site sells

    @case:guide-listing-type.weekly-event
    Scenario: The editor adds a weekly class for its guide
      Given Sam is signed in as an editor
      When Sam adds a "weekly-event" listing called Workshop for its guide
      Then Workshop is one of the things the site sells

    @case:guide-listing-type.day-pass
    Scenario: The editor adds a day pass for its guide
      Given Sam is signed in as an editor
      When Sam adds a "day-pass" listing called Pass for its guide
      Then Pass is one of the things the site sells

    @case:guide-listing-type.online-digital
    Scenario: The editor adds a digital product for its guide
      Given Sam is signed in as an editor
      When Sam adds a "online-digital" listing called Ebook for its guide
      Then Ebook is one of the things the site sells

    @case:guide-listing-type.hireable-item
    Scenario: The editor adds a hireable item for its guide
      Given Sam is signed in as an editor
      When Sam adds a "hireable-item" listing called Tent for its guide
      Then Tent is one of the things the site sells

    @case:guide-listing-type.subscription
    Scenario: The editor adds a subscription for its guide
      Given Sam is signed in as an editor
      When Sam adds a "subscription" listing called Club for its guide
      Then Club is one of the things the site sells

    @case:guide-listing-type.donation
    Scenario: The editor adds a donation for its guide
      Given Sam is signed in as an editor
      When Sam adds a "donation" listing called Gift for its guide
      Then Gift is one of the things the site sells
