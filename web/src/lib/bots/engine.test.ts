import { createPublicClient, encodeFunctionData, parseAbi } from "viem";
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
    sim = await createSimulation(chain, 42);
    for (const spender of [d.pool, d.claims]) {
      await visitor(d.usdc, encodeFunctionData({ abi: usdcAbi, functionName: "approve", args: [spender, 2n ** 200n] }));
    }
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "join", args: [vinHash("1HGCM82633A004352"), "Honda", "Civic", 2019, 18_000_000_000n] }));
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "payPremium", args: [11n] }));
    await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "registerJuror" }));
  }, 120_000);

  /** Skips to `target`, voting truthfully whenever a skip pauses for the visitor's jury duty. */
  async function skipAndVote(target: number, stopAfterReveal = false) {
    const events: SimEvent[] = [];
    const revealed: bigint[] = [];
    while (chain.now() < target) {
      const { events: more, pauses } = await sim.skipTo(target);
      events.push(...more);
      for (const { text, href } of pauses) {
        const id = href.match(/claims\/(\d+)/)?.[1];
        if (!id) continue;
        const claimId = BigInt(id);
        const [, , , , round] = await pub.readContract({ ...claims, functionName: "getJury", args: [claimId] });
        const { genuine, atFault } = sim.truths.get(claimId)!;
        if (text.startsWith("Reveal")) {
          await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "revealVote", args: [claimId, genuine, atFault, SALT] }));
          revealed.push(claimId);
        } else {
          await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "commitVote", args: [claimId, commitmentFor(claimId, round, VISITOR, genuine, atFault, SALT)] }));
        }
      }
      if (stopAfterReveal && revealed.length > 0) break;
    }
    return { events, revealed };
  }

  it("pays the visitor's plausible claim within two weeks", async () => {
    const cid = storeEvidence(writeEvidence(createRng(2), true, false));
    await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "fileClaim", args: [BigInt(chain.now()), 800_000_000n, cid] }));
    await skipAndVote(chain.now() + 14 * DAY);
    const c = await pub.readContract({ ...claims, functionName: "getClaim", args: [1n] });
    expect(c.status).toBe(6); // Paid
    expect(c.paidAmount).toBeGreaterThan(0n);
  }, 120_000);

  it("runs to year end with no refused bot transactions, and pays refunds", async () => {
    const { events } = await skipAndVote(sim.yearEnd() + 3600);
    expect(sim.failures).toEqual([]);
    expect(events.some((e) => e.text.startsWith("Year 1 closed"))).toBe(true);
    expect(await pub.readContract({ ...pool, functionName: "epochFinalized", args: [0n] })).toBe(true);
    expect(await pub.readContract({ ...pool, functionName: "refundPot", args: [0n] })).toBeGreaterThan(0n);
    for (const b of sim.bots) expect(await pub.readContract({ ...pool, functionName: "isCovered", args: [b.address] })).toBe(true);
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "claimRefund", args: [0n] }));
  }, 300_000);

  it("keeps a record of the year for the dashboard", async () => {
    const times = sim.balances.map((b) => b.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times.length).toBeGreaterThan(30);

    const yours = sim.timeline.filter((e) => e.yours).map((e) => e.text);
    expect(yours).toContain("You joined with your 2019 Honda Civic.");
    expect(yours).toContain("You filed a claim for $800.");
    expect(yours.filter((t) => t.startsWith("Your claim was approved"))).toHaveLength(1);

    const [year] = sim.refunds;
    expect(year.members).toHaveLength(31);
    const pot = await pub.readContract({ ...pool, functionName: "refundPot", args: [0n] });
    const sum = year.members.reduce((s, m) => s + m.refund, 0n);
    expect(pot - sum).toBeGreaterThanOrEqual(0n);
    expect(pot - sum).toBeLessThan(31n); // rounding
  });

  it("pauses for the visitor to seal and then reveal a jury vote", async () => {
    // Juries are random, so leave only four bot jurors: the visitor is then on every jury.
    const left = sim.bots.filter((b) => b.isJuror).slice(4);
    for (const b of left) {
      const quit = encodeFunctionData({ ...claims, functionName: "unregisterJuror" });
      await visitor(b.address, encodeFunctionData({ abi: parseAbi(["function execute(address to, bytes data)"]), functionName: "execute", args: [d.claims, quit] }));
    }
    await visitor(d.pool, encodeFunctionData({ ...pool, functionName: "payPremium", args: [11n] }));
    // Voting truthfully can still lose $10, if the rest of a jury got it wrong.
    if ((await pub.readContract({ ...claims, functionName: "stakeOf", args: [VISITOR] })) < 50_000_000n) {
      await visitor(d.claims, encodeFunctionData({ ...claims, functionName: "topUpStake" }));
    }
    const { revealed } = await skipAndVote(chain.now() + 330 * DAY, true);
    expect(revealed.length).toBeGreaterThan(0);
    const [, , , , round] = await pub.readContract({ ...claims, functionName: "getJury", args: [revealed[0]] });
    const ballot = await pub.readContract({ ...claims, functionName: "getBallot", args: [revealed[0], round, VISITOR] });
    expect(ballot.voted).toBe(true);
  }, 300_000);
});
