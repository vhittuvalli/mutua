"use client";

import Link from "next/link";
import { useState } from "react";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { BalanceChart, RefundChart } from "@/components/charts";
import { ClaimList } from "@/components/ClaimList";
import { ConnectPrompt } from "@/components/Header";
import { Icon } from "@/components/icons";
import { Timeline } from "@/components/Timeline";
import { Button, ButtonLink, Card, Field, inputClass, PageTitle, Row, Stat, TxStatus, WithAction } from "@/components/ui";
import { useSimulationRecord } from "@/lib/bots/simulation";
import { claims, pool, usdc } from "@/lib/contracts";
import { countdown, date, pct, usd } from "@/lib/format";
import { useNow, useTx } from "@/lib/useTx";

export default function Dashboard() {
  const { address } = useConnection();
  return (
    <>
      <PageTitle title="Car insurance run by its members">
        Members pool their premiums. Random juries of members decide claims. Safe drivers get money back.
      </PageTitle>
      <WithAction
        actionFirst
        action={
          address ? (
            <>
              <Membership address={address} />
              <Wallet address={address} />
            </>
          ) : (
            <ConnectPrompt title="Get covered" />
          )
        }
      >
        <PoolStats />
        <RefundsByScore />
        <ClaimList latest={5} />
        <Timeline />
        <HowItWorks />
      </WithAction>
    </>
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
    <Card>
      <h2 className="text-muted">Pool balance</h2>
      <p className="mt-1 text-5xl font-semibold tracking-tight">{usd(balance)}</p>
      <p className="mt-2 text-muted">
        {usd(available)} available for claims, {usd(reserved)} reserved for refunds
      </p>
      <BalanceHistory balance={balance} />
      <div className="mt-6 grid grid-cols-3 gap-4 border-t border-line pt-5">
        <Stat label="Members" value={members?.toString() ?? "…"} />
        <Stat label="Jurors" value={jurors?.toString() ?? "…"} />
        <Stat label="Claims filed" value={claimCount?.toString() ?? "…"} />
      </div>
    </Card>
  );
}

/** Sandbox only: the live contracts' history would take an indexer to read. */
function BalanceHistory({ balance }: { balance?: bigint }) {
  const now = useNow();
  const record = useSimulationRecord();
  if (!record || balance === undefined) return null;
  // The record is only written while skipping, so add the balance right now.
  const last = record.balances[record.balances.length - 1];
  const points = [...record.balances, { time: Math.max(now, last.time), balance }];
  if (points[points.length - 1].time - points[0].time < 43_200) {
    return <p className="mt-5 rounded-xl bg-sunken p-4">Skip ahead with the buttons at the top to see the balance change over time.</p>;
  }
  return (
    <div className="mt-5">
      <BalanceChart points={points} />
    </div>
  );
}

function RefundsByScore() {
  const refunds = useSimulationRecord()?.refunds ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  if (refunds.length === 0) return null;
  const names = refunds.map((r) => `Year ${r.year + 1}`);
  const name = picked ?? names[names.length - 1];
  return (
    <Card
      title={`Safer drivers get more back${names.length === 1 ? `: ${name.toLowerCase()}` : ""}`}
      actions={
        names.length > 1 && (
          <select
            aria-label="Policy year"
            className="min-h-9 rounded-xl border border-control bg-card px-3 text-base"
            value={name}
            onChange={(e) => setPicked(e.target.value)}
          >
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        )
      }
    >
      <RefundChart members={refunds[names.indexOf(name)].members} />
    </Card>
  );
}

const STEPS = [
  ["/join", "shield", "Join", "Register your car and pay a monthly premium into the pool."],
  ["/claims", "claim", "Claim", "Had an accident? File it with photos and a refundable bond."],
  ["/jury", "jury", "Judge", "Stake $50 to serve on juries and earn money for careful votes."],
  ["/refunds", "refund", "Get money back", "Half of each year's surplus goes back, most to safe drivers."],
] as const;

function HowItWorks() {
  return (
    <Card title="How it works">
      <ul className="-mx-3 -mb-3 grid sm:grid-cols-2">
        {STEPS.map(([href, icon, title, text]) => (
          <li key={href}>
            <Link href={href} className="flex h-full gap-3 rounded-xl p-3 transition-colors hover:bg-sunken">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-text">
                <Icon name={icon} />
              </span>
              <span>
                <span className="font-semibold">{title}</span>
                <span className="block text-sm text-muted">{text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Wallet({ address }: { address: `0x${string}` }) {
  const { data: balance } = useReadContract({ ...usdc, functionName: "balanceOf", args: [address] });
  const { write, run, tx, busy } = useTx();
  return (
    <Card title="Your cash">
      <Stat label="mUSDC, a test stablecoin with no real value" value={usd(balance)} />
      <Button
        variant="secondary"
        className="mt-4 w-full"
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
      <Card title="Get covered">
        <p className="text-muted">You&apos;re not a member yet. Register your car to join; an $18,000 car costs $23 a month.</p>
        <ButtonLink href="/join" className="mt-4 w-full">
          Join the pool
        </ButtonLink>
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
    <Card
      title="Your coverage"
      actions={
        <span className={`rounded-md px-2 py-1 text-xs font-semibold ${covered ? "bg-brand-soft text-brand-text" : "bg-bad-soft text-bad-text"}`}>
          {covered ? "Covered" : "Lapsed"}
        </span>
      }
    >
      <p className="text-xl font-semibold">
        {member.car.year} {member.car.make} {member.car.model}
      </p>
      <p className={covered ? "text-muted" : "text-bad-text"}>
        {covered ? `${countdown(member.paidUntil, now)} left, until ${date(member.paidUntil)}` : `Not insured since ${date(member.paidUntil)}`}
      </p>
      <div className="mt-4">
        <Row label="Car value">{usd(member.car.value, 0)}</Row>
        <Row label="Safety score this year">{pct(score)}</Row>
        <Row label="Price multiplier">{history !== undefined ? `${(Number(history) / 10_000).toFixed(2)}×` : "…"}</Row>
        <Row label="Premium">{usd(premium)} / month</Row>
        <Row label="Paid so far">{usd(member.totalPaid)}</Row>
      </div>
      <div className="mt-4 space-y-3">
        <Field label={covered ? "Pay ahead" : "Renew for"} hint="Coverage can be prepaid up to 12 months ahead.">
          <select className={inputClass} value={months} onChange={(e) => setMonths(e.target.value)}>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1} month{i ? "s" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Button className="w-full" onClick={pay} disabled={busy || cost === undefined}>
          Pay {usd(cost)}
        </Button>
      </div>
      <TxStatus tx={tx} />
    </Card>
  );
}
