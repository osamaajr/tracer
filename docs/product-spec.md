# Tracer product specification

Updated 30 December 2026. This describes the current English extension and website source. For service availability and release status see [deployment and recovery](production-deployment.md).

## Shopper goal

Keep a shortlist across shops, compare the exact items later and optionally hear about price drops before buying. Saving works without sign-in or a live API.

## Acceptance criteria

| Flow | Expected result |
| --- | --- |
| Save a listing | On a supported public HTTPS product page, show the product identity and any reliable price and image. Choose **Save to Tracer** to add it to **Saved**. A second save of the same canonical listing must not create a duplicate. |
| Handle uncertainty | Reject unsafe URLs and ambiguous product pages. Never guess a price from unrelated page content. Allow a valid listing without an optional price or image. |
| Reopen | **Open item** returns to the original shop. Users can compare each shop's offer separately. |
| Organise | Use **Organise** to put a saved item in several collections. **Collections** supports creating, renaming and deleting groups. Removing a group preserves its saved products. Removing a product from Saved also removes its collection memberships. |
| Choose monitoring | Local storage works without background checks. Explain what will be sent before requesting consent. Only sync saved listing details for someone who allows checks. Keep collections local. |
| Handle failed checks | Retain the latest verified price. Distinguish unverified results from explicit out-of-stock evidence. A failed check never creates a discount. |
| Notify | Deliver a verified new price drop on extension sync if notifications are enabled. Suppress duplicate and sold-out alerts. Chrome must be running to show them. |
| Stop checks | Request removal of server watches when checks are disabled. Preserve local lists and retry a pending removal after a connection failure. |

## Companion website

The English homepage links to the Chrome Web Store, calculator, shopping guides, contact page, privacy policy and terms. The calculator compares two item prices plus delivery in one chosen currency and optionally displays the gap to a budget. It works without a Store installation. Amounts remain on the device. Campaign tags can identify Store handoffs separately from completed installs.

## Data and limits

Saved and Collections belong to the installed Chrome profile. There is no account recovery, cross-device list or guarantee of current retailer prices. Optional aggregate usage reporting has its own choice, independent of background monitoring.

Post-purchase protection has been retired. The current product does not collect new orders, monitor purchases or send claim notifications. Preserve earlier records for authenticated historical access and user-requested deletion. Removing product controls does not authorize erasing data.

See [Saved and Collections](universal-watchlist.md), [server monitoring](off-device-saved-monitoring.md) and [architecture](architecture.md) for implementation checks.
