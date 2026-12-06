import { useQuery } from "@tanstack/react-query";
import { mode } from "@/lib/mode";
import { boot } from "@/lib/sandbox";
import type { Simulation } from "./engine";

// One simulation per page load, like the chain it runs on.
let loading: Promise<Simulation> | undefined;
export const loadSimulation = () =>
  (loading ??= (async () => {
    const [chain, { createSimulation }] = await Promise.all([boot(), import("./engine")]);
    return createSimulation(chain, Math.floor(Math.random() * 2 ** 32));
  })());

/** What has happened in the sandbox so far. Refreshed with the page's other data after every skip. */
export function useSimulationRecord() {
  return useQuery({
    queryKey: ["simulation-record"],
    enabled: mode === "sandbox",
    queryFn: async () => {
      const { timeline, balances, refunds } = await loadSimulation();
      return { timeline: [...timeline], balances: [...balances], refunds: [...refunds] };
    },
  }).data;
}
