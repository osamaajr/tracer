import { URL } from "node:url";
import process from "node:process";

for (const key of ["VITE_TRACER_API_BASE_URL", "VITE_TRACER_DASHBOARD_BASE_URL"]) {
  const value = process.env[key];
  const url = value && URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(`${key} must be an HTTPS URL for a customer release`);
  }
  process.env[key] = url.href.replace(/\/+$/, "");
}
if (process.env.VITE_TRACER_COLLECTIONS_PREVIEW === "1" || process.env.VITE_TRACER_STARTUP_TRACE === "1") {
  throw new Error("Preview and diagnostic flags cannot be enabled in a customer release");
}
if (process.env.VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES &&
    process.env.VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES !== "{}") {
  throw new Error("Demo price overrides cannot be included in a customer release");
}
