# Saved-list scroll fix — 28 November 2026

## Cause and change

The Saved screen refreshes its rows after a background monitoring check. It previously recorded `itemsList.scrollTop` before awaiting the refreshed list. If the user kept scrolling while that request was pending, the completed refresh restored the earlier position and appeared to jump upward. Selecting Saved again also cleared the visible list and started from the top.

The popup now retains the visible list when Saved is already selected and reads the current scroll position immediately before replacing the rows. Navigating to Saved from a different screen still starts at the top. The existing request ID check continues to discard stale responses when the user leaves or changes segments.

## Verification

- A regression test holds the monitoring refresh and list response while the simulated user scrolls from position 50 to 173; the final list remains at 173. The earlier post-monitoring scroll test also passes.
- Extension popup tests: 53 passed. Full suite: 370 passed across 23 files.
- Workspace type checks, lint, build, and monitoring verification passed.
- Customer release built with `https://api.tracercart.com` and `https://www.tracercart.com`. Version 0.1.14 uses the same manifest permissions as 0.1.13 and its ZIP contains no localhost API endpoint or demo override.

The customer package is `output/submission-review/tracer-0.1.14-submission.zip` (SHA-256 `bbc910f5f3a346aea355f260a4d2fc2b998a652f8ba894745dda0f3dcb70439b`). The ZIP is intentionally ignored by Git; the source, version, test, and this release record are committed. Chrome Web Store publication requires a separate package upload and review.
