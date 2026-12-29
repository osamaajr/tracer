// Switch to false and rebuild after verifying production sync and price checks.
// Never turn visits to the website into probes of the monitoring backend.
export const monitoringOutage = true;

export function availabilityMessage(arabic: boolean, calculator: boolean) {
  if (arabic) {
    return "يمكنك حفظ المنتجات على جهازك" + (calculator ? " واستخدام الحاسبة" : "") +
      ". المزامنة والتحقق من الأسعار في الخلفية وتنبيهات الأسعار وحماية المشتريات غير متاحة مؤقتًا.";
  }
  return "You can still save products on this device" + (calculator ? " and use the calculator" : "") +
    ". Background sync, price checks, alerts and purchase protection are temporarily unavailable.";
}

// Include the status in static guides and the homepage fallback even without JS.
export function withAvailability(html: string, paused = monitoringOutage) {
  if (!paused) return html;
  const text = availabilityMessage(html.includes('<html lang="ar"'), html.includes('id="comparison"'));
  return html.replace(/<main\b[^>]*>/, tag =>
    tag + '\n      <p class="service-note" role="note" data-nosnippet>' + text + '</p>');
}
