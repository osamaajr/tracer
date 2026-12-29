import { campaign, internalLink, storeLink, recordInstallClick, startAnalytics, copyDesktopLink } from "./acquisition";
import { compare, minorUnits } from "./comparison";
import { availabilityMessage, monitoringOutage } from "./availability";

const arabic = document.documentElement.lang === "ar";
const source = campaign(new URL(location.href), document.body.dataset.campaign);
// Vite development serves public HTML directly. Production embeds the note.
if (monitoringOutage && !document.querySelector(".service-note")) {
  const note = document.createElement("p");
  note.className = "service-note";
  note.setAttribute("role", "note");
  note.setAttribute("data-nosnippet", "");
  note.textContent = availabilityMessage(arabic, !!document.getElementById("comparison"));
  document.querySelector("main")?.prepend(note);
}
startAnalytics(source);
for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
  if (link.id === "install") {
    link.href = storeLink(source);
    link.addEventListener("click", () => recordInstallClick(source));
  } else {
    const path = link.getAttribute("href")!;
    if (path.startsWith("/") && !path.startsWith("//")) link.href = internalLink(path, source);
  }
}

const copy = document.querySelector<HTMLButtonElement>("[data-copy]");
if (copy) {
  copy.hidden = false;
  copy.addEventListener("click", () => void copyDesktopLink(copy, source, arabic));
}

function mountCalculator(root: HTMLElement) {
  const input = (id: string) => root.querySelector<HTMLInputElement>("#" + id)!;
  const priceA = input("price-a");
  const priceB = input("price-b");
  const deliveryA = input("delivery-a");
  const deliveryB = input("delivery-b");
  const budget = input("budget");
  const units = root.querySelector<HTMLSelectElement>("#currency")!;
  const output = (id: string, value: string) => {
    root.querySelector<HTMLElement>("#" + id)!.textContent = value;
  };
  function render() {
    const currency = new Intl.NumberFormat(arabic ? "ar" : "en-GB", {
      style: "currency", currency: units.value,
    });
    const money = (n: number) => currency.format(n / 100);
    function parse(field: HTMLInputElement) {
      const n = minorUnits(field.value);
      field.setAttribute("aria-invalid", String(n === null && (field !== budget || !!field.value.trim())));
      return n;
    }
    const a = parse(priceA), b = parse(priceB), da = parse(deliveryA), db = parse(deliveryB), limit = parse(budget);
    if (a === null || b === null || da === null || db === null || (limit === null && budget.value.trim())) {
      output("winner", arabic ? "تحقق من المبالغ" : "Check the amounts");
      output("total-a", "—");
      output("total-b", "—");
      output("best", "—");
      output("room", arabic
        ? "أدخل مبلغًا من صفر إلى ٩٩٩٩٩٩٩٫٩٩ دون فواصل الآلاف. إذا كان الشحن مجانيًا فأدخل صفرًا."
        : "Use 0 to 9999999.99 without thousands separators. Enter zero for free delivery.");
      return;
    }
    const { left, right, winner, gap, minimum, room } = compare(a, da, b, db, limit);
    const shop = winner === "A" ? "الأول" : "الثاني";
    output("total-a", money(left));
    output("total-b", money(right));
    output("best", money(minimum));
    output("winner", arabic
      ? gap ? `المتجر ${shop} أوفر بمقدار ${money(gap)}` : "السعر متساوٍ في المتجرين"
      : gap ? `Shop ${winner} saves you ${money(gap)}` : "Both shops cost the same");
    if (room === null) output("room", arabic ? "أدخل ميزانيتك لمعرفة مقدار التخفيض المطلوب." : "Add a budget to see how much further the price needs to fall.");
    else if (room < 0) output("room", arabic ? `تحتاج إلى خصم إضافي قدره ${money(-room)} لتبقى ضمن الميزانية.` : `Wait for another ${money(-room)} off the delivered price to meet your budget.`);
    else if (room > 0) output("room", arabic ? `سيتبقى لك ${money(room)} من الميزانية.` : `That leaves ${money(room)} in your budget.`);
    else output("room", arabic ? "التكلفة تساوي ميزانيتك تمامًا." : "That exactly matches your budget.");
  }
  const initial = [priceA, priceB, deliveryA, deliveryB, budget].map(field => ({
    field, value: field.getAttribute("value") ?? "",
  }));
  root.addEventListener("input", render);
  root.querySelector("button")!.addEventListener("click", () => {
    for (const { field, value } of initial) field.value = value;
    units.options[0]!.selected = true;
    render();
  });
  render();
  root.hidden = false;
}
const calculator = document.getElementById("comparison");
if (calculator) mountCalculator(calculator);
