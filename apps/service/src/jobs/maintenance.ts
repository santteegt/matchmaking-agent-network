import { runMaintenance, type MaintenanceCounts } from '@mm/core';
import type { AppDeps } from '../http/context.js';

/** One maintenance pass with the app's clock, ids and settings (tasks T121; research R13). */
export function runMaintenanceOnce(deps: AppDeps): MaintenanceCounts {
  return runMaintenance(
    deps.repository.transactions,
    { clock: deps.clock, ids: deps.ids, hasher: deps.hasher },
    { stalledAfterHours: deps.config.negotiation.stalledAfterHours },
    deps.clock.now(),
  );
}

export interface MaintenanceJob {
  stop(): void;
}

/**
 * The in-process interval job: every `MAINTENANCE_INTERVAL_SECONDS` (disabled at 0), one pass at a
 * time (a pass still running when the next tick fires is not overlapped), counts logged as JSON.
 * Use cases also apply expiry on access, so correctness never depends on the job's timing.
 */
export function startMaintenanceJob(deps: AppDeps): MaintenanceJob {
  const seconds = deps.config.maintenanceIntervalSeconds;
  if (seconds <= 0) {
    deps.logger.info('maintenance job disabled (MAINTENANCE_INTERVAL_SECONDS=0)');
    return { stop() {} };
  }
  let running = false;
  const tick = (): void => {
    if (running) return;
    running = true;
    try {
      const counts = runMaintenanceOnce(deps);
      const changed = Object.values(counts).some((n) => n > 0);
      deps.logger[changed ? 'info' : 'debug']({ ...counts }, 'maintenance pass');
    } catch (error) {
      deps.logger.error(
        {
          err:
            error instanceof Error ? { name: error.name, message: error.message } : String(error),
        },
        'maintenance pass failed',
      );
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, seconds * 1000);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
