export function priceAlert(name: string, price: string, saving: string, purchased: boolean) {
  const arabic = typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage?.().startsWith('ar');
  if (arabic) return {
    title:'انخفض السعر',
    message:`سعر ⁨${name}⁩ الآن ⁨${price}⁩، أقلّ بـ ⁨${saving}⁩ ${purchased ? 'مما دفعت' : 'من السعر السابق'}.`,
  };
  return { title:'Price drop detected', message:`${name} is now ${price} — ${saving} less${purchased ? ' than you paid' : ''}.` };
}
