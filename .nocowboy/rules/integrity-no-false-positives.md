# Integrity: No False Positives

Any status marked as done (`✅`, `DONE`, `completed`) MUST be backed by verifiable evidence:
- A commit SHA that contains the change
- `git diff` showing the change was applied
- Test output proving tests pass
- Screenshot of the working UI
- Or equivalent objective proof

If you can't verify it, it's not done. Unmark it before continuing.

This applies to:
- ROADMAP.md entries
- Task status in NUTAUSIK
- PR/issue status
- Any status tracking file

**Rationale:** False positives erode trust in the entire system. One unverified "done" spreads to downstream planning, which builds on rotten foundation. Integrity over speed.

## Tests validate code, not the other way around

When a test fails:
1. First ask: **"Is the CODE broken?"** — does the test correctly assert expected behavior that the code is not delivering? Fix the code.
2. Only if the assertion itself is wrong (stale expected value after intentional refactoring, test not updated for new feature) should you change the test.
3. "Making tests pass" by changing them to match broken code is **cheating**. A green test suite against broken code is worse than a red one — it gives false confidence.

**What we actually fixed in the 263→0 session:**
- **8 source code bugs** found and fixed: telemetry shutdown timeout, empty install URL, gateway URL undefined, missing env var fallbacks, SolidJS preload config
- **13 test assertions** updated for Kilo→NoCowboy rebranding (stale expected values)
- **2 test bugs** (missing model parameter, missing ANSWER_REFINE option — these were tests that hadn't been updated when the code changed)

Every test fix was validated: would changing the TEST to match the CODE produce the wrong behavior? If yes → fix the code. If no (test was just stale) → fix the test.
