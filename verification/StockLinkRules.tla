---------------------------- MODULE StockLinkRules ----------------------------
\* Shared item-endpoint rules for warehouse stock relationship models
\* (StockListingLinks and StockKitLinks). Each model tracks items as bulk,
\* unit, retired or absent, and shares the same item-side verdict and update
\* rules while supplying its own link-side predicates and refusal names.
\* This helper declares no state variables, Init, Next or Safety claim.
EXTENDS Apalache, Integers

\* The four item states tracked by stock relationship models.
LinkItemStates == {"bulk", "unit", "retired", "absent"}

\* Shared verdict for item-side commands (retire, setUnit, setBulk, deleteItem).
\* Any active link blocks retirement with `linkRefusal`. Any multi-unit link
\* blocks switching to unit with `unitRefusal`. Only retired items can delete.
\* @type: (Str, Str, Bool, Bool, Str, Str) => Str;
LinkItemVerdict(item, action, hasLink, hasMultiUnit, linkRefusal, unitRefusal) ==
  IF item = "absent" THEN "notFound"
  ELSE IF action = "retire" /\ item = "retired" THEN "refused"
  ELSE IF action = "retire" /\ hasLink THEN linkRefusal
  ELSE IF action = "setUnit" /\ hasMultiUnit THEN unitRefusal
  ELSE IF action = "deleteItem" /\ item /= "retired" THEN "not_retired"
  ELSE "written"

\* Shared post-state for one item after a written command. Only the addressed
\* item changes, and switching tracking mode never unretires a retired item.
\* @type: (Int, Int, Str, Str) => Str;
LinkWrittenItem(id, target, item, action) ==
  IF id /= target THEN item
  ELSE CASE action = "retire" -> "retired"
         [] action = "deleteItem" -> "absent"
         [] action = "setUnit" /\ item /= "retired" -> "unit"
         [] action = "setBulk" /\ item /= "retired" -> "bulk"
         [] OTHER -> item
=================================================================================
