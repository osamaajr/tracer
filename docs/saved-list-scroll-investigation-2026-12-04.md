# Saved-list scroll investigation — 4 December 2026

## Finding

The Chrome Web Store developer dashboard showed Tracer 0.1.14 as **Published — public** on 4 December. Its source includes the earlier scroll-offset restoration, so the fix was published; the user's installed Chrome version could not be inspected because browser access to Chrome's internal extension settings was blocked.

The published popup opens Saved and starts a background monitoring request. When that request completes, it fetches the list again. Version 0.1.14 replaced **every** row in the scroll container and then reassigned `scrollTop`. That approach can disturb an active browser scroll and also reorder items when a price drop changes the sort order. The previous DOM test checked only the numeric offset, so it missed the full row teardown. This is the strongest code-level explanation for the reported mid-scroll jump; the exact event was not observed in the user's installed popup.

## Change in 0.1.15

Saved-list refreshes keep existing rows and their order while the list remains open. Only rows with changed visible data are replaced; unchanged monitoring timestamps do not rebuild a row. Opening Saved after leaving it still starts at the top. A fresh popup naturally starts at the top. The change does not alter saved-item storage or monitoring decisions.

## Verification

- Added regression checks for unchanged row identity, changed-price row updates, stable order, and scroll position during an asynchronous refresh. The previous implementation would fail the row-identity checks.
- Passed all 372 tests, workspace type checks, lint, workspace builds, the monitoring workflow verification, and the customer release build.
- Confirmed release manifest 0.1.15 and production HTTPS API and dashboard endpoints. The bundle still contains localhost strings in development guards and URL validation; it does not embed the development API or dashboard base URLs or demo price overrides.

The automated DOM harness does not emulate Chrome's pixel-level scroll behavior. A live installed-extension scroll check remains necessary after the Store update reaches the user's Chrome profile.

## Store submission

The 0.1.15 customer ZIP was uploaded to the existing Tracer item with the same permissions as 0.1.14. Google confirmed the submission, and the dashboard showed **Pending review** on 4 December. The submission dialog's automatic-publication option was selected. Version 0.1.14 remains the published package while review is pending.
