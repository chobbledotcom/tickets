---------------------------- MODULE ModelRules ----------------------------
EXTENDS Apalache, Integers, Sequences

\* Generated *Data.tla modules extend this helper. A verdict states whether an
\* observed step met its law. A later success must not erase an earlier failure.
\* The caller supplies both the observation and the law. This helper has no
\* state and claims no application property.
\* @type: (Bool, Bool) => Bool;
ChecksStillPass(previousChecksPassed, currentCheckPassed) ==
  previousChecksPassed /\ currentCheckPassed
=============================================================================
