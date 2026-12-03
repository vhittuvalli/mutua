"use client";

import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { Button, Card, Notice, Row, Stat, TxStatus } from "@/components/ui";
import { pool } from "@/lib/contracts";
import { countdown, date, pct, usd } from "@/lib/format";
import { useNow, useTx } from "@/lib/useTx";

const EPOCH = 360 * 86400; // Pool.EPOCH_LENGTH

export default function RefundsPage() {
  const { address } = useConnection();
  const { data: epoch } = useReadContract({ ...pool, functionName: "currentEpoch" });
  if (!address) return <Notice>Connect your wallet to see your refunds.</Notice>;
  if (epoch === undefined) return <p className="text-sm text-zinc-500">Loading…</p>;
  const past = Array.from({ length: Number(epoch) }, (_, i) => BigInt(Number(epoch) - 1 - i));
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Year-end refunds</h1>
      <p className="max-w-3xl text-zinc-600 dark:text-zinc-400">
        Each policy year (360 days), half of the surplus (premiums minus payouts) goes back to members. Your share
        is your premiums × your safety score², so safe drivers get the most back. After a year is closed, refunds
        must be collected within 90 days.
      </p>
      <ThisYear address={address} epoch={epoch} />
      {past.map((e) => (
        <PastYear key={e.toString()} address={address} epoch={e} />
      ))}
    </div>
  );
}

function ThisYear({ address, epoch }: { address: `0x${string}`; epoch: bigint }) {
  const now = useNow();
  const { data } = useReadContracts({
    contracts: [
      { ...pool, functionName: "startTime" },
      { ...pool, functionName: "epochPremiums", args: [epoch] },
      { ...pool, functionName: "epochPayouts", args: [epoch] },
      { ...pool, functionName: "premiumsIn", args: [epoch, address] },
      { ...pool, functionName: "safetyScore", args: [epoch, address] },
      { ...pool, functionName: "refundWeight", args: [epoch, address] },
      { ...pool, functionName: "totalWeight", args: [epoch] },
    ],
  });
  const [start, premiums, payouts, mine, score, weight, total] = (data ?? []).map((r) => r.result as bigint | undefined);
  const ends = start !== undefined ? Number(start) + (Number(epoch) + 1) * EPOCH : undefined;
  const surplus = premiums !== undefined && payouts !== undefined ? (premiums > payouts ? premiums - payouts : 0n) : undefined;
  const pot = surplus !== undefined ? surplus / 2n : undefined;
  const estimate = pot !== undefined && weight !== undefined && total ? (pot * weight) / total : undefined;

  return (
    <Card title={`This year (year ${Number(epoch) + 1})`}>
      <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
        <Stat label="Pool premiums" value={usd(premiums)} />
        <Stat label="Claims & rewards paid" value={usd(payouts)} />
        <Stat label="Your premiums" value={usd(mine)} />
        <Stat label="Your safety score" value={pct(score)} />
      </div>
      <p className="mt-4 text-sm">
        If the year ended today, the refund pot would be about <strong>{usd(pot)}</strong> and your share about{" "}
        <strong>{usd(estimate)}</strong>.{" "}
        {ends !== undefined && (
          <span className="text-zinc-500">
            The year closes {date(ends)} ({countdown(ends, now)} from now).
          </span>
        )}
      </p>
    </Card>
  );
}

function PastYear({ address, epoch }: { address: `0x${string}`; epoch: bigint }) {
  const now = useNow();
  const { data } = useReadContracts({
    contracts: [
      { ...pool, functionName: "epochFinalized", args: [epoch] },
      { ...pool, functionName: "refundPot", args: [epoch] },
      { ...pool, functionName: "refundWeight", args: [epoch, address] },
      { ...pool, functionName: "totalWeight", args: [epoch] },
      { ...pool, functionName: "refundClaimed", args: [epoch, address] },
      { ...pool, functionName: "refundDeadline", args: [epoch] },
      { ...pool, functionName: "refundsReleased", args: [epoch] },
      { ...pool, functionName: "safetyScore", args: [epoch, address] },
    ],
  });
  const [finalized, pot, weight, total, claimed, deadline, released, score] = (data ?? []).map((r) => r.result) as [
    boolean | undefined,
    bigint | undefined,
    bigint | undefined,
    bigint | undefined,
    boolean | undefined,
    bigint | undefined,
    boolean | undefined,
    bigint | undefined,
  ];
  const { write, run, tx, busy } = useTx();
  const share = pot !== undefined && weight !== undefined && total ? (pot * weight) / total : 0n;
  const open = finalized && deadline !== undefined && now < Number(deadline);
  const send = (label: string, fn: () => Promise<`0x${string}`>, done: string) => run([{ label, send: fn }], done);

  return (
    <Card title={`Year ${Number(epoch) + 1}`}>
      {!finalized ? (
        <>
          <p className="text-sm">This year is over but hasn&apos;t been closed yet. Anyone can close it, which sets the refund pot aside.</p>
          <Button className="mt-3" disabled={busy} onClick={() => send("Closing the year", () => write({ ...pool, functionName: "finalizeEpoch", args: [epoch] }), "Year closed. Refunds can be collected.")}>
            Close year {Number(epoch) + 1}
          </Button>
        </>
      ) : (
        <>
          <Row label="Refund pot">{usd(pot)}</Row>
          <Row label="Your safety score">{pct(score)}</Row>
          <Row label="Your share">{usd(share)}</Row>
          <Row label="Collect by">{date(deadline)}</Row>
          <div className="mt-4">
            {claimed ? (
              <p className="text-sm text-emerald-600">You collected this refund.</p>
            ) : open && share > 0n ? (
              <Button disabled={busy} onClick={() => send("Collecting refund", () => write({ ...pool, functionName: "claimRefund", args: [epoch] }), "Refund collected.")}>
                Collect {usd(share)}
              </Button>
            ) : !open && !released ? (
              <Button variant="secondary" disabled={busy} onClick={() => send("Returning unclaimed refunds", () => write({ ...pool, functionName: "releaseUnclaimedRefunds", args: [epoch] }), "Unclaimed refunds returned to the pool.")}>
                Return unclaimed refunds to the pool
              </Button>
            ) : (
              <p className="text-sm text-zinc-500">{share === 0n ? "No refund for you this year." : "The collection window has closed."}</p>
            )}
          </div>
        </>
      )}
      <TxStatus tx={tx} />
    </Card>
  );
}
