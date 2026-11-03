/**
 * The fixed worker child. The supervisor starts only this file, with no arguments and no
 * environment of its own; it accepts no commands. In M1 it executes nothing: it reports that it is
 * running and that execution is not implemented, then waits. Queue consumption and report
 * execution with fenced publication arrive in M3.
 */
if (!process.send) {
  console.error("the worker child must be started by the worker supervisor");
  process.exit(2);
}

process.send({ type: "ready", execution: "not_implemented" });

const keepAlive = setInterval(() => undefined, 60_000);

// The supervisor owns this process; without it there is nothing to report to.
process.on("disconnect", () => {
  clearInterval(keepAlive);
  process.exit(0);
});
process.on("SIGTERM", () => {
  clearInterval(keepAlive);
  process.exit(0);
});
