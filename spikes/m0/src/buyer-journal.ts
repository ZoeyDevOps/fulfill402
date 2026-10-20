import { readFile, rename, writeFile } from "node:fs/promises";

/**
 * Spike-only buyer journal. The signed PAYMENT-SIGNATURE header is a reusable
 * authorization until it settles or expires, so it is private state: written
 * with mode 0600 through a temporary file and rename, never logged or exported.
 */
export interface JournalEntry {
  orderId: string;
  paymentSignatureHeader: string;
}

export async function writeJournal(path: string, entry: JournalEntry): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(entry), { mode: 0o600 });
  await rename(temporary, path);
}

export async function readJournal(path: string): Promise<JournalEntry> {
  return JSON.parse(await readFile(path, "utf8")) as JournalEntry;
}
