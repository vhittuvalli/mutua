"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { botEvidence, type BotEvidence } from "@/lib/bots/evidence";
import { fileProblem, FILE_TYPES, isCid, parseManifest, uploadEvidence } from "@/lib/evidence";
import { Button, Card, Row } from "./ui";

/** Picks files and uploads them to IPFS. Uploading is its own click, because it's public. */
export function EvidenceUpload({ onUploaded }: { onUploaded: (cid: string) => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [state, setState] = useState<"idle" | "uploading" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  const upload = async () => {
    setState("uploading");
    setError(null);
    try {
      onUploaded(await uploadEvidence(files));
      setState("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The upload failed.");
      setState("idle");
    }
  };

  return (
    <div className="mt-4 text-sm">
      <label className="font-medium" htmlFor="evidence-files">
        Photos and police report
      </label>
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <input
          id="evidence-files"
          type="file"
          multiple
          accept={FILE_TYPES.join(",")}
          disabled={state === "uploading"}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            setFiles(picked);
            setError(fileProblem(picked));
            setState("idle");
          }}
        />
        <Button
          type="button"
          variant="secondary"
          disabled={files.length === 0 || fileProblem(files) !== null || state !== "idle"}
          onClick={upload}
        >
          {state === "uploading" ? "Uploading…" : "Upload to IPFS"}
        </Button>
        {state === "done" && <span className="text-emerald-600">Uploaded. The CID is filled in.</span>}
      </div>
      <p className="mt-1 text-xs text-zinc-500">
        Up to 5 files, 5 MB each (JPEG, PNG, WebP, PDF). IPFS is public and copies can outlive this site, in sandbox
        mode too: don&apos;t upload anything private.
      </p>
      {error && <p className="mt-1 text-red-600">{error}</p>}
    </div>
  );
}

/** What's behind a claim's CID, so jurors can look before voting. */
export function EvidenceCard({ cid }: { cid: string }) {
  const made = botEvidence(cid);
  return made ? <BotEvidenceCard evidence={made} /> : <IpfsEvidenceCard cid={cid} />;
}

function BotEvidenceCard({ evidence }: { evidence: BotEvidence }) {
  return (
    <Card title="Evidence">
      <p className="mb-3">“{evidence.statement}”</p>
      <Row label="Police report">{evidence.policeReport}</Row>
      <Row label="Photos">{evidence.photos}</Row>
      <Row label="Repair estimate">{evidence.estimate}</Row>
      <p className="mt-3 text-xs text-zinc-500">Made up by a sandbox bot, and kept in this tab rather than on IPFS.</p>
    </Card>
  );
}

function IpfsEvidenceCard({ cid }: { cid: string }) {
  const valid = isCid(cid);
  const { data, isPending, isError } = useQuery({
    queryKey: ["evidence", cid],
    enabled: valid,
    staleTime: Infinity, // content behind a CID never changes
    refetchInterval: false,
    retry: 1,
    queryFn: async () => {
      const { gateway } = (await (await fetch("/api/evidence")).json()) as { gateway: string };
      const res = await fetch(`${gateway}/ipfs/${cid}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`Gateway answered ${res.status}`);
      const isJson = res.headers.get("content-type")?.includes("json");
      return { gateway, manifest: isJson ? parseManifest(await res.json()) : null };
    },
  });

  return (
    <Card title="Evidence">
      {!valid ? (
        <p className="text-sm text-zinc-500">The claimant didn&apos;t give a valid IPFS CID, so there is nothing to show.</p>
      ) : isPending ? (
        <p className="text-sm text-zinc-500">Loading from IPFS…</p>
      ) : data?.manifest ? (
        <ul className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
          {data.manifest.files.map((f, i) => {
            const href = `${data.gateway}/ipfs/${f.cid}`;
            return (
              <li key={i} className="text-sm">
                <a href={href} target="_blank" rel="noreferrer" className="block hover:underline">
                  {f.type.startsWith("image/") && (
                    // eslint-disable-next-line @next/next/no-img-element -- served by the IPFS gateway, not this site
                    <img src={href} alt={f.name} className="mb-1 h-48 w-full rounded-lg bg-zinc-100 object-contain dark:bg-zinc-800" />
                  )}
                  {f.name}
                </a>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm">
          {isError ? "Couldn't load this from the gateway. " : "This wasn't uploaded through Mutua, so there's no preview. "}
          <a className="underline" href={`https://ipfs.io/ipfs/${cid}`} target="_blank" rel="noreferrer">
            Try it on ipfs.io
          </a>
        </p>
      )}
    </Card>
  );
}
