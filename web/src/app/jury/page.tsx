"use client";

import Link from "next/link";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { Button, Card, Notice, Row, StatusBadge, TextLink, TxStatus } from "@/components/ui";
import { claims, pool, STATUS, usdc } from "@/lib/contracts";
import { usd } from "@/lib/format";
import { useTx } from "@/lib/useTx";

const STAKE = 50_000_000n; // Claims.JUROR_STAKE: $50

export default function JuryPage() {
  const { address } = useConnection();
  if (!address) return <Notice>Connect your wallet to serve on juries.</Notice>;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Jury duty</h1>
      <Staking address={address} />
      <MyJuries address={address} />
    </div>
  );
}

function Staking({ address }: { address: `0x${string}` }) {
  const { data } = useReadContracts({
    contracts: [
      { ...claims, functionName: "isJuror", args: [address] },
      { ...claims, functionName: "stakeOf", args: [address] },
      { ...claims, functionName: "activeAssignments", args: [address] },
      { ...pool, functionName: "isCovered", args: [address] },
      { ...usdc, functionName: "allowance", args: [address, claims.address] },
      { ...usdc, functionName: "balanceOf", args: [address] },
    ],
  });
  const [isJuror, stake, busyJuries, covered, allowance, balance] = (data ?? []).map((r) => r.result) as [
    boolean | undefined,
    bigint | undefined,
    bigint | undefined,
    boolean | undefined,
    bigint | undefined,
    bigint | undefined,
  ];
  const { write, run, tx, busy } = useTx();

  const pay = (amount: bigint, label: string, call: () => Promise<`0x${string}`>, done: string) => {
    const steps = [];
    if ((allowance ?? 0n) < amount) {
      steps.push({ label: "Approving stake", send: () => write({ ...usdc, functionName: "approve", args: [claims.address, amount] }) });
    }
    steps.push({ label, send: call });
    run(steps, done);
  };

  return (
    <Card title="Your stake">
      <p className="mb-4 text-sm text-zinc-600 dark:text-zinc-400">
        Jurors lock a {usd(STAKE, 0)} stake and are drawn at random for claims. Vote with the majority and earn $5
        (plus a share of the claimant&apos;s bond when a fake is caught); vote against it or skip and lose $10 of stake.
      </p>
      {isJuror ? (
        <>
          <Row label="Status">Registered juror</Row>
          <Row label="Stake">{usd(stake)}</Row>
          <Row label="Open juries">{busyJuries?.toString() ?? "…"}</Row>
          {stake !== undefined && stake < STAKE && (
            <p className="mt-3 text-sm text-amber-700">Your stake is below {usd(STAKE, 0)}, so you won&apos;t be picked until you top up.</p>
          )}
          <div className="mt-4 flex gap-2">
            {stake !== undefined && stake < STAKE && (
              <Button disabled={busy} onClick={() => pay(STAKE - stake, "Topping up", () => write({ ...claims, functionName: "topUpStake" }), "Stake topped up.")}>
                Top up {usd(STAKE - stake)}
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={busy || (busyJuries ?? 0n) > 0n}
              title={(busyJuries ?? 0n) > 0n ? "Finish your open juries first" : undefined}
              onClick={() => run([{ label: "Unstaking", send: () => write({ ...claims, functionName: "unregisterJuror" }) }], "Stake returned.")}
            >
              Stop being a juror
            </Button>
          </div>
        </>
      ) : covered === false ? (
        <p className="text-sm">
          Only covered members can be jurors (they have money in the pool, so a reason to reject fraud).{" "}
          <TextLink href="/join">Join first →</TextLink>
        </p>
      ) : (
        <Button
          disabled={busy || (balance ?? 0n) < STAKE}
          onClick={() => pay(STAKE, "Registering", () => write({ ...claims, functionName: "registerJuror" }), "You're a juror. You'll be drawn for future claims.")}
        >
          Stake {usd(STAKE, 0)} and register
        </Button>
      )}
      <TxStatus tx={tx} />
    </Card>
  );
}

function MyJuries({ address }: { address: `0x${string}` }) {
  const { data: count } = useReadContract({ ...claims, functionName: "claimCount" });
  const ids = Array.from({ length: Number(count ?? 0n) }, (_, i) => BigInt(i + 1));
  const { data } = useReadContracts({
    contracts: ids.flatMap((id) => [
      { ...claims, functionName: "getJury", args: [id] } as const,
      { ...claims, functionName: "getClaim", args: [id] } as const,
    ]),
  });
  const mine = ids
    .map((id, i) => {
      const jury = data?.[2 * i]?.result as readonly [readonly `0x${string}`[], ...unknown[]] | undefined;
      const claim = data?.[2 * i + 1]?.result as { status: number } | undefined;
      return { id, jury: jury?.[0] ?? [], status: claim?.status };
    })
    .filter((c) => c.jury.some((j) => j.toLowerCase() === address.toLowerCase()))
    .reverse();

  return (
    <Card title="Your juries">
      {mine.length === 0 ? (
        <p className="text-sm text-zinc-500">You haven&apos;t been drawn for a claim yet.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {mine.map((c) => (
            <li key={c.id.toString()} className="flex items-center justify-between">
              <Link href={`/claims/${c.id}`} className="font-medium text-emerald-700 hover:underline dark:text-emerald-400">
                Claim #{c.id.toString()}
              </Link>
              {c.status !== undefined && <StatusBadge status={STATUS[c.status]} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
