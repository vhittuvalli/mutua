"use client";

import { useState } from "react";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { Button, Card, Field, inputClass, Notice, Row, Stat, TextLink, TxStatus } from "@/components/ui";
import { claims, pool, usdc } from "@/lib/contracts";
import { countdown, date, pct, usd } from "@/lib/format";
import { useNow, useTx } from "@/lib/useTx";

export default function Dashboard() {
  const { address } = useConnection();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Peer-to-peer car insurance</h1>
        <p className="mt-2 max-w-3xl text-zinc-600 dark:text-zinc-400">
          Members pool their premiums in a smart contract. When someone files a claim, a random jury of other
          members decides it. At the end of the year, half of any surplus goes back to members, weighted by how
          safely they drove.
        </p>
      </div>
      <PoolStats />
      {address ? (
        <>
          <Wallet address={address} />
          <Membership address={address} />
        </>
      ) : (
        <Notice>Connect a browser wallet (MetaMask, Coinbase Wallet…) on Base Sepolia to join the pool.</Notice>
      )}
    </div>
  );
}

function PoolStats() {
  const { data } = useReadContracts({
    contracts: [
      { ...pool, functionName: "poolBalance" },
      { ...pool, functionName: "availableBalance" },
      { ...pool, functionName: "reservedForRefunds" },
      { ...pool, functionName: "memberCount" },
      { ...claims, functionName: "jurorCount" },
      { ...claims, functionName: "claimCount" },
    ],
  });
  const [balance, available, reserved, members, jurors, claimCount] = (data ?? []).map((r) => r.result);
  return (
    <Card title="The pool">
      <div className="grid grid-cols-2 gap-5 sm:grid-cols-3">
        <Stat label="Pool balance" value={usd(balance)} />
        <Stat label="Available for claims" value={usd(available)} hint={`${usd(reserved)} reserved for refunds`} />
        <Stat label="Members" value={members?.toString() ?? "…"} />
        <Stat label="Jurors" value={jurors?.toString() ?? "…"} />
        <Stat label="Claims filed" value={claimCount?.toString() ?? "…"} />
      </div>
    </Card>
  );
}

function Wallet({ address }: { address: `0x${string}` }) {
  const { data: balance } = useReadContract({ ...usdc, functionName: "balanceOf", args: [address] });
  const { write, run, tx, busy } = useTx();
  return (
    <Card
      title="Your test dollars"
      actions={
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            run(
              [{ label: "Minting $1,000", send: () => write({ ...usdc, functionName: "mint", args: [address, 1_000_000_000n] }) }],
              "Added $1,000 of mUSDC to your wallet.",
            )
          }
        >
          Get $1,000 of mUSDC
        </Button>
      }
    >
      <Stat label="mUSDC balance" value={usd(balance)} hint="Test stablecoin for this demo. Anyone can mint it." />
      <TxStatus tx={tx} />
    </Card>
  );
}

function Membership({ address }: { address: `0x${string}` }) {
  const now = useNow();
  const { data: epoch } = useReadContract({ ...pool, functionName: "currentEpoch" });
  const { data } = useReadContracts({
    contracts: [
      { ...pool, functionName: "getMember", args: [address] },
      { ...pool, functionName: "premiumFor", args: [address] },
      { ...pool, functionName: "historyMultiplierBps", args: [address] },
      { ...pool, functionName: "safetyScore", args: [epoch ?? 0n, address] },
      { ...usdc, functionName: "allowance", args: [address, pool.address] },
    ],
    query: { enabled: epoch !== undefined },
  });
  const member = data?.[0].result;
  const premium = data?.[1].result;
  const history = data?.[2].result;
  const score = data?.[3].result;
  const allowance = data?.[4].result ?? 0n;

  const [months, setMonths] = useState("1");
  const { write, run, tx, busy } = useTx();

  if (!member) return <Card title="Your membership">Loading…</Card>;
  if (!member.active) {
    return (
      <Card title="Your membership">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          You&apos;re not a member yet. <TextLink href="/join">Register your car to join →</TextLink>
        </p>
      </Card>
    );
  }

  const covered = Number(member.paidUntil) > now;
  const n = BigInt(months);
  const cost = premium !== undefined ? premium * n : undefined;
  const pay = () => {
    if (cost === undefined) return;
    const steps = [];
    if (allowance < cost) {
      steps.push({ label: "Approving payment", send: () => write({ ...usdc, functionName: "approve", args: [pool.address, cost] }) });
    }
    steps.push({ label: `Paying ${months} month(s)`, send: () => write({ ...pool, functionName: "payPremium", args: [n] }) });
    run(steps, "Premium paid. Your coverage is extended.");
  };

  return (
    <Card title="Your membership">
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <Row label="Car">
            {member.car.year} {member.car.make} {member.car.model}
          </Row>
          <Row label="Car value">{usd(member.car.value, 0)}</Row>
          <Row label="Coverage">
            {covered ? (
              <span className="text-emerald-600">
                Covered until {date(member.paidUntil)} ({countdown(member.paidUntil, now)} left)
              </span>
            ) : (
              <span className="text-red-600">Lapsed since {date(member.paidUntil)}</span>
            )}
          </Row>
          <Row label="Total paid">{usd(member.totalPaid)}</Row>
        </div>
        <div>
          <Row label="Safety score this year">{pct(score)}</Row>
          <Row label="Price multiplier (last year)">{history !== undefined ? `${(Number(history) / 10_000).toFixed(2)}×` : "…"}</Row>
          <Row label="Your premium">{usd(premium)} / month</Row>
          <div className="mt-4 flex items-end gap-2">
            <Field label="Pay ahead">
              <select className={inputClass} value={months} onChange={(e) => setMonths(e.target.value)}>
                {Array.from({ length: 12 }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1} month{i ? "s" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <Button onClick={pay} disabled={busy || cost === undefined}>
              Pay {usd(cost)}
            </Button>
          </div>
          <p className="mt-2 text-xs text-zinc-500">Coverage can be prepaid up to 12 months ahead.</p>
        </div>
      </div>
      <TxStatus tx={tx} />
    </Card>
  );
}
