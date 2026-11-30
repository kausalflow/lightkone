import type { Paper, StorageAdapter } from "./types";
import type { Published, Scan } from "./tidy";

// Library health remembers its last scan and its last check for published
// versions, with when they ran, in the library's own storage, so opening the
// page (on any device) shows them without scanning again:
//   lightkone/health.json
// The checks that need only the library (duplicates, missing details) are
// redone on the spot whenever the page opens; what took the network (files
// missing from storage, published versions) is kept as found.

export const SCAN_PATH = "lightkone/health.json";

export interface SavedScan {
  /** When the scan ran, ISO. */
  at: string;
  /** Whether files were checked against storage. */
  filesChecked: boolean;
  /** Files found missing from storage, by paper id. */
  missing: { id: string; path: string }[];
}

export interface SavedPublished {
  /** When the check ran, ISO. */
  at: string;
  /** How many preprints were checked. */
  checked: number;
  /** Published versions found and not yet taken: the paper and what changes. */
  found: { id: string; patch: Partial<Paper> }[];
}

export interface HealthFile {
  format: "lightkone-health";
  version: 1;
  scan?: SavedScan;
  published?: SavedPublished;
}

/** What a scan found that needs the network to find again. */
export const toSaved = (s: Scan): SavedScan => ({
  at: s.at,
  filesChecked: s.filesChecked,
  missing: s.issues.filter((i) => i.kind === "missing-file").map((i) => ({ id: i.paper.id, path: i.detail! })),
});

export const publishedToSaved = (found: Published[], checked: number, at = new Date().toISOString()): SavedPublished => ({
  at,
  checked,
  found: found.map((x) => ({ id: x.paper.id, patch: x.patch })),
});

/** The saved published versions that still apply: the paper is still there, not in the trash, and not yet updated to that DOI. */
export function publishedFromSaved(saved: SavedPublished, papers: Paper[]): Published[] {
  const byId = new Map(papers.map((p) => [p.id, p]));
  const out: Published[] = [];
  for (const f of saved.found) {
    const paper = byId.get(f.id);
    if (!paper || paper.trashed) continue;
    if (f.patch.doi && paper.doi?.toLowerCase() === f.patch.doi.toLowerCase()) continue;
    out.push({ paper, patch: f.patch });
  }
  return out;
}

export async function loadHealth(storage: StorageAdapter): Promise<HealthFile> {
  const raw = await storage.read(SCAN_PATH).catch(() => null);
  if (!raw) return { format: "lightkone-health", version: 1 };
  try {
    const file = JSON.parse(new TextDecoder().decode(raw)) as HealthFile;
    if (file.format === "lightkone-health") return file;
  } catch {
    // a damaged file is replaced on the next save
  }
  return { format: "lightkone-health", version: 1 };
}

/** Save one part, keeping the other as it is in storage now. */
export async function saveHealth(storage: StorageAdapter, part: Pick<HealthFile, "scan"> | Pick<HealthFile, "published">): Promise<void> {
  const file = { ...(await loadHealth(storage)), ...part };
  await storage.write(SCAN_PATH, JSON.stringify(file, null, 1), "application/json");
}
