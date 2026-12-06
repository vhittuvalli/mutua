"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { botEvidence, type BotEvidence } from "@/lib/bots/evidence";
import { fileProblem, FILE_TYPES, isCid, parseManifest, uploadEvidence } from "@/lib/evidence";
import { Icon } from "./icons";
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

  const pick = (picked: File[]) => {
    setFiles(picked);
    setError(fileProblem(picked));
    setState("idle");
  };
  const uploading = state === "uploading";

  return (
    <div className="text-[15px]">
      <label className="font-medium" htmlFor="evidence-files">
        Photos and police report
      </label>
      <div
        className="relative mt-1.5 flex flex-col items-center gap-1 rounded-xl border-2 border-dashed border-control p-4 text-center transition-colors focus-within:border-brand-text hover:border-brand-text hover:bg-brand-soft"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (!uploading) pick(Array.from(e.dataTransfer.files));
        }}
      >
        <Icon name="upload" className="size-6 text-brand-text" />
        <span className="font-semibold">{files.length > 0 ? "Choose different files" : "Choose files or drop them here"}</span>
        <span className="text-sm text-muted">Up to 5 files, 5 MB each: JPEG, PNG, WebP, PDF</span>
        {/* Invisible, over the whole box: the box is the file picker. */}
        <input
          id="evidence-files"
          type="file"
          multiple
          accept={FILE_TYPES.join(",")}
          disabled={uploading}
          className="absolute inset-0 cursor-pointer opacity-0"
          onChange={(e) => {
            pick(Array.from(e.target.files ?? []));
            e.target.value = ""; // so picking the same file again still counts as a change
          }}
        />
      </div>
      {files.length > 0 && (
        <ul className="mt-2 text-sm">
          {files.map((f, i) => (
            <li key={i} className="flex justify-between gap-3 py-1">
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 text-muted">{Math.max(1, Math.round(f.size / 1024)).toLocaleString("en-US")} KB</span>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="mt-2 text-sm text-bad-text" role="alert">
          {error}
        </p>
      )}
      {state === "done" ? (
        <p className="mt-2 flex items-center gap-2 text-sm font-medium text-brand-text">
          <Icon name="check" /> <span>Uploaded. The CID is filled in.</span>
        </p>
      ) : (
        files.length > 0 &&
        fileProblem(files) === null && (
          <Button type="button" className="mt-2 w-full" disabled={uploading} onClick={upload}>
            {uploading ? "Uploading…" : "Upload to IPFS"}
          </Button>
        )
      )}
      <p className="mt-2 text-sm text-muted">
        IPFS is public and copies can outlive this site, in sandbox mode too: don&apos;t upload anything private.
      </p>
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
      <p className="mb-3 text-lg">“{evidence.statement}”</p>
      <Row label="Police report">{evidence.policeReport}</Row>
      <Row label="Photos">{evidence.photos}</Row>
      <Row label="Repair estimate">{evidence.estimate}</Row>
      <p className="mt-3 text-sm text-muted">Made up by a sandbox bot, and kept in this tab rather than on IPFS.</p>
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
        <p className="text-muted">The claimant didn&apos;t give a valid IPFS CID, so there is nothing to show.</p>
      ) : isPending ? (
        <p className="text-muted">Loading from IPFS…</p>
      ) : data?.manifest ? (
        <ul className="grid gap-4 sm:grid-cols-2 md:grid-cols-3">
          {data.manifest.files.map((f, i) => {
            const href = `${data.gateway}/ipfs/${f.cid}`;
            return (
              <li key={i} className="text-sm">
                <a href={href} target="_blank" rel="noreferrer" className="block hover:underline">
                  {f.type.startsWith("image/") && (
                    // eslint-disable-next-line @next/next/no-img-element -- served by the IPFS gateway, not this site
                    <img src={href} alt={f.name} className="mb-1 h-48 w-full rounded-lg bg-sunken object-contain" />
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
