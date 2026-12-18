// CZAS — „teraz” dla modelu i dni w pamięci. Strefa = strefa komputera, na którym działa chat (u usera).
const TZ = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** piątek, 18 grudnia 2026, 23:54 (Europe/Warsaw) */
export function nowText(d = new Date(), timeZone = TZ()): string {
  const day = d.toLocaleDateString("pl-PL", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone });
  const time = d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone });
  return `${day}, ${time} (${timeZone})`;
}

/** Dzień RRRR-MM-DD w strefie usera. `toISOString()` daje UTC, czyli tuż po północy jeszcze wczoraj. */
export function localDay(at: Date | string = new Date(), timeZone = TZ()): string {
  return new Date(at).toLocaleDateString("sv-SE", { timeZone });
}
