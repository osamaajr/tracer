export function priceAlert(name: string, price: string, saving: string) {
  return { title: 'Price drop detected', message: `${name} is now ${price} — ${saving} less.` };
}
