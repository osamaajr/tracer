import type { PriceFetcher } from "@tracer/core";
import type { FileTracerRepository } from "./repositories/fileTracerRepository";
import { runSavedWatchCycle } from "./savedWatchMonitor";
import { maintenanceEnabled } from "./config";

export interface MonitoringSchedulerOptions {
  repository: FileTracerRepository;
  priceFetcher: PriceFetcher;
  intervalHours?: number;
  runImmediately?: boolean;
  log?: (entry: Record<string, unknown>) => void;
}

export function startMonitoringScheduler(options: MonitoringSchedulerOptions): () => void {
  if (maintenanceEnabled()) return () => undefined;
  const intervalHours = positiveNumber(options.intervalHours, 12);
  const intervalMs = intervalHours * 60 * 60 * 1_000;
  const log = options.log ?? ((entry) => console.info(JSON.stringify(entry)));
  let running = false;

  const runCycle = async (): Promise<void> => {
    if (maintenanceEnabled()) return;
    if (running) {
      log({ event: "monitoring_skipped", reason: "previous_cycle_running" });
      return;
    }

    running = true;
    const startedAt = new Date().toISOString();
    log({ event: "monitoring_started", startedAt });
    try {
      const counts = await runSavedWatchCycle(options.repository, options.priceFetcher, startedAt);
      log({ event: "monitoring_finished", startedAt, ...counts });
    } catch {
      log({ event: "monitoring_failed", startedAt });
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void runCycle(), intervalMs);
  if (options.runImmediately !== false) {
    void runCycle();
  }
  log({ event: "monitoring_scheduler_ready", intervalHours });

  return () => clearInterval(timer);
}

function positiveNumber(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}
