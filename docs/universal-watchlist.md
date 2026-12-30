# Saved and Collections

Tracer keeps saved products and groups in the current Chrome profile. Start from the [local setup](../README.md#run-locally). The customer extension and an unpacked copy have separate installation identities.

## Capture

Open the toolbar popup on a public HTTPS product listing. **Save to Tracer** appears when Tracer can identify a product and a safe URL. The scanner can use structured product data, Open Graph metadata, product-scoped microdata and clear product-page controls. An arbitrary price elsewhere on the page is insufficient. An optional price or image can be absent.

The [repository](../apps/extension/src/watchlistRepository.ts) owns serialized writes to `tracerWatchlistV1`. Normalization strips fragments and known tracking parameters while preserving meaningful product options. Repeated saves of the same canonical listing should produce one row. Separate offers from different shops can be saved individually.

## Organising

**Saved** contains active products. **Open item** returns to the shop. **Organise** changes an item's collection memberships without moving it out of Saved. In **Collections**, users can create groups, rename them and use **Add items** to select saved products. Group membership is stored under `tracerCollectionsV1` and stays on the device.

Deleting a collection leaves its items in Saved. Removing an item from Saved cleans up its collection memberships. Clearing the list affects active saved items. Historical data from earlier versions must survive list operations and upgrades.

## Price checks

The user can keep items local or opt in to [background checks](off-device-saved-monitoring.md). A local list remains usable if the API cannot be reached. Price checks rely on reliable product identity, currency and price evidence. When a row says **Unable to check price**, reopen the listing and confirm the product and variant directly at the shop.

## Local verification

Use a test profile with synthetic records and a public product listing.

1. Save a product, close the popup and reopen **Saved**. Restart Chrome, then save the same listing again. Verify the original record is still present without a duplicate.
2. Check a product with no reliable image or price, then a non-product page. The valid product can be saved. The non-product page must not produce a new entry.
3. Choose **Keep saved items on this device**. Verify the list is still available without the API and no watchlist is uploaded.
4. Create two collections and add one item to both. Reopen the popup, rename one group and delete the other. Confirm the item remains in Saved and in the renamed group.
5. Use **Open item** to confirm the shop and variant. Remove the test item from Saved and check that the group no longer references it.
6. Allow checks for a test listing on the local API. Verify that an API outage does not erase the local list. Turn off checks while offline and verify that watch removal completes once the API is reachable.
7. Reload the same extension over a test installation carrying earlier data. Check saved products, collection memberships and historical data are intact. Confirm the two customer tabs are **Saved** and **Collections** and no retired prompt appears.

Run `npm test` for deterministic coverage. Use the [deployment checklist](production-deployment.md#extension-update-checklist) for Store releases.
