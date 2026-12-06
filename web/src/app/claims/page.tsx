"use client";

import Link from "next/link";
import { useState } from "react";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { EvidenceUpload } from "@/components/Evidence";
import { AddressLink, Button, Card, Field, inputClass, Notice, StatusBadge, TextLink, TxStatus } from "@/components/ui";
import { claims, pool, STATUS, usdc } from "@/lib/contracts";
import { date, parseUsd, toDatetimeLocal, usd } from "@/lib/format";
import { mode } from "@/lib/mode";
import { useNow, useTx } from "@/lib/useTx";

export default function ClaimsPage() {
  const { address } = useConnection();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Claims</h1>
      {address && <FileClaim address={address} />}
      <ClaimList />
    </div>
  );
}

function ClaimList() {
  const { data: count } = useReadContract({ ...claims, functionName: "claimCount" });
  const ids = Array.from({ length: Number(count ?? 0n) }, (_, i) => BigInt(Number(count) - i)); // newest first
  const { data } = useReadContracts({
    contracts: ids.map((id) => ({ ...claims, functionName: "getClaim", args: [id] }) as const),
  });
  return (
    <Card title="All claims">
      {ids.length === 0 ? (
        <p className="text-sm text-zinc-500">No claims yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-zinc-500">
            <tr>
              <th className="py-2">#</th>
              <th>Claimant</th>
              <th>Filed</th>
              <th className="text-right">Amount</th>
              <th className="text-right">Status</th>
            </tr>
          </thead>
          <tbody>
            {ids.map((id, i) => {
              const c = data?.[i]?.result;
              return (
                <tr key={id.toString()} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="py-2">
                    <Link className="font-medium text-emerald-700 hover:underline dark:text-emerald-400" href={`/claims/${id}`}>
                      {id.toString()}
                    </Link>
                  </td>
                  <td>{c && <AddressLink address={c.claimant} />}</td>
                  <td>{c && date(c.filedAt)}</td>
                  <td className="text-right tabular-nums">{c && usd(c.amount)}</td>
                  <td className="text-right">{c && <StatusBadge status={STATUS[c.status]} />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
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
      <Notice>
        Only members can file claims. <TextLink href="/join">Join the pool →</TextLink>
      </Notice>
    );
  }
  if (openClaim !== 0n) {
    return (
      <Notice>
        You have an open claim (<TextLink href={`/claims/${openClaim}`}>#{openClaim.toString()}</TextLink>). You can
        file another once it&apos;s decided.
      </Notice>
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
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="When did it happen?" hint="Coverage is checked against the chain's clock.">
          <div className="flex gap-2">
            <input type="datetime-local" step="1" className={inputClass} value={when} onChange={(e) => setWhen(e.target.value)} />
            <Button type="button" variant="secondary" onClick={() => setWhen(toDatetimeLocal(now))} title="The chain's current time">
              Now
            </Button>
          </div>
        </Field>
        <Field label="Amount ($)" hint={`Bond: ${bond !== undefined && amt ? usd(bond) : "10% of the claim, max $1,000"}`}>
          <input className={inputClass} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1500" inputMode="decimal" />
        </Field>
        <Field label="Evidence (IPFS CID)" hint="Filled in when you upload files below, or paste your own.">
          <input className={`${inputClass} font-mono`} value={cid} onChange={(e) => setCid(e.target.value)} placeholder="bafy…" />
        </Field>
      </div>
      <EvidenceUpload onUploaded={setCid} />
      {errors.length > 0 && (
        <ul className="mt-3 list-disc pl-5 text-sm text-red-600">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-zinc-500">
        The bond comes back if your claim is approved. If the jury denies it, the bond goes to the jurors who voted
        deny. That&apos;s what pays them to check the evidence carefully.
      </p>
      {mode === "sandbox" && (
        <p className="mt-1 text-xs text-zinc-500">
          Bots can&apos;t see photos. They tend to approve your claim if it has a valid CID and asks for no more than a
          quarter of your car&apos;s value.
        </p>
      )}
      <Button className="mt-3" onClick={file} disabled={!ready || busy}>
        File claim
      </Button>
      <TxStatus tx={tx} />
    </Card>
  );
}
