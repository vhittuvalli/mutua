"use client";

import Link from "next/link";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { ConnectPrompt } from "@/components/Header";
import { Icon } from "@/components/icons";
import { Button, ButtonLink, Card, PageTitle, Row, StatusBadge, TextLink, TxStatus, WithAction } from "@/components/ui";
import { claims, pool, STATUS, usdc } from "@/lib/contracts";
import { usd } from "@/lib/format";
import { useTx } from "@/lib/useTx";

const STAKE = 50_000_000n; // Claims.JUROR_STAKE: $50

export default function JuryPage() {
  const { address } = useConnection();
  if (!address) return <ConnectPrompt title="Serve on juries" />;
  return (
    <>
      <PageTitle title="Jury duty">
        Jurors lock a {usd(STAKE, 0)} stake and are drawn at random to decide claims, five at a time.
      </PageTitle>
      <WithAction actionFirst action={<Staking address={address} />}>
        <MyJuries address={address} />
        <Card title="What a vote earns or costs">
          <Row label="Vote with the majority">Earn $5</Row>
          <Row label="Vote to deny, and the claim is denied">Also share the claimant&apos;s bond</Row>
          <Row label="Vote with the minority">Lose $10 of stake</Row>
          <Row label="Don't vote">Lose $10 of stake</Row>
        </Card>
      </WithAction>
    </>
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
  const { data: member } = useReadContract({ ...pool, functionName: "getMember", args: [address] });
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
      {isJuror ? (
        <>
          <Row label="Status">Registered juror</Row>
          <Row label="Stake">{usd(stake)}</Row>
          <Row label="Open juries">{busyJuries?.toString() ?? "…"}</Row>
          {stake !== undefined && stake < STAKE && (
            <p className="mt-3 text-sm text-warn-text">Your stake is below {usd(STAKE, 0)}, so you won&apos;t be picked until you top up.</p>
          )}
          <div className="mt-4 flex flex-col gap-2">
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
        <>
          <p className="text-muted">Only covered members can be jurors: they have money in the pool, so a reason to reject fraud.</p>
          <ButtonLink href={member?.active ? "/" : "/join"} className="mt-4 w-full">
            {member?.active ? "Renew your coverage" : "Join the pool"}
          </ButtonLink>
        </>
      ) : (
        <>
          <p className="mb-4 text-muted">You get the stake back when you stop, minus anything lost on votes.</p>
          <Button
            className="w-full"
            disabled={busy || (balance ?? 0n) < STAKE}
            onClick={() => pay(STAKE, "Registering", () => write({ ...claims, functionName: "registerJuror" }), "You're a juror. You'll be drawn for future claims.")}
          >
            Stake {usd(STAKE, 0)} and register
          </Button>
          {balance !== undefined && balance < STAKE && (
            <p className="mt-3 text-sm text-muted">
              You have {usd(balance)}. <TextLink href="/">Get more mUSDC on the dashboard</TextLink>
            </p>
          )}
        </>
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
        <p className="text-muted">You haven&apos;t been drawn for a claim yet.</p>
      ) : (
        <ul className="-mx-3 -mb-3">
          {mine.map((c) => (
            <li key={c.id.toString()} className="border-t border-line first:border-0">
              <Link href={`/claims/${c.id}`} className="flex items-center gap-3 rounded-xl p-3 transition-colors hover:bg-sunken">
                <span className="flex-1 font-semibold">Claim #{c.id.toString()}</span>
                {c.status !== undefined && <StatusBadge status={STATUS[c.status]} />}
                <Icon name="chevron" className="size-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
