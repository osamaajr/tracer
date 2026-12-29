export interface ApiConfig {
  port: number;
  dataFile: string;
  databaseUrl?: string;
  databaseProvider?: "neon" | "supabase";
  maintenance?: boolean;
  cronSecret?: string;
  monitorToken?: string;
  devUserId: string;
  enableDevAuth: boolean;
  enableDevEndpoints: boolean;
}

export function maintenanceEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.TRACER_MAINTENANCE?.trim() === "1";
}

// Keep both credentials server-side. A misconfigured cutover must never
// silently send writes to the old database or a local file.
function databaseConfig(environment: NodeJS.ProcessEnv): Pick<ApiConfig, "databaseUrl" | "databaseProvider"> {
  const provider = environment.TRACER_DATABASE_PROVIDER?.trim();
  if (provider === undefined) {
    return environment.DATABASE_URL ? { databaseUrl: environment.DATABASE_URL } : {};
  }
  if (provider !== "neon" && provider !== "supabase") {
    throw new Error("Invalid TRACER_DATABASE_PROVIDER");
  }
  const key = provider === "supabase" ? "TRACER_DB_POSTGRES_URL" : "DATABASE_URL";
  const databaseUrl = environment[key]?.trim();
  if (!databaseUrl) throw new Error(key + " is required for the selected provider");
  // Never forward a URL parser error; it may include the connection string.
  const parsed = URL.parse(databaseUrl);
  if (!parsed?.hostname || !["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error(key + " must be a PostgreSQL connection string");
  }
  if (provider === "supabase" && (
    !/^[a-z0-9-]+\.pooler\.supabase\.com$|^db\.[a-z0-9-]+\.supabase\.co$/.test(parsed.hostname)
    || !parsed.password || !parsed.username || !/^\/[a-zA-Z0-9_-]+$/.test(parsed.pathname)
    || !["", "5432", "6543"].includes(parsed.port)
  )) throw new Error("Expected a Supabase PostgreSQL pooler or database URI");
  return { databaseUrl, databaseProvider: provider };
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): ApiConfig {
  const nodeEnv = environment.NODE_ENV ?? "development";

  return {
    port: Number(environment.PORT ?? environment.TRACER_API_PORT ?? 4000),
    dataFile: environment.TRACER_DATA_FILE ?? ".tracer-data/dev-store.json",
    ...databaseConfig(environment),
    maintenance: maintenanceEnabled(environment),
    ...(environment.CRON_SECRET ? { cronSecret: environment.CRON_SECRET } : {}),
    ...(environment.TRACER_MONITOR_TOKEN ? { monitorToken: environment.TRACER_MONITOR_TOKEN } : {}),
    devUserId: environment.TRACER_DEV_USER_ID ?? "dev-user-tracer",
    enableDevAuth: nodeEnv !== "production" && !environment.VERCEL,
    enableDevEndpoints: nodeEnv !== "production" && !environment.VERCEL,
  };
}
