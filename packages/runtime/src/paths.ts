import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATASET_FILE, DATASET_SHA256, SafeError } from "@fulfill402/contracts";

/** The repository (or image) root; services run from source with the same layout everywhere. */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const DEFAULT_FIXTURE_DIR = join(REPO_ROOT, "fixtures");
export const DEFAULT_WEB_DIST_DIR = join(REPO_ROOT, "apps", "web", "dist");

export interface DatasetFixture {
  bytes: Uint8Array;
  sha256: string;
}

/** Reads the bundled dataset and refuses one whose bytes differ from the pinned fixture. */
export function loadDatasetFixture(dir: string = DEFAULT_FIXTURE_DIR): DatasetFixture {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(join(dir, DATASET_FILE)));
  } catch {
    throw new SafeError("fixture_mismatch", "the bundled dataset fixture cannot be read");
  }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== DATASET_SHA256) throw new SafeError("fixture_mismatch", "the bundled dataset fixture differs from the pinned version");
  return { bytes, sha256 };
}
