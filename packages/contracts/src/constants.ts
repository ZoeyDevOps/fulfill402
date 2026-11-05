/** The milestone this build implements. Health and UI report it so nothing implies later behavior. */
export const MILESTONE = "M3a";

/** Payment modes the schema and contracts know about. */
export const PAYMENT_MODES = ["simulated", "base-sepolia"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

/** Funded runtime remains disabled until external metadata, support and confirmation checks pass. */
export const AVAILABLE_PAYMENT_MODES: readonly PaymentMode[] = ["simulated"];

export const SIMULATED_PAYMENTS_LABEL = "SIMULATED PAYMENTS";

export const JOB_TYPE = "csv-report-v1";
export const REPORT_VERSION = "csv-report-v1";
export const DATASET_VERSION = "synthetic-sales-v1";
export const DATASET_FILE = "synthetic-sales-v1.csv";

/**
 * SHA-256 of the bundled input fixture (fixtures/synthetic-sales-v1.csv). Services refuse to start
 * when the bundled file differs. This is an input check; reports always hash the bytes they read.
 */
export const DATASET_SHA256 = "48f6aad2f7b4249d827d3611281c2cfe6ec89b8e71a01b48f6cebd95472abc83";

/** The only network the schema accepts (CAIP-2). No mainnet value exists anywhere in the contracts. */
export const BASE_SEPOLIA_NETWORK = "eip155:84532";

export const LIMITS = {
  requestBodyBytes: 16 * 1024,
  traceExportBytes: 5 * 1024 * 1024,
  reportBytes: 64 * 1024,
  datasetBytes: 64 * 1024,
  datasetRecords: 1000,
  eventPayloadBytes: 4096,
} as const;

/**
 * Queue settings measured at M0 (docs/M0_TOOLKIT.md). The queue is created with these options at
 * schema setup; the supervising and worker settings are for the M3 dispatcher and workers.
 */
export const QUEUE = {
  schema: "pgboss",
  name: "csv-report-v1",
  options: {
    retryLimit: 2,
    retryDelay: 1,
    retryBackoff: false,
    expireInSeconds: 60,
    heartbeatSeconds: 10,
  },
  supervisor: { superviseIntervalSeconds: 5, monitorIntervalSeconds: 5 },
  worker: { batchSize: 1, pollingIntervalSeconds: 0.5 },
} as const;

/** Default loopback port for the lab on the host. */
export const DEFAULT_HOST_PORT = 3402;

/** Named checkpoint barriers from docs/07; the schema accepts only these names. */
export const CHECKPOINT_NAMES = [
  "after_intent_commit",
  "after_authorization_binding",
  "after_settlement_observed_before_admission_commit",
  "after_admission_commit_before_http_response",
  "worker_after_claim",
  "worker_before_result_commit",
] as const;
export type CheckpointName = (typeof CHECKPOINT_NAMES)[number];
