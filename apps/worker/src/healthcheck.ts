import { isHealthy, readStatus } from "./status.ts";

/** Container health check: exits 0 only for a fresh report of an idle supervisor with its child. */
const file = process.env["WORKER_STATUS_FILE"];
const healthy = file ? isHealthy(readStatus(file)) : false;
console.log(healthy ? "worker healthy" : "worker not healthy");
process.exit(healthy ? 0 : 1);
