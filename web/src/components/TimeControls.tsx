"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Simulation, SkipResult } from "@/lib/bots/engine";
import { date } from "@/lib/format";
import { mode } from "@/lib/mode";
import { boot } from "@/lib/sandbox";
import { useNow } from "@/lib/useTx";
import { Button } from "./ui";

const DAY = 86_400;
const SKIPS = [
  ["+1 day", DAY],
  ["+1 week", 7 * DAY],
  ["+1 month", 30 * DAY],
] as const;

// One simulation per page load, like the chain it runs on.
let loading: Promise<Simulation> | undefined;
const loadSimulation = () =>
  (loading ??= (async () => {
    const [chain, { createSimulation }] = await Promise.all([boot(), import("@/lib/bots/engine")]);
    return createSimulation(chain, Math.floor(Math.random() * 2 ** 32));
  })());

export function TimeControls() {
  return mode === "sandbox" ? <SandboxTime /> : null;
}

/** The sandbox's clock. Skipping time makes the bots live through it (see lib/bots/engine.ts). */
function SandboxTime() {
  const now = useNow();
  const queryClient = useQueryClient();
  const [sim, setSim] = useState<Simulation | null>(null);
  const [skippingAt, setSkippingAt] = useState<number | null>(null);
  const [result, setResult] = useState<SkipResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    loadSimulation().then(
      (s) => {
        if (!current) return;
        setSim(s);
        void queryClient.invalidateQueries();
      },
      (e: unknown) => current && setError(e instanceof Error ? e.message : "The bots couldn't start."),
    );
    return () => {
      current = false;
    };
  }, [queryClient]);

  const skip = async (target: (sim: Simulation, now: number) => number) => {
    if (!sim) return;
    const chain = await boot();
    setSkippingAt(chain.now());
    setResult(null);
    setError(null);
    try {
      setResult(await sim.skipTo(target(sim, chain.now()), setSkippingAt));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The skip failed.");
    }
    await queryClient.invalidateQueries();
    setSkippingAt(null);
  };

  const busy = !sim || skippingAt !== null;
  return (
    <section aria-label="Sandbox time" className="border-b border-zinc-200 bg-emerald-50/60 text-sm dark:border-zinc-800 dark:bg-emerald-950/30">
      <div className="mx-auto max-w-5xl px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-2 min-w-52" role="status">
            {skippingAt !== null ? `Skipping… ${date(skippingAt)}` : sim ? `Sandbox time: ${date(now)}` : error ? "Bots unavailable" : "30 bots are joining…"}
          </span>
          {SKIPS.map(([label, seconds]) => (
            <Button key={label} variant="secondary" disabled={busy} onClick={() => skip((_, t) => t + seconds)}>
              {label}
            </Button>
          ))}
          <Button variant="secondary" disabled={busy} onClick={() => skip((s) => s.yearEnd() + 3600)}>
            To year end
          </Button>
        </div>
        {error && <p className="mt-2 text-red-600">{error}</p>}
        {result?.pauses.map((pause) => (
          <p key={pause.text} className="mt-2 font-medium text-amber-800 dark:text-amber-200">
            Paused: {pause.text}{" "}
            <Link className="underline" href={pause.href}>
              Go there
            </Link>
            , or skip again to carry on.
          </p>
        ))}
        {result && (
          <details className="mt-2" open>
            <summary className="cursor-pointer text-zinc-600 dark:text-zinc-400">What happened ({result.events.length})</summary>
            {result.events.length === 0 ? (
              <p className="mt-1">A quiet stretch: no claims and no payouts.</p>
            ) : (
              <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
                {result.events.map((e, i) => (
                  <li key={i}>
                    <span className="mr-2 text-zinc-500">{date(e.time)}</span>
                    {e.text}{" "}
                    {e.claimId !== undefined && (
                      <Link className="text-emerald-700 hover:underline dark:text-emerald-400" href={`/claims/${e.claimId}`}>
                        Claim #{e.claimId.toString()}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
      </div>
    </section>
  );
}
