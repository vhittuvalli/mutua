"use client";

import { useState } from "react";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { Button, Card, Field, inputClass, Notice, Row, TextLink, TxStatus } from "@/components/ui";
import { pool, usdc } from "@/lib/contracts";
import { parseUsd, usd } from "@/lib/format";
import { useTx } from "@/lib/useTx";
import { vinHash } from "@/lib/vote";

const VIN = /^[A-HJ-NPR-Z0-9]{17}$/i; // 17 characters, never I, O or Q

export default function JoinPage() {
  const { address } = useConnection();
  const [vin, setVin] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [year, setYear] = useState("");
  const [value, setValue] = useState("");

  const carValue = parseUsd(value);
  const hash = VIN.test(vin.trim()) ? vinHash(vin) : undefined;
  const { data: quote } = useReadContract({
    ...pool,
    functionName: "quotePremium",
    args: [carValue ?? 0n, 10_000n], // new members pay 1.0x (no history yet)
    query: { enabled: carValue !== null && carValue > 0n },
  });
  const { data: reads } = useReadContracts({
    contracts: [
      { ...pool, functionName: "getMember", args: [address!] },
      { ...usdc, functionName: "balanceOf", args: [address!] },
      { ...usdc, functionName: "allowance", args: [address!, pool.address] },
      { ...pool, functionName: "vinOwner", args: [hash ?? `0x${"0".repeat(64)}`] },
    ],
    query: { enabled: !!address },
  });
  const member = reads?.[0].result;
  const balance = reads?.[1].result ?? 0n;
  const allowance = reads?.[2].result ?? 0n;
  const vinTaken = hash && reads?.[3].result && reads[3].result !== `0x${"0".repeat(40)}`;

  const { write, run, tx, busy } = useTx();

  if (!address) return <Notice>Connect your wallet to join.</Notice>;
  if (member?.active) {
    return (
      <Card title="You're a member">
        <p className="text-sm">
          Your {member.car.year} {member.car.make} {member.car.model} is covered by the pool.{" "}
          <TextLink href="/">Go to your dashboard →</TextLink>
        </p>
      </Card>
    );
  }

  const yearNum = Number(year);
  const errors = [
    vin && !hash && "A VIN is 17 letters and digits (no I, O or Q).",
    vinTaken && "This car is already insured by another member.",
    year && !(yearNum >= 1950 && yearNum <= 2100) && "Enter the model year, e.g. 2019.",
    value && !carValue && "Enter the car's value in dollars, e.g. 18000.",
    quote !== undefined && balance < quote && `You need ${usd(quote)} of mUSDC: get some on the dashboard.`,
  ].filter(Boolean) as string[];
  const ready = hash && make && model && yearNum && carValue && quote !== undefined && errors.length === 0;

  const join = () => {
    if (!ready) return;
    const steps = [];
    if (allowance < quote) {
      steps.push({ label: "Approving first premium", send: () => write({ ...usdc, functionName: "approve", args: [pool.address, quote] }) });
    }
    steps.push({
      label: "Joining",
      send: () => write({ ...pool, functionName: "join", args: [hash, make.trim(), model.trim(), yearNum, carValue] }),
    });
    run(steps, "Welcome to Mutua! Your first month is paid.");
  };

  return (
    <div className="grid gap-6 md:grid-cols-[3fr_2fr]">
      <Card title="Register your car">
        <div className="space-y-4">
          <Field label="VIN" hint="Only a hash of the VIN is stored on-chain, so it stays private but one car can't be insured twice.">
            <input className={`${inputClass} font-mono uppercase`} value={vin} onChange={(e) => setVin(e.target.value)} placeholder="1HGCM82633A004352" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Make">
              <input className={inputClass} value={make} onChange={(e) => setMake(e.target.value)} placeholder="Honda" />
            </Field>
            <Field label="Model">
              <input className={inputClass} value={model} onChange={(e) => setModel(e.target.value)} placeholder="Civic" />
            </Field>
            <Field label="Year">
              <input className={inputClass} value={year} onChange={(e) => setYear(e.target.value)} placeholder="2019" inputMode="numeric" />
            </Field>
            <Field label="Car value ($)" hint="Claims can't exceed this.">
              <input className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} placeholder="18000" inputMode="decimal" />
            </Field>
          </div>
          {errors.length > 0 && (
            <ul className="list-disc pl-5 text-sm text-red-600">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          <Button onClick={join} disabled={!ready || busy}>
            Join and pay first month
          </Button>
          <TxStatus tx={tx} />
        </div>
      </Card>
      <Card title="Your price">
        <Row label="Monthly premium">{quote !== undefined ? usd(quote) : "—"}</Row>
        <Row label="Your mUSDC">{usd(balance)}</Row>
        <p className="mt-3 text-sm text-zinc-600 dark:text-zinc-400">
          Premium = $5 + 0.1% of the car&apos;s value per month. After your first year it&apos;s multiplied by
          0.9× (perfect year) up to 1.5×, based on your safety score.
        </p>
      </Card>
    </div>
  );
}
