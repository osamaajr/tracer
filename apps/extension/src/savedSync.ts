import { priceAlert } from './alertCopy';
import { sameSavedUrl } from '@tracer/core';
import type { Money, SavedItem } from '@tracer/core';
import type { SavedItemMonitorDependencies } from './savedItemMonitor';
import { evaluateSavedPrice } from './savedPriceMonitoring';
import type { WatchlistRepository } from './watchlistRepository';

// One request in flight and at most one pending snapshot. The next request
// reads storage after the current one completes, including after failures.
export function createSyncQueue(run: () => Promise<void>) {
  let active: Promise<void> | undefined;
  let pending: Promise<void> | undefined;
  function start(): Promise<void> {
    pending = undefined;
    active = run().finally(() => { active = undefined; });
    return active;
  }
  return () => {
    if (pending) return pending;
    if (!active) return start();
    pending = active.then(start, start);
    return pending;
  };
}

function validPrice(price: Money | undefined): price is Money {
  return !!price && Number.isSafeInteger(price.amountMinor) && price.amountMinor > 0 &&
    typeof price.currency === 'string' && /^[A-Z]{3}$/.test(price.currency);
}

function samePrice(a?: Money, b?: Money) {
  return a?.amountMinor === b?.amountMinor && a?.currency === b?.currency;
}

type Observation = SavedItem & { lastAttemptedAt?: string };

// The server stores monitoringEnabled as the account-wide preference, including
// protected purchases. Deleting only saved watches must preserve that preference.
export async function clearSavedWatches(monitoringEnabled: boolean, send: (body: string) => Promise<unknown>) {
  const result = await send(JSON.stringify({ monitoringEnabled, items: [] }));
  if (!result || typeof result !== 'object' || !('items' in result) ||
      !Array.isArray(result.items) || result.items.length !== 0) {
    throw new Error('Saved watch deletion was not confirmed');
  }
}

export async function syncSavedItems(
  repository: WatchlistRepository,
  monitoringEnabled: boolean,
  send: (body: string) => Promise<unknown>,
  notifications: SavedItemMonitorDependencies,
  stillEnabled: () => Promise<boolean> = async () => true,
  onVerified?: () => void,
): Promise<void> {
  const saved = monitoringEnabled ? await repository.list() : [];
  const response = await send(JSON.stringify({
    monitoringEnabled,
    items: saved.map(({ id, name, retailer, retailerId, canonicalUrl, savedAt, savedPrice, sku, externalProductId }) =>
      ({ id, name, retailer, retailerId, canonicalUrl, savedAt, savedPrice, sku, externalProductId })),
  }));
  // A transport or protocol failure says nothing about a product's price.
  if (!response || typeof response !== 'object' || !('items' in response) || !Array.isArray(response.items)) {
    throw new Error('Saved monitoring returned invalid data');
  }
  // The user can pause monitoring while this request is in flight.
  if (!monitoringEnabled || !await stillEnabled()) return;
  const latestAllowed = Date.now() + 300_000;
  const byId = new Map<string, Observation>();
  for (const entry of response.items) {
    if (entry && typeof entry.id === 'string') byId.set(entry.id, entry);
  }
  const alerts = new Map<string, { item: SavedItem; price: Money; saving: Money }>();
  let verified = false;
  await repository.reconcileSaved(item => {
    const remote = byId.get(item.id);
    if (!remote || !sameSavedUrl(remote.canonicalUrl, item.canonicalUrl) || remote.savedAt !== item.savedAt ||
        remote.retailerId !== item.retailerId || remote.sku !== item.sku ||
        remote.externalProductId !== item.externalProductId) return item;
    const previous = Date.parse(item.lastCheckedAt ?? item.savedAt);
    if (remote.monitoringStatus === 'unavailable') {
      const attempted = Date.parse(remote.lastAttemptedAt ?? '');
      if (!(attempted > previous) || attempted > latestAllowed ||
          item.monitoringStatus === 'out_of_stock' || item.monitoringStatus === 'unavailable') return item;
      return { ...item, monitoringStatus: 'unavailable' };
    }
    const latest = remote.currentPrice;
    const baseline = item.savedPrice ?? remote.savedPrice;
    if (!remote.lastCheckedAt || !validPrice(latest) || !validPrice(baseline) ||
        !samePrice(baseline, remote.savedPrice) || baseline.currency !== latest.currency) return item;
    const checked = Date.parse(remote.lastCheckedAt);
    if (!Number.isFinite(checked) || checked < previous || checked > latestAllowed) return item;
    const availability = remote.availability === 'in_stock' || remote.availability === 'out_of_stock'
      ? remote.availability
      : item.monitoringStatus === 'out_of_stock' ? 'out_of_stock' : item.availability ?? 'unknown';
    const next: SavedItem = { ...item, savedPrice: baseline, currentPrice: latest, availability,
      lastCheckedAt: remote.lastCheckedAt };
    delete next.priceDropAmount;
    delete next.priceDropPercent;
    if (availability === 'out_of_stock') {
      next.monitoringStatus = 'out_of_stock';
    } else {
      const decision = evaluateSavedPrice(next, latest, remote.lastCheckedAt);
      next.monitoringStatus = decision.monitoringStatus;
      if (decision.priceDropAmount) next.priceDropAmount = decision.priceDropAmount;
      if (decision.priceDropPercent !== undefined) next.priceDropPercent = decision.priceDropPercent;
      if (decision.shouldNotify && decision.priceDropAmount) {
        alerts.set(item.id, { item: next, price: latest, saving: decision.priceDropAmount });
      } else if (!decision.lastNotifiedPrice) delete next.lastNotifiedPrice;
    }
    // A repeated observation can retry a failed notification, never revise a price.
    if (checked === previous) {
      if (!samePrice(item.currentPrice, latest) || item.monitoringStatus !== 'price_dropped') alerts.delete(item.id);
      return item;
    }
    verified = true;
    return next;
  });
  if (verified) onVerified?.();

  if (!alerts.size || !await notifications.getPriceDropAlertsEnabled()) return;
  const delivered = new Map<string, SavedItem>();
  for (const { item, price, saving } of alerts.values()) {
    const format = new Intl.NumberFormat('en-GB', { style: 'currency', currency: price.currency });
    try {
      await notifications.createNotification({
        id: `tracer-saved-drop:${item.id}:${price.amountMinor}`,
        ...priceAlert(item.name, format.format(price.amountMinor / 100), format.format(saving.amountMinor / 100), false),
      });
      delivered.set(item.id, item);
    } catch { /* Retry this alert on the next sync. */ }
  }
  if (delivered.size) await repository.reconcileSaved(item => {
    const sent = delivered.get(item.id);
    return sent?.currentPrice && sent.savedAt === item.savedAt && sent.lastCheckedAt === item.lastCheckedAt &&
      samePrice(item.currentPrice, sent.currentPrice) && item.monitoringStatus === 'price_dropped'
      ? { ...item, lastNotifiedPrice: sent.currentPrice } : item;
  });
}
