---
description: "Commitment-boundary review: fresh model reads the diff and returns ship / fix-first / rethink"
mode: all
when: "At a deliverable boundary, before marking work done or merging, when you need an independent ship / fix-first / rethink verdict."
---
Run the commitment-boundary review for the current deliverable — once, at the boundary.

Use a **different model** from the one that led the session (the reviewer must be
independent; see review-model-independence). The reviewer did not write the code:
read the diff from scratch.

Ask for exactly one verdict, on its own line:

```
VERDICT: ship        # correct, complete, safe to merge
VERDICT: fix-first   # close, but a specific problem must be fixed first
VERDICT: rethink     # the approach is wrong; do not merge as-is
```

Then a one-line reason citing files/lines.

The deliverable does NOT close without a verdict (`checkCommitmentGate` in
`src/nocowboy/review/commitment.ts`), and only `ship` closes it
(`canCloseDeliverable`). `fix-first` / `rethink` send it back to the worker.
