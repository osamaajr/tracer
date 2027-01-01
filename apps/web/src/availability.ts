// Keep pricing claims off the page until the retailer and browser checks pass.
// Never turn visits to the website into probes of the monitoring backend.
export const monitoringStatus: "paused" | "checking" | "verified" = "checking";
