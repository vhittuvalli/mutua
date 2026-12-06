"use client";

import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { ConnectPrompt } from "@/components/Header";
import { Button, Card, PageTitle, Row, Stat, TxStatus } from "@/components/ui";
import { pool } from "@/lib/contracts";
import { countdown, date, pct, usd } from "@/lib/format";
import { useNow, useTx } from "@/lib/useTx";

const EPOCH = 360 * 86400; // Pool.EPOCH_LENGTH

export default function RefundsPage() {
  const { address } = useConnection();
  const { data: epoch } = useReadContract({ ...pool, functionName: "currentEpoch" });
  if (!address) return <ConnectPrompt title="See your refunds" />;
  if (epoch === undefined) return <p className="text-muted">Loading…</p>;
  const past = Array.from({ length: Number(epoch) }, (_, i) => BigInt(Number(epoch) - 1 - i));
  return (
    <>
      <PageTitle title="Year-end refunds">
        Each policy year (360 days), half of the surplus goes back to members. Your share is your premiums × your safety
        score², so safe drivers get the most. Collect within 90 days of the year being closed.
      </PageTitle>
      <div className="space-y-6">
        {past.map((e) => (
          <PastYear key={e.toString()} address={address} epoch={e} />
        ))}
        <ThisYear address={address} epoch={epoch} />
      </div>
    </>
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
      <p className="text-muted">Your refund if the year ended today</p>
      <p className="mt-1 text-4xl font-semibold tracking-tight">{usd(estimate)}</p>
      <p className="mt-2 text-muted">
        From a pot of about {usd(pot)}.{ends !== undefined && ` The year closes in ${countdown(ends, now)}, on ${date(ends)}.`}
      </p>
      <div className="mt-6 grid grid-cols-2 gap-5 border-t border-line pt-5 sm:grid-cols-4">
        <Stat label="Your premiums" value={usd(mine)} />
        <Stat label="Your safety score" value={pct(score)} />
        <Stat label="Pool premiums" value={usd(premiums)} />
        <Stat label="Claims and rewards paid" value={usd(payouts)} />
      </div>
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
          <p className="text-muted">This year is over but hasn&apos;t been closed yet. Anyone can close it, which sets the refund pot aside.</p>
          <Button className="mt-3" disabled={busy} onClick={() => send("Closing the year", () => write({ ...pool, functionName: "finalizeEpoch", args: [epoch] }), "Year closed. Refunds can be collected.")}>
            Close year {Number(epoch) + 1}
          </Button>
        </>
      ) : (
        <>
          <p className="text-muted">Your refund</p>
          <p className="mb-3 mt-1 text-4xl font-semibold tracking-tight">{usd(share)}</p>
          <Row label="Everyone's refunds together">{usd(pot)}</Row>
          <Row label="Your safety score">{pct(score)}</Row>
          <Row label="Collect by">{date(deadline)}</Row>
          <div className="mt-4">
            {claimed ? (
              <p className="font-medium text-brand-text">You collected this refund.</p>
            ) : open && share > 0n ? (
              <Button disabled={busy} onClick={() => send("Collecting refund", () => write({ ...pool, functionName: "claimRefund", args: [epoch] }), "Refund collected.")}>
                Collect {usd(share)}
              </Button>
            ) : !open && !released ? (
              <Button variant="secondary" disabled={busy} onClick={() => send("Returning unclaimed refunds", () => write({ ...pool, functionName: "releaseUnclaimedRefunds", args: [epoch] }), "Unclaimed refunds returned to the pool.")}>
                Return unclaimed refunds to the pool
              </Button>
            ) : (
              <p className="text-muted">{share === 0n ? "No refund for you this year." : "The collection window has closed."}</p>
            )}
          </div>
        </>
      )}
      <TxStatus tx={tx} />
    </Card>
  );
}
