import { afterEach, expect, it, vi } from 'vitest';
import { gbp, type PurchaseDraft } from '@tracer/core';
import { acknowledgePendingPurchases, getPendingPurchases, queuePendingPurchase, removePendingPurchase } from '../src/pendingPurchases';

const draft = (orderReference: string): PurchaseDraft => ({
  retailerId: 'shop', retailerName: 'Shop', storeHost: 'shop.example', orderReference,
  sourceUrl: 'https://shop.example/order', purchasedAt: '2025-01-10', captureMethod: 'generic_dom',
  captureConfidence: 'high', lineItems: [{ productName: 'Shirt', quantity: 1, pricePaid: gbp(1000) }],
});

afterEach(() => vi.unstubAllGlobals());

it('acknowledges only the uploaded versions across concurrent queue, correction and deletion', async () => {
  const data = {};
  vi.stubGlobal('chrome', { storage: { local: {
    get: async () => structuredClone(data),
    set: async (patch: object) => { Object.assign(data, structuredClone(patch)); },
  } } });
  await Promise.all(['a', 'b', 'c'].map(id => queuePendingPurchase(draft(id))));
  const snapshot = await getPendingPurchases();
  expect(snapshot).toHaveLength(3);
  await Promise.all([
    queuePendingPurchase(draft('d')),
    queuePendingPurchase({ ...draft('b'), orderTotalPaid: gbp(700) }),
    removePendingPurchase(snapshot.find(entry => entry.draft.orderReference === 'c')!.id),
  ]);
  await acknowledgePendingPurchases(snapshot);
  const remaining = await getPendingPurchases();
  expect(remaining.map(item => item.draft.orderReference).sort()).toEqual(['b', 'd']);
  expect(remaining.find(item => item.draft.orderReference === 'b')?.draft.orderTotalPaid).toEqual(gbp(700));
});
