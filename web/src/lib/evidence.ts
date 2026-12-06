/**
 * Claim evidence on IPFS. Each file is uploaded on its own, then a small JSON manifest listing
 * their CIDs. The manifest's CID goes on-chain; a CID is a hash of the content, so that one value
 * commits to every file.
 */
export const FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
export const MANIFEST_TYPE = "application/json";
export const MAX_FILE_BYTES = 5_000_000;
export const MAX_FILES = 5;

export type EvidenceFile = { name: string; type: string; cid: string };
export type Manifest = { version: 1; files: EvidenceFile[] };

/** CIDv0 (Qm...) or base32 CIDv1 (b...). Anything else never reaches a URL. */
export const isCid = (s: unknown): s is string =>
  typeof s === "string" && /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,120})$/.test(s);

/** Why these files can't be submitted, or null if they can. */
export function fileProblem(files: { name: string; type: string; size: number }[]): string | null {
  if (files.length > MAX_FILES) return `Attach at most ${MAX_FILES} files.`;
  for (const f of files) {
    if (!FILE_TYPES.includes(f.type)) return `${f.name}: use JPEG, PNG, WebP or PDF.`;
    if (f.size === 0) return `${f.name} is empty.`;
    if (f.size > MAX_FILE_BYTES) return `${f.name} is over ${MAX_FILE_BYTES / 1e6} MB.`;
  }
  return null;
}

/** Manifests are written by claimants, so nothing in one is trusted until it's checked here. */
export function parseManifest(x: unknown): Manifest | null {
  const m = x as Partial<Manifest> | null;
  if (m?.version !== 1 || !Array.isArray(m.files) || m.files.length === 0 || m.files.length > MAX_FILES) return null;
  const ok = m.files.every((f) => f && typeof f.name === "string" && FILE_TYPES.includes(f.type) && isCid(f.cid));
  return ok ? { version: 1, files: m.files.map(({ name, type, cid }) => ({ name: name.slice(0, 100), type, cid })) } : null;
}

async function uploadOne(file: File): Promise<string> {
  const signed = await fetch("/api/evidence", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: file.type, size: file.size }),
  });
  const { url, error } = (await signed.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!signed.ok || !url) throw new Error(error ?? "Couldn't start the upload.");

  const form = new FormData();
  form.append("network", "public");
  form.append("file", file);
  const res = await fetch(url, { method: "POST", body: form });
  if (!res.ok) throw new Error(`Uploading ${file.name} failed (${res.status}).`);
  const cid = ((await res.json()) as { data?: { cid?: unknown } }).data?.cid;
  if (!isCid(cid)) throw new Error(`Uploading ${file.name} returned no CID.`);
  return cid;
}

/** Uploads the files and their manifest; returns the manifest's CID. */
export async function uploadEvidence(files: File[]): Promise<string> {
  const problem = files.length === 0 ? "Choose at least one file." : fileProblem(files);
  if (problem) throw new Error(problem);
  const uploaded: EvidenceFile[] = [];
  for (const file of files) uploaded.push({ name: file.name.slice(0, 100), type: file.type, cid: await uploadOne(file) });
  const manifest: Manifest = { version: 1, files: uploaded };
  return uploadOne(new File([JSON.stringify(manifest)], "evidence.json", { type: MANIFEST_TYPE }));
}
