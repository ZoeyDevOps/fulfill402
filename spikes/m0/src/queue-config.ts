import type { QueueOptions } from "pg-boss";

export const BOSS_SCHEMA = "m0_pgboss";

/** Timing knobs exercised by the queue spike; each trial records the values it used. */
export interface QueueProfile {
  label: string;
  queue: QueueOptions;
  superviseIntervalSeconds: number;
  monitorIntervalSeconds: number;
  pollingIntervalSeconds: number;
}

export const TUNED: QueueProfile = {
  label: "tuned-heartbeat",
  queue: {
    retryLimit: 2,
    retryDelay: 1,
    retryBackoff: false,
    expireInSeconds: 60,
    heartbeatSeconds: 10,
  },
  superviseIntervalSeconds: 5,
  monitorIntervalSeconds: 5,
  pollingIntervalSeconds: 0.5,
};

export const DEFAULT_SUPERVISION: QueueProfile = {
  ...TUNED,
  label: "default-supervision-heartbeat",
  superviseIntervalSeconds: 60,
  monitorIntervalSeconds: 60,
};

export const EXPIRY_ONLY: QueueProfile = {
  ...TUNED,
  label: "tuned-expiry-without-heartbeat",
  queue: { retryLimit: 2, retryDelay: 1, retryBackoff: false, expireInSeconds: 15 },
};
