import { createPublicClient, encodeFunctionData } from "viem";
import { beforeAll, describe, expect, it } from "vitest";
import { claimsAbi, poolAbi, usdcAbi } from "@/contracts/generated";
import { isCid } from "@/lib/evidence";
import { boot, sandboxChain, sandboxDeployment as d, sandboxTransport, VISITOR, type SandboxChain } from "@/lib/sandbox";
import { commitmentFor, vinHash } from "@/lib/vote";
import { createSimulation, DAY, type SimEvent, type Simulation } from "./engine";
import { botEvidence, storeEvidence, writeEvidence } from "./evidence";
import { createBots, createRng } from "./people";

const pub = createPublicClient({ chain: sandboxChain, transport: sandboxTransport, cacheTime: 0 });
const pool = { address: d.pool, abi: poolAbi } as const;
const claims = { address: d.claims, abi: claimsAbi } as const;
const SALT = `0x${"11".repeat(32)}` as const;

describe("bot profiles", () => {
  it("are the same for the same seed", () => {
    expect(createBots(createRng(7))).toEqual(createBots(createRng(7)));
    expect(createBots(createRng(7))).not.toEqual(createBots(createRng(8)));
  });

  it("store evidence under a valid CID", () => {
    const e = writeEvidence(createRng(1), true, false);
    const cid = storeEvidence(e);
    expect(isCid(cid)).toBe(true);
    expect(botEvidence(cid)).toEqual(e);
  });
});

describe("a year with the bots", () => {
  let chain: SandboxChain;
  let sim: Simulation;
  const visitor = (to: `0x${string}`, data: `0x${string}`) => chain.send(VISITOR, to, data);

  beforeAll(async () => {
    chain = await boot();
    const t = performance.now();
    sim = await createSimulation(chain, 42);
    console.log(`bots joined in ${Math.round(performance.now() - t)} ms`);
    for (const spender of [d.pool, d.claims]) {
      await visitor(d.usdc, encodeFunctionData({ abi: usdcAbi, functionName: "approve", args: [spender, 2n ** 200n] }));
    }
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "join", args: [vinHash("1HGCM82633A004352"), "Honda", "Civic", 2019, 18_000_000_000n] }));
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "payPremium", args: [11n] }));
    await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "registerJuror" }));
  }, 120_000);

  it("pays the visitor's plausible claim within two weeks", async () => {
    const cid = storeEvidence(writeEvidence(createRng(2), true, false));
    await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "fileClaim", args: [BigInt(chain.now()), 800_000_000n, cid] }));
    const target = chain.now() + 14 * DAY;
    while (chain.now() < target) await sim.skipTo(target);
    const c = await pub.readContract({ ...claims, functionName: "getClaim", args: [1n] });
    expect(c.status).toBe(6); // Paid
    expect(c.paidAmount).toBeGreaterThan(0n);
  }, 120_000);

  it("runs to year end, pausing for the visitor's jury duty, with no refused bot transactions", async () => {
    const started = performance.now();
    const end = sim.yearEnd();
    const events: SimEvent[] = [];
    let juries = 0;
    while (chain.now() < end) {
      const { events: more, pause } = await sim.skipTo(end + 3600);
      events.push(...more);
      const id = pause?.href.match(/claims\/(\d+)/)?.[1];
      if (!id) continue;
      const claimId = BigInt(id);
      const [, , , , round] = await pub.readContract({ ...claims, functionName: "getJury", args: [claimId] });
      const { genuine, atFault } = sim.truths.get(claimId)!;
      if (pause!.text.startsWith("Reveal")) {
        await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "revealVote", args: [claimId, genuine, atFault, SALT] }));
      } else {
        juries++;
        await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "commitVote", args: [claimId, commitmentFor(claimId, round, VISITOR, genuine, atFault, SALT)] }));
      }
    }
    console.log(`year took ${Math.round(performance.now() - started)} ms, ${juries} juries\n` + events.map((e) => `${new Date(e.time * 1000).toISOString().slice(0, 10)} ${e.text}`).join("\n"));
    expect(sim.failures).toEqual([]);
    expect(juries).toBeGreaterThan(0);
    expect(await pub.readContract({ ...pool, functionName: "epochFinalized", args: [0n] })).toBe(true);
    expect(await pub.readContract({ ...pool, functionName: "refundPot", args: [0n] })).toBeGreaterThan(0n);
    for (const b of sim.bots) expect(await pub.readContract({ ...pool, functionName: "isCovered", args: [b.address] })).toBe(true);
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "claimRefund", args: [0n] }));
  }, 300_000);
});
