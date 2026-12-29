import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { afterEach, expect, it, vi } from 'vitest';
import { isArabicUI, localisePopup, popupLabel } from '../src/arabic';

function mount(locale = 'ar-SA') {
  vi.stubGlobal('chrome', { i18n: { getUILanguage: () => locale } });
  const { document: doc } = parseHTML(readFileSync(new URL('../popup.html', import.meta.url), 'utf8'));
  const stop = localisePopup(doc);
  return { doc, stop };
}
afterEach(() => vi.unstubAllGlobals());

it('translates static labels and accessibility attributes, including both background consent options', () => {
  const { doc, stop } = mount();
  expect(doc.documentElement.lang).toBe('ar');
  expect(doc.documentElement.dir).toBe('rtl');
  expect(doc.getElementById('savedTab')?.textContent).toBe('المحفوظات');
  expect(doc.getElementById('syncChoiceInfo')?.textContent).toContain('معرّف تثبيت');
  expect(doc.getElementById('keepSavedLocal')?.textContent).toContain('هذا الجهاز فقط');
  expect(doc.getElementById('allowSavedSync')?.textContent).toBe('السماح بالتحقق في الخلفية');
  expect(doc.getElementById('savedSyncToggle')?.getAttribute('aria-label')).toBe('متابعة أسعار المحفوظات');
  expect(doc.getElementById('savedSyncToggle')?.getAttribute('aria-checked')).toBe('false');
  expect(doc.querySelector('.idle-tip')?.textContent).toContain('في أحد المتاجر');
  expect(doc.querySelector('.protection-data-note a')?.getAttribute('href')).toBe('https://www.tracercart.com/privacy');
  stop?.();
});

it('localises dynamically rendered actions, never product, retailer, collection or input values', async () => {
  const { doc, stop } = mount('ar');
  const list = doc.getElementById('itemsList')!;
  list.innerHTML = '<div class="saved-copy"><strong>Saved</strong><p>Store</p><p class="saved-price">£15 · current price</p></div>' +
    '<div class="collection-card-copy"><strong>Settings</strong><small>3 items</small></div>' +
    '<button aria-label="Open item: Settings" title="Open item">Open item</button>' +
    '<div translate="no"><p>Settings</p></div><input placeholder="Search saved items" value="Menu">';
  doc.getElementById('saveToTracer')!.textContent = 'Saved';
  doc.getElementById('detailName')!.textContent = 'Save to Tracer';
  await Promise.resolve();
  expect(list.querySelector('.saved-copy strong')?.textContent).toBe('Saved');
  expect(list.querySelector('.saved-copy p')?.textContent).toBe('Store');
  expect(list.querySelector('.collection-card-copy strong')?.textContent).toBe('Settings');
  expect(list.querySelector('small')?.textContent).toContain('٣');
  expect(list.querySelector('.saved-price')?.textContent).toContain('السعر الحالي');
  expect(list.querySelector('.saved-price')?.textContent).toContain('£15');
  expect(list.querySelector('button')?.getAttribute('aria-label')).toContain('فتح المنتج');
  expect(list.querySelector('button')?.getAttribute('aria-label')).toContain('Settings');
  expect(list.querySelector('[translate=no] p')?.textContent).toBe('Settings');
  expect(list.querySelector('input')?.value).toBe('Menu');
  expect(list.querySelector('input')?.placeholder).toBe('البحث في المحفوظات');
  expect(doc.getElementById('saveToTracer')?.textContent).toBe('تم الحفظ');
  expect(doc.getElementById('detailName')?.textContent).toBe('Save to Tracer');
  stop?.();
});

it('keeps unknown text and interpolated names unchanged', () => {
  const { stop } = mount('ar-EG');
  expect(isArabicUI()).toBe(true);
  expect(popupLabel('Anything else')).toBe('Anything else');
  expect(popupLabel('2 items in this order')).toBe('عدد منتجات الطلب ٢');
  expect(popupLabel('● Price dropped by £7.90')).toContain('£7.90');
  expect(popupLabel('Open on A&B')).toContain('A&B');
  expect(popupLabel('Remove Menu from this collection')).toContain('Menu');
  expect(popupLabel('Last verified previously; latest check failed.')).toContain('تعذر التحقق');
  expect(popupLabel('Unable to check; Tracer will retry.')).toContain('المحاولة');
  expect(popupLabel('Enter a collection name.')).toContain('للمجموعة');
  stop?.();
});

it('does not change the English interface or require Chrome in tests', () => {
  expect(isArabicUI()).toBe(false);
  const { doc, stop } = mount('en-GB');
  expect(stop).toBeUndefined();
  expect(popupLabel('Save to Tracer')).toBe('Save to Tracer');
  expect(doc.getElementById('savedTab')?.textContent).toBe('Saved');
  expect(doc.documentElement.lang).toBe('en-GB');
});
