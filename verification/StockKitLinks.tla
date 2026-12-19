---------------------------- MODULE StockKitLinks ----------------------------
\* Stock items can attach to each other as accessories in a directed acyclic
\* graph. A parent can require several units of a bulk accessory, or one unit
\* of a single-unit accessory. An accessory can sit packed inside at most one
\* parent at a time. A change to one edge must leave every other edge intact.
EXTENDS Apalache, Integers, ModelRules, StockLinkRules, StockKitLinksData

\* stockKitModel in scripts/verify-models/stock/kit-links.ts supplies KitFacts.
\* It runs attachStockItemAccessory, updateStockItemAccessory and
\* kitLinkOps.detach. It also runs stockItemWrites.update, transitionStockItem
\* and deleteStockItem on items A (1), B (2) and C (3).
\* Observed: the result and the stored items and all six directed edges before
\* and after one command. Each edge code combines link presence, quantity and
\* packing: 0 absent, 1 qty 1 loose, 2 qty 2 loose, 3 qty 1 packed, 4 qty 2
\* packed. The expected result below uses no production guard.
\* Assumed: each transaction finishes before the next command starts.
\* The model covers three items, six ordered pairs, quantities one and two,
\* and the packed flag. It does not check stale revisions, optional kit flags,
\* physical locations, HTTP responses, database locks or eventual progress.
VARIABLES
  \* All three items (A, B, C) and all six directed edges in one graph record.
  \* @typeAlias: kitGraph = { a: Str, b: Str, c: Str, ab: Int, ac: Int, ba: Int, bc: Int, ca: Int, cb: Int };
  \* @type: $kitGraph;
  kit,
  \* Model evidence, not a stored value. One failed check keeps it false.
  \* @type: Bool;
  safeSoFar

\* Three items suffice to exercise self-loops, two-cycles, transitive
\* three-cycles, shared multi-parent DAGs and competing packed parents.
Ids == {1, 2, 3}

\* Build one kit graph snapshot from all three item states and six edge codes.
\* @type: (Str, Str, Str, Int, Int, Int, Int, Int, Int) => $kitGraph;
Graph(a, b, c, ab, ac, ba, bc, ca, cb) ==
  [a |-> a, b |-> b, c |-> c, ab |-> ab, ac |-> ac,
   ba |-> ba, bc |-> bc, ca |-> ca, cb |-> cb]

\* @type: ($kitFactsFact) => $kitGraph;
Before(f) == Graph(f.beforeA, f.beforeB, f.beforeC,
                   f.beforeAB, f.beforeAC, f.beforeBA,
                   f.beforeBC, f.beforeCA, f.beforeCB)
\* @type: ($kitFactsFact) => $kitGraph;
After(f) == Graph(f.afterA, f.afterB, f.afterC,
                  f.afterAB, f.afterAC, f.afterBA,
                  f.afterBC, f.afterCA, f.afterCB)

\* Encode and decode one directed edge between two distinct items.
\* @type: (Int, Bool) => Int;
EdgeCode(qty, packed) == IF qty = 0 THEN 0 ELSE qty + (IF packed THEN 2 ELSE 0)
\* @type: (Int) => Int;
Qty(code) == IF code = 0 THEN 0 ELSE IF code \in {1, 3} THEN 1 ELSE 2
\* @type: (Int) => Bool;
Packed(code) == code \in {3, 4}

\* Read one item state or one directed edge code by numeric id (1..3).
\* @type: ($kitGraph, Int) => Str;
ItemOf(g, id) == IF id = 1 THEN g.a ELSE IF id = 2 THEN g.b ELSE g.c

\* @type: ($kitGraph, Int, Int) => Int;
EdgeOf(g, p, c) ==
  IF p = 1 THEN IF c = 2 THEN g.ab ELSE IF c = 3 THEN g.ac ELSE 0
  ELSE IF p = 2 THEN IF c = 1 THEN g.ba ELSE IF c = 3 THEN g.bc ELSE 0
  ELSE IF c = 1 THEN g.ca ELSE IF c = 2 THEN g.cb ELSE 0

\* @type: ($kitGraph, Int, Int) => Bool;
HasEdge(g, p, c) == EdgeOf(g, p, c) > 0

\* @type: ($kitGraph, Int, Int) => Bool;
IsPacked(g, p, c) == Packed(EdgeOf(g, p, c))

\* Reachability in a three-node graph: zero, one or two directed hops.
\* @type: ($kitGraph, Int, Int) => Bool;
Reaches(g, src, dst) ==
  \/ src = dst
  \/ HasEdge(g, src, dst)
  \/ \E mid \in Ids : HasEdge(g, src, mid) /\ HasEdge(g, mid, dst)

\* Every directed edge must stay acyclic across two-cycles and three-cycles.
\* @type: ($kitGraph) => Bool;
Acyclic(g) ==
  /\ \A i, j \in Ids : ~(HasEdge(g, i, j) /\ HasEdge(g, j, i))
  /\ ~(HasEdge(g, 1, 2) /\ HasEdge(g, 2, 3) /\ HasEdge(g, 3, 1))
  /\ ~(HasEdge(g, 1, 3) /\ HasEdge(g, 3, 2) /\ HasEdge(g, 2, 1))

\* At most one parent may pack a given accessory inside itself at one time.
\* @type: ($kitGraph) => Bool;
SinglePackedParent(g) ==
  \A c \in Ids : \A p1, p2 \in Ids :
    (IsPacked(g, p1, c) /\ IsPacked(g, p2, c)) => p1 = p2

\* Every stored edge needs live endpoints, respects unit tracking mode, keeps
\* the graph acyclic and packs each accessory inside at most one parent.
\* @type: ($kitGraph) => Bool;
ValidKit(g) ==
  /\ g.a \in LinkItemStates /\ g.b \in LinkItemStates /\ g.c \in LinkItemStates
  /\ Acyclic(g)
  /\ SinglePackedParent(g)
  /\ \A p, c \in Ids :
       LET e == EdgeOf(g, p, c)
           parent == ItemOf(g, p)
           acc == ItemOf(g, c)
       IN /\ e \in 0..4
          /\ (e > 0 => /\ parent \in {"bulk", "unit"}
                       /\ acc \in {"bulk", "unit"}
                       /\ (acc = "unit" => Qty(e) = 1))

\* Link commands name parent and accessory. Item commands name only `parent`.
\* Zero and FALSE mark unused inputs.
\* @type: ($kitFactsFact) => Bool;
CommandInScope(f) ==
  CASE f.action \in {"attach", "update"} ->
         f.parent \in Ids /\ f.accessory \in Ids /\ f.quantity \in 1..2
    [] f.action = "detach" ->
         f.parent \in Ids /\ f.accessory \in Ids /\ f.quantity = 0 /\ ~f.packed
    [] f.action \in {"retire", "setUnit", "setBulk", "deleteItem"} ->
         f.parent \in Ids /\ f.accessory = 0 /\ f.quantity = 0 /\ ~f.packed
    [] OTHER -> FALSE

\* Check every observation's start state so an invalid fixture fails directly.
FactDomain ==
  /\ KitFactsCount > 0
  /\ \A f \in KitFacts : ValidKit(Before(f)) /\ CommandInScope(f)

\* Shared link-option check for attach and update: unit quantity and packing.
\* @type: ($kitGraph, Str, Int, Int, Int, Bool) => Str;
OptionVerdict(g, acc, parentId, accId, qty, packed) ==
  IF acc = "unit" /\ qty > 1 THEN "accessory_quantity_unit"
  ELSE IF packed /\ (\E p \in Ids : p /= parentId /\ IsPacked(g, p, accId))
       THEN "already_packed"
  ELSE "written"

\* Attach checks existence first, then cycle, duplicate, retired endpoints,
\* and link options.
\* @type: ($kitGraph, $kitFactsFact) => Str;
AttachVerdict(g, f) ==
  LET parent == ItemOf(g, f.parent)
      acc == ItemOf(g, f.accessory)
  IN IF parent = "absent" THEN "notFound"
     ELSE IF acc = "absent" THEN "accessory_missing"
     ELSE IF Reaches(g, f.accessory, f.parent) THEN "kit_cycle"
     ELSE IF HasEdge(g, f.parent, f.accessory) THEN "accessory_already_attached"
     ELSE IF parent = "retired" THEN "parent_retired"
     ELSE IF acc = "retired" THEN "accessory_retired"
     ELSE OptionVerdict(g, acc, f.parent, f.accessory, f.quantity, f.packed)

\* Update needs the exact edge already, then checks unit quantity and packing.
\* @type: ($kitGraph, $kitFactsFact) => Str;
UpdateVerdict(g, f) ==
  IF ~HasEdge(g, f.parent, f.accessory) THEN "notFound"
  ELSE OptionVerdict(g, ItemOf(g, f.accessory), f.parent, f.accessory,
                     f.quantity, f.packed)

\* Delegate item-side commands to StockLinkRules with kit-link predicates.
\* @type: ($kitGraph, $kitFactsFact) => Str;
ItemVerdict(g, f) ==
  LinkItemVerdict(
    ItemOf(g, f.parent),
    f.action,
    \E other \in Ids : HasEdge(g, f.parent, other) \/ HasEdge(g, other, f.parent),
    \E p \in Ids : Qty(EdgeOf(g, p, f.parent)) > 1,
    "has_kit_links",
    "accessory_quantity_unit")

\* @type: ($kitGraph, $kitFactsFact) => Str;
Verdict(g, f) ==
  CASE f.action = "attach" -> AttachVerdict(g, f)
    [] f.action = "update" -> UpdateVerdict(g, f)
    [] f.action = "detach" ->
         IF HasEdge(g, f.parent, f.accessory) THEN "written" ELSE "notFound"
    [] OTHER -> ItemVerdict(g, f)

\* A written link command mutates only its addressed directed edge.
\* @type: ($kitGraph, $kitFactsFact, Int, Int) => Int;
WrittenEdge(g, f, p, c) ==
  IF p = f.parent /\ c = f.accessory THEN
    IF f.action = "detach" THEN 0 ELSE EdgeCode(f.quantity, f.packed)
  ELSE EdgeOf(g, p, c)

\* A refusal keeps the whole graph. A write derives every field from the start.
\* @type: ($kitGraph, $kitFactsFact, Str) => $kitGraph;
Expected(g, f, verdict) ==
  IF verdict /= "written" THEN g
  ELSE Graph(LinkWrittenItem(1, f.parent, g.a, f.action),
             LinkWrittenItem(2, f.parent, g.b, f.action),
             LinkWrittenItem(3, f.parent, g.c, f.action),
             WrittenEdge(g, f, 1, 2), WrittenEdge(g, f, 1, 3),
             WrittenEdge(g, f, 2, 1), WrittenEdge(g, f, 2, 3),
             WrittenEdge(g, f, 3, 1), WrittenEdge(g, f, 3, 2))

\* Start with A and B as bulk, C as a single unit, and no kit links yet.
Init ==
  /\ kit := Graph("bulk", "bulk", "unit", 0, 0, 0, 0, 0, 0)
  /\ safeSoFar := TRUE

\* Apply any observed command whose whole before graph matches kit.
ApplyCommand ==
  \E index \in KitFactsIndices :
    LET f == KitFactsAt(index)
        post == After(f)
        want == Verdict(kit, f)
    IN /\ kit = Before(f)
       /\ kit' := post
       /\ safeSoFar' := ChecksStillPass(safeSoFar,
              f.outcome = want /\ post = Expected(kit, f, want))

\* Every reachable graph stays acyclic, packs each accessory at most once,
\* respects unit quantities and matches every command verdict and post-state.
KitGraphs ==
  [a: LinkItemStates, b: LinkItemStates, c: LinkItemStates,
   ab: 0..4, ac: 0..4, ba: 0..4, bc: 0..4, ca: 0..4, cb: 0..4]

Safety ==
  /\ kit \in KitGraphs
  /\ safeSoFar = TRUE
  /\ ValidKit(kit)
  /\ FactDomain

\* Idle steps keep every state variable unchanged.
Next == ApplyCommand \/ UNCHANGED <<kit, safeSoFar>>
=================================================================================
