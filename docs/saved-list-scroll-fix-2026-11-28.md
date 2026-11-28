# Saved-list scroll fix — 28 November 2026

## Cause and change

The Saved screen refreshes its rows after a background monitoring check. It previously recorded `itemsList.scrollTop` before awaiting the refreshed list. If the user kept scrolling while that request was pending, the completed refresh restored the earlier position and appeared to jump upward. Selecting Saved again also cleared the visible list and started from the top.

The popup now retains the visible list when Saved is already selected and reads the current scroll position immediately before replacing the rows. Navigating to Saved from a different screen explicitly starts at the top; reopening the popup creates a new list at its initial position. The existing request ID check continues to discard stale responses when the user leaves or changes segments.

## Verification

- A regression test holds the monitoring refresh and list response while the simulated user scrolls from position 50 to 173; the final list remains at 173. Another test checks that leaving Saved for Protected and returning starts at position 0. The earlier post-monitoring scroll test also passes.
- Extension popup tests: 54 passed. Full suite: 371 passed across 23 files.
- Workspace type checks, lint, build, and monitoring verification passed.
- Customer release built with `https://api.tracercart.com` and `https://www.tracercart.com`. Version 0.1.14 uses the same manifest permissions as 0.1.13 and its ZIP contains no localhost API endpoint or demo override.

The customer package is `output/submission-review/tracer-0.1.14-submission.zip` (SHA-256 `887d092bca3cafbbb4e02661c035e76a8553b1f8e262d3211f8c3db25e6f8e81`). The ZIP is intentionally ignored by Git; the source, version, test, and this release record are committed.

## Chrome Web Store status

On 28 November, the 0.1.13 pending review was canceled with the maker's approval. The 0.1.14 ZIP was uploaded to the existing Tracer item `dhefgfndmihnonnclclmmjmgnhidgokm`; the Package page confirmed **Draft 0.1.14** with the same listed permissions as **Published 0.1.12**. The Store confirmed submission for review, and the Status page shows **Pending review**. Automatic publication after approval was turned off, so the approved update must be published manually before users receive it. The Store warns that a staged approved item expires after 30 days.
