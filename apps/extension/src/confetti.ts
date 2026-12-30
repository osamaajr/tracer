/** A brief white and blue burst around the saved heading. */
export function populateSavedConfetti(container: HTMLElement): void {
  const colors = ["#ffffff", "#397de5", "#86b9ff", "#d4e7ff", "#ffffff"];
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < 28; index += 1) {
    const flight = document.createElement("span");
    const piece = document.createElement("i");
    const side = index % 2 === 0 ? 1 : -1;
    const spread = side * (45 + Math.random() * 95);
    const shape = index % 7 === 0 ? "star" : index % 4 === 0 ? "dot" : "paper";
    flight.className = "saved-confetti-flight";
    piece.className = `saved-confetti-piece saved-confetti-piece--${shape}`;
    flight.style.left = "50%";
    flight.style.setProperty("--peak-x", `${spread}px`);
    flight.style.setProperty("--peak-y", `${-25 - Math.random() * 55}px`);
    flight.style.setProperty("--land-x", `${spread * 1.12}px`);
    flight.style.setProperty("--land-y", `${12 + Math.random() * 30}px`);
    flight.style.setProperty("--delay", `${Math.random() * 100}ms`);
    flight.style.setProperty("--duration", `${2200 + Math.random() * 600}ms`);
    flight.style.setProperty("--tone", colors[index % colors.length]!);
    flight.style.setProperty("--spin", `${side * (180 + Math.random() * 180)}deg`);
    flight.style.setProperty("--r", `${Math.random() * 180}deg`);
    flight.style.setProperty("--flutter", `${300 + Math.random() * 180}ms`);
    flight.append(piece);
    fragment.append(flight);
  }
  container.replaceChildren(fragment);
}
