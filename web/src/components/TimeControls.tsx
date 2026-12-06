"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Simulation, SkipResult } from "@/lib/bots/engine";
import { loadSimulation } from "@/lib/bots/simulation";
import { date } from "@/lib/format";
import { mode } from "@/lib/mode";
import { boot } from "@/lib/sandbox";
import { useNow } from "@/lib/useTx";
import { Icon } from "./icons";
import { EventList } from "./Timeline";
import { ButtonLink } from "./ui";

const DAY = 86_400;
const SKIPS = [
  ["+1 day", DAY],
  ["+1 week", 7 * DAY],
  ["+1 month", 30 * DAY],
] as const;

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
  const [listOpen, setListOpen] = useState(true);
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
    setListOpen(true);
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
  const skipButton =
    "min-h-11 whitespace-nowrap rounded-xl bg-white px-3 text-[15px] font-semibold text-[#0b1f17] transition-colors enabled:hover:bg-[#c9f2de] disabled:cursor-not-allowed disabled:bg-white/15 disabled:text-white/70 sm:px-4";
  return (
    <section aria-label="Sandbox time" className="text-[15px]">
      {/* Dark in both themes: this bar controls the simulation, not your policy. */}
      <div className="bg-[#0b1f17] text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-semibold" role="status">
              {skippingAt !== null ? `Skipping… ${date(skippingAt)}` : sim ? `Sandbox time: ${date(now)}` : error ? "Bots unavailable" : "30 bots are joining…"}
            </p>
            <p className="text-sm text-white/75">Skip ahead and 30 bot members live through it: they pay, crash, claim and vote.</p>
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
            {SKIPS.map(([label, seconds]) => (
              <button key={label} className={skipButton} disabled={busy} onClick={() => skip((_, t) => t + seconds)}>
                {label}
              </button>
            ))}
            <button className={skipButton} disabled={busy} onClick={() => skip((s) => s.yearEnd() + 3600)}>
              To year end
            </button>
          </div>
        </div>
      </div>
      {(error || result) && (
        <div className="border-b border-line bg-card">
          <div className="mx-auto max-w-6xl space-y-3 px-4 py-4">
            {error && <p className="text-bad-text">{error}</p>}
            {result?.pauses.map((pause) => (
              <div key={pause.text} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warn-soft p-3 text-warn-text">
                <p className="font-medium">
                  Paused: {pause.text} Or skip again to carry on.
                </p>
                <ButtonLink
                  href={pause.href}
                  onClick={() => {
                    // Out of the way of the page it leads to; the other pauses still need a look.
                    setResult({ ...result, pauses: result.pauses.filter((p) => p !== pause) });
                    setListOpen(false);
                  }}
                >
                  Go there
                </ButtonLink>
              </div>
            ))}
            {result && (
              <div className="flex items-start gap-3">
                <details className="min-w-0 flex-1" open={listOpen} onToggle={(e) => setListOpen(e.currentTarget.open)}>
                  <summary className="font-semibold">What happened ({result.events.length})</summary>
                  {result.events.length === 0 ? (
                    <p className="mt-2 text-muted">A quiet stretch: no claims and no payouts.</p>
                  ) : (
                    <div className="mt-2 max-h-48 overflow-y-auto">
                      <EventList events={result.events} />
                    </div>
                  )}
                </details>
                <button
                  aria-label="Close"
                  className="grid size-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
                  onClick={() => setResult(null)}
                >
                  <Icon name="cross" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
