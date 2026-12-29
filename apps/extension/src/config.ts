export const defaultApiBaseUrl = import.meta.env.VITE_TRACER_API_BASE_URL ?? "http://127.0.0.1:4000";
export const defaultDashboardBaseUrl = import.meta.env.VITE_TRACER_DASHBOARD_BASE_URL ?? "http://127.0.0.1:5173";
export const defaultUserId = import.meta.env.VITE_TRACER_USER_ID ?? "dev-user-tracer";
// Opt-in local experiment: public builds retain purchase protection unchanged.
export const collectionsPreviewEnabled = import.meta.env.VITE_TRACER_COLLECTIONS_PREVIEW === true || import.meta.env.VITE_TRACER_COLLECTIONS_PREVIEW === 'true';

// The installation token is a bearer credential. A synced development setting
// must never redirect a customer build to another service.
export function configuredBaseUrl(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  try {
    const candidate = new URL(value);
    const base = new URL(fallback);
    if (candidate.username || candidate.password) return fallback;
    if (base.protocol === "https:") return fallback;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(candidate.hostname);
    if (candidate.protocol !== "https:" && !(loopback && candidate.protocol === "http:")) return fallback;
    candidate.search = "";
    candidate.hash = "";
    return candidate.href.replace(/\/+$/, "");
  } catch {
    return fallback;
  }
}

export function fetchTracer(url: string, options: RequestInit): Promise<Response> {
  return fetch(url, {
    ...options,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: options.signal ?? AbortSignal.timeout(10_000),
  });
}
