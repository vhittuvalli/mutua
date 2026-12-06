"use client";

import { useState } from "react";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { ClaimList } from "@/components/ClaimList";
import { EvidenceUpload } from "@/components/Evidence";
import { ConnectPrompt } from "@/components/Header";
import { Button, ButtonLink, Card, Field, FormProblems, inputClass, MoneyInput, PageTitle, TxStatus, WithAction } from "@/components/ui";
import { claims, pool, usdc } from "@/lib/contracts";
import { date, parseUsd, toDatetimeLocal, usd } from "@/lib/format";
import { mode } from "@/lib/mode";
import { useNow, useTx } from "@/lib/useTx";

export default function ClaimsPage() {
  const { address } = useConnection();
  return (
    <>
      <PageTitle title="Claims">Every claim is public, and decided by five randomly drawn members.</PageTitle>
      <WithAction actionFirst action={address ? <FileClaim address={address} /> : <ConnectPrompt title="File a claim" />}>
        <ClaimList />
      </WithAction>
    </>
  );
}

const MAX_REPORT_DELAY = 30 * 86400;

function FileClaim({ address }: { address: `0x${string}` }) {
  const now = useNow();
  const [when, setWhen] = useState("");
  const [amount, setAmount] = useState("");
  const [cid, setCid] = useState("");
  const amt = parseUsd(amount);

  const { data } = useReadContracts({
    contracts: [
      { ...pool, functionName: "getMember", args: [address] },
      { ...claims, functionName: "openClaimOf", args: [address] },
      { ...usdc, functionName: "balanceOf", args: [address] },
      { ...usdc, functionName: "allowance", args: [address, claims.address] },
    ],
  });
  const member = data?.[0].result;
  const openClaim = data?.[1].result ?? 0n;
  const balance = data?.[2].result ?? 0n;
  const allowance = data?.[3].result ?? 0n;
  const { data: bond } = useReadContract({
    ...claims,
    functionName: "bondFor",
    args: [amt ?? 0n],
    query: { enabled: amt !== null },
  });
  const { write, run, tx, busy } = useTx();

  if (!member) return null;
  if (!member.active) {
    return (
      <Card title="File a claim">
        <p className="text-muted">Only members can file claims.</p>
        <ButtonLink href="/join" className="mt-4 w-full">
          Join the pool
        </ButtonLink>
      </Card>
    );
  }
  if (openClaim !== 0n) {
    return (
      <Card title="You have an open claim">
        <p className="text-muted">You can file another once it&apos;s decided.</p>
        <ButtonLink href={`/claims/${openClaim}`} className="mt-4 w-full">
          Open claim #{openClaim.toString()}
        </ButtonLink>
      </Card>
    );
  }

  const accident = when ? Math.floor(new Date(when).getTime() / 1000) : undefined;
  // Mirrors Pool.wasCoveredAt: the current coverage stretch, or the one before a lapse.
  const coveredAt = (t: number) =>
    (Number(member.coveredSince) <= t && t < Number(member.paidUntil)) ||
    (Number(member.prevCoveredSince) <= t && t < Number(member.prevPaidUntil));
  const errors = [
    accident !== undefined && accident > now && "The accident can't be in the future.",
    accident !== undefined &&
      accident <= now &&
      !coveredAt(accident) &&
      `You weren't covered then: your current coverage started ${date(member.coveredSince)}.`,
    accident !== undefined && now - accident > MAX_REPORT_DELAY && "Claims must be filed within 30 days of the accident.",
    amount && !amt && "Enter the repair cost in dollars, e.g. 1500.",
    amt !== null && amt > member.car.value && `Can't exceed your car's registered value (${usd(member.car.value, 0)}).`,
    bond !== undefined && balance < bond && `You need ${usd(bond)} of mUSDC for the bond.`,
  ].filter(Boolean) as string[];
  const ready = accident !== undefined && amt && amt > 0n && cid.trim() && bond !== undefined && errors.length === 0;

  const file = () => {
    if (!ready) return;
    const steps = [];
    if (bond > 0n && allowance < bond) {
      steps.push({ label: "Approving bond", send: () => write({ ...usdc, functionName: "approve", args: [claims.address, bond] }) });
    }
    steps.push({
      label: "Filing claim",
      send: () => write({ ...claims, functionName: "fileClaim", args: [BigInt(accident), amt, cid.trim()] }),
    });
    run(steps, "Claim filed. Next, a jury is drawn: open the claim to continue.");
  };

  return (
    <Card title="File a claim">
      <div className="space-y-5">
        <Field label="Repair cost" hint={`Bond: ${bond !== undefined && amt ? usd(bond) : "10% of the claim, max $1,000"}`}>
          <MoneyInput value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1500" />
        </Field>
        <Field label="When did it happen?">
          <div className="flex gap-2">
            <input type="datetime-local" step="1" className={inputClass} value={when} onChange={(e) => setWhen(e.target.value)} />
            <Button type="button" variant="secondary" onClick={() => setWhen(toDatetimeLocal(now))} title="The chain's current time">
              Now
            </Button>
          </div>
        </Field>
        <EvidenceUpload onUploaded={setCid} />
        <Field label="Evidence (IPFS CID)" hint="Filled in when you upload files above, or paste your own.">
          <input className={`${inputClass} font-mono`} value={cid} onChange={(e) => setCid(e.target.value)} placeholder="bafy…" />
        </Field>
        <div className="space-y-3">
          <Button className="w-full" onClick={file} disabled={!ready || busy}>
            File claim
          </Button>
          <FormProblems errors={errors} missing={[!amount && "repair cost", !when && "time of the accident", !cid.trim() && "evidence"]} />
        </div>
      </div>
      <TxStatus tx={tx} />
      <p className="mt-4 text-sm text-muted">
        The bond comes back if your claim is approved. If it&apos;s denied, the jurors who voted deny share it: that&apos;s
        what pays them to check the evidence carefully.
      </p>
      {mode === "sandbox" && (
        <p className="mt-2 text-sm text-muted">
          Bots can&apos;t see photos. They tend to approve your claim if it has a valid CID and asks for no more than a
          quarter of your car&apos;s value.
        </p>
      )}
    </Card>
  );
}
