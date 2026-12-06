import { createPublicClient, custom, decodeEventLog, encodeFunctionData, getAddress, toHex, zeroHash, type Address, type Hex } from "viem";
import { claimsAbi, poolAbi, usdcAbi } from "@/contracts/generated";
import { isCid } from "@/lib/evidence";
import { usd } from "@/lib/format";
import { BATCH, DEPLOYER, sandboxChain, sandboxDeployment as d, VISITOR, type SandboxChain } from "@/lib/sandbox";
import { commitmentFor, vinHash } from "@/lib/vote";
import { storeEvidence, writeEvidence } from "./evidence";
import { between, CLAIM_SCALE, createBots, createRng, DRIVER_TYPES, fakeSeverity, severity, type Bot } from "./people";

const HOUR = 3600;
export const DAY = 24 * HOUR;
/** Bots act twice a day: often enough to hit the 2-day sealing and 1-day reveal windows. */
export const TICK = 12 * HOUR;
const TICKS_PER_MONTH = (30 * DAY) / TICK;
const TICKS_PER_YEAR = 12 * TICKS_PER_MONTH;

// Claims.Status
const PENDING = 1;
const VOTING = 2;
const APPROVED = 3;
const DENIED = 4;
const WITHDRAWN = 5;

const JUROR_STAKE = 50_000_000n; // Claims.JUROR_STAKE

/** Presses the buttons anyone may press (draw a jury, count votes, pay a week) and reports driving. */
const KEEPER = getAddress("0x00000000000000000000000000000000000cee9e");

export type SimEvent = { time: number; text: string; claimId?: bigint; yours?: boolean };
/** The pool's balance in mUSDC units at one moment. */
export type Snapshot = { time: number; balance: bigint };
/** One member's share of a closed year. `score` is in basis points. */
export type MemberRefund = { name: string; score: number; premiums: bigint; refund: bigint };
export type YearRefunds = { year: number; members: MemberRefund[] };
/** Why a skip ended early: things only the visitor can do. */
export type Pause = { text: string; href: string };
export type SkipResult = { events: SimEvent[]; pauses: Pause[] };
type Truth = { genuine: boolean; atFault: boolean };
type Action = { what: string; bot: Address; to: Address; data: Hex };
type SealedVote = { approve: boolean; atFault: boolean; salt: Hex };

/**
 * The sandbox's other members. Each bot acts only through ordinary contract calls from its own
 * account, so the contracts treat it exactly like the visitor. Bots are scripted: every choice is
 * a seeded random draw from the bot's profile (see people.ts).
 */
export async function createSimulation(chain: SandboxChain, seed: number) {
  const rng = createRng(seed);
  const bots = createBots(rng);
  const byAddress = new Map<Address, Bot>(bots.map((b) => [b.address, b]));
  const { botAccountCode, botBatchAbi } = await import("@/contracts/bytecode");
  const client = createPublicClient({ chain: sandboxChain, transport: custom({ request: chain.request }, { retryCount: 0 }), cacheTime: 0 });
  const pool = { address: d.pool, abi: poolAbi } as const;
  const claims = { address: d.claims, abi: claimsAbi } as const;
  const usdc = { address: d.usdc, abi: usdcAbi } as const;

  const nameOf = (a: Address) => (a === VISITOR ? "You" : (byAddress.get(a)?.name ?? a));
  const start = Number(await client.readContract({ ...pool, functionName: "startTime" }));

  const truths = new Map<bigint, Truth>(); // what really happened; only the bots' eyes see it
  const votes = new Map<string, SealedVote>();
  const open = new Map<bigint, number>(); // claims not yet paid or denied => when to look at them next
  const paidUntil = new Map<Bot, number>();
  const paused = new Set<string>(); // pauses already shown, so skipping again moves on
  const announced = new Set<bigint>(); // claims whose verdict has been logged
  const failures: string[] = []; // bot transactions the contracts refused; should stay empty
  let seenClaims = 0n;
  let lastTick = 0;
  let closedYears = 0;
  let visitorPaidUntil = 0;
  let visitorJoined = false;

  // The record of everything so far, for the dashboard.
  const timeline: SimEvent[] = [];
  const balances: Snapshot[] = [];
  const refunds: YearRefunds[] = [];
  const log = (text: string, claimId?: bigint, yours = false) => timeline.push({ time: chain.now(), text, claimId, yours });
  async function recordBalance() {
    const balance = await client.readContract({ ...pool, functionName: "poolBalance" });
    balances.push({ time: chain.now(), balance });
  }

  const poolCall = (what: string, bot: Address, data: Hex): Action => ({ what, bot, to: d.pool, data });
  const claimsCall = (what: string, bot: Address, data: Hex): Action => ({ what, bot, to: d.claims, data });

  /**
   * Runs the actions in one transaction, each from its own bot's address. Returns which succeeded:
   * the visitor can act mid-skip and get there first, so a refusal isn't fatal.
   */
  async function act(...actions: Action[]): Promise<boolean[]> {
    if (actions.length === 0) return [];
    const args = [actions.map(({ bot, to, data }) => ({ bot, to, data }))] as const;
    const { logs } = await chain.send(DEPLOYER, BATCH, encodeFunctionData({ abi: botBatchAbi, functionName: "run", args }));
    const ok = actions.map(() => true);
    for (const l of logs) {
      if (getAddress(l.address) !== BATCH) continue;
      const { index, reason } = decodeEventLog({ abi: botBatchAbi, eventName: "ActionFailed", data: l.data, topics: l.topics }).args;
      ok[Number(index)] = false;
      failures.push(`${actions[Number(index)].what}: ${reason}`);
    }
    return ok;
  }
  const pay = (b: Bot, months: number) =>
    poolCall(`${b.name} pays`, b.address, encodeFunctionData({ ...pool, functionName: "payPremium", args: [BigInt(months)] }));
  async function readPaidUntil(who: Bot[]) {
    const members = await client.multicall({
      allowFailure: false,
      contracts: who.map((b) => ({ ...pool, functionName: "getMember", args: [b.address] }) as const),
    });
    who.forEach((b, i) => paidUntil.set(b, Number(members[i].paidUntil)));
  }

  // --- everyone joins ---------------------------------------------------------------------
  await chain.setCode(KEEPER, botAccountCode);
  await chain.send(DEPLOYER, d.pool, encodeFunctionData({ ...pool, functionName: "setDrivingOracle", args: [KEEPER] }));
  for (let i = 0; i < bots.length; i += 5) {
    const group = bots.slice(i, i + 5);
    for (const b of group) await chain.setCode(b.address, botAccountCode);
    await act(
      ...group.flatMap((b) => {
        const { make, model, year, value } = b.car;
        const money = (what: string, data: Hex): Action => ({ what: `${b.name} ${what}`, bot: b.address, to: d.usdc, data });
        return [
          money("mints", encodeFunctionData({ ...usdc, functionName: "mint", args: [b.address, 100_000_000_000n] })),
          ...[d.pool, d.claims].map((spender) =>
            money("approves", encodeFunctionData({ ...usdc, functionName: "approve", args: [spender, 2n ** 256n - 1n] })),
          ),
          poolCall(`${b.name} joins`, b.address, encodeFunctionData({ ...pool, functionName: "join", args: [vinHash(`SANDBOX-${b.name}`), make, model, year, value] })),
          ...(b.plan > 1 ? [pay(b, b.plan - 1)] : []),
          ...(b.isJuror ? [claimsCall(`${b.name} stakes`, b.address, encodeFunctionData({ ...claims, functionName: "registerJuror" }))] : []),
        ];
      }),
    );
    await new Promise((r) => setTimeout(r)); // let the page draw and respond between groups
  }
  if (failures.length > 0) throw new Error(`The sandbox's bots couldn't join: ${failures[0]}`);
  await readPaidUntil(bots);
  lastTick = Math.floor((chain.now() - start) / TICK);
  log(`The pool opened with ${bots.length} members.`);
  await recordBalance();

  // --- one half-day -----------------------------------------------------------------------
  async function renewCoverage(due: Bot[]) {
    if (due.length === 0) return;
    await act(...due.map((b) => pay(b, b.plan)));
    await readPaidUntil(due);
  }

  /** Who crashes (or pretends to) in this half-day. */
  function drawAccidents(): { bot: Bot; genuine: boolean }[] {
    const perTick = CLAIM_SCALE / TICKS_PER_MONTH;
    return bots.flatMap((bot) => {
      const type = DRIVER_TYPES[bot.type];
      const genuine = rng() < type.accident * perTick;
      const fake = rng() < type.fake * perTick;
      return genuine || fake ? [{ bot, genuine }] : [];
    });
  }

  async function fileClaims(accidents: { bot: Bot; genuine: boolean }[]) {
    for (const { bot: b, genuine } of accidents) {
      const openClaim = () => client.readContract({ ...claims, functionName: "openClaimOf", args: [b.address] });
      if ((await openClaim()) !== 0n) continue; // one open claim at a time
      const atFault = rng() < DRIVER_TYPES[b.type].atFault;
      const share = genuine ? severity(rng) : fakeSeverity(rng);
      const amount = BigInt(Math.max(1, Math.round((Number(b.car.value) / 1e6) * share))) * 1_000_000n;
      const when = BigInt(chain.now() - Math.floor(between(rng, 1, 10) * HOUR));
      const cid = storeEvidence(writeEvidence(rng, genuine, atFault));
      const [filed] = await act(claimsCall(`${b.name} files`, b.address, encodeFunctionData({ ...claims, functionName: "fileClaim", args: [when, amount, cid] })));
      if (!filed) continue;
      const id = await openClaim();
      truths.set(id, { genuine, atFault });
      log(`${b.name} filed a claim for ${usd(amount, 0)}.`, id);
    }
  }

  /**
   * Bots can't look at the visitor's photos, so they go by what's on-chain: evidence that isn't a
   * real CID, or a request for over a quarter of the car's value, looks fake to them.
   */
  async function judgeVisitorClaim(id: bigint): Promise<Truth> {
    const [c, m] = await Promise.all([
      client.readContract({ ...claims, functionName: "getClaim", args: [id] }),
      client.readContract({ ...pool, functionName: "getMember", args: [VISITOR] }),
    ]);
    return { genuine: isCid(c.evidenceCid) && c.amount * 4n <= m.car.value, atFault: rng() < 0.5 };
  }

  function pauseOnce(key: string, pause: Pause): Pause | undefined {
    if (paused.has(key)) return undefined;
    paused.add(key);
    return pause;
  }

  const voteNeeded = (id: bigint, round: number) =>
    pauseOnce(`vote:${id}:${round}`, {
      text: `You're on the jury for claim #${id}. Seal your vote within 2 days or lose $10 of stake.`,
      href: `/claims/${id}`,
    });
  const readClaim = (id: bigint) => client.readContract({ ...claims, functionName: "getClaim", args: [id] });
  const readJury = (id: bigint) => client.readContract({ ...claims, functionName: "getJury", args: [id] });

  /** Moves one claim as far as the contract allows right now. */
  async function advanceClaim(id: bigint): Promise<Pause | undefined> {
    const c = await readClaim(id);
    if (c.status === PENDING) return drawJury(id);
    if (c.status === VOTING) return runVote(id);
    await finishClaim(id);
  }

  async function drawJury(id: bigint): Promise<Pause | undefined> {
    // The jury comes from the hash of the block after the claim, so let that block exist.
    await chain.mine();
    await chain.mine();
    const [drawn] = await act(claimsCall(`draw jury #${id}`, KEEPER, encodeFunctionData({ ...claims, functionName: "selectJury", args: [id] })));
    if (!drawn) {
      open.set(id, chain.now() + 7 * DAY); // too few jurors: don't retry twice a day
      return;
    }
    if ((await readClaim(id)).status !== VOTING) return; // the seed had expired; drawn again next time
    const [jury, , , , round] = await readJury(id);
    if (!jury.includes(VISITOR)) return;
    log(`You were drawn for the jury on claim #${id}.`, id, true);
    return voteNeeded(id, round);
  }

  async function runVote(id: bigint): Promise<Pause | undefined> {
    const [jury, , commitEnds, revealEnds, round] = await readJury(id);
    const readBallots = () =>
      client.multicall({
        allowFailure: false,
        contracts: jury.map((j) => ({ ...claims, functionName: "getBallot", args: [id, round, j] }) as const),
      });
    const me = jury.indexOf(VISITOR);
    const key = (j: Address) => `${id}:${round}:${j}`;
    let ballots = await readBallots();

    if (chain.now() < Number(commitEnds)) {
      // The visitor may have drawn this jury with the button, and not know they're on it.
      if (me >= 0 && ballots[me].commitment === zeroHash) {
        const pause = voteNeeded(id, round);
        if (pause) return pause;
      }
      const truth = truths.get(id)!;
      const sealing = jury.flatMap((j, i) => {
        const b = byAddress.get(j);
        if (!b || ballots[i].commitment !== zeroHash) return [];
        const vote: SealedVote = {
          approve: rng() < b.accuracy ? truth.genuine : !truth.genuine,
          atFault: rng() < b.accuracy ? truth.atFault : !truth.atFault,
          salt: toHex(BigInt(Math.floor(rng() * 2 ** 32)), { size: 32 }),
        };
        votes.set(key(j), vote);
        const sealed = commitmentFor(id, round, j, vote.approve, vote.atFault, vote.salt);
        return [claimsCall(`${b.name} seals #${id}`, j, encodeFunctionData({ ...claims, functionName: "commitVote", args: [id, sealed] }))];
      });
      if (sealing.length > 0) {
        await act(...sealing);
        ballots = await readBallots();
      }
    }

    const allSealed = ballots.every((b) => b.commitment !== zeroHash);
    if ((allSealed || chain.now() >= Number(commitEnds)) && chain.now() < Number(revealEnds)) {
      await act(
        ...jury.flatMap((j, i) => {
          const vote = votes.get(key(j));
          if (!vote || ballots[i].voted) return [];
          return [claimsCall(`${nameOf(j)} reveals #${id}`, j, encodeFunctionData({ ...claims, functionName: "revealVote", args: [id, vote.approve, vote.atFault, vote.salt] }))];
        }),
      );
      ballots = await readBallots();
      if (me >= 0 && ballots[me].commitment !== zeroHash && !ballots[me].voted) {
        const pause = pauseOnce(`reveal:${id}:${round}`, {
          text: `Reveal your vote on claim #${id}, or it won't count and you lose $10 of stake.`,
          href: `/claims/${id}`,
        });
        if (pause) return pause;
      }
    }

    if (!ballots.every((b) => b.voted) && chain.now() < Number(revealEnds)) return;
    await act(claimsCall(`count #${id}`, KEEPER, encodeFunctionData({ ...claims, functionName: "resolve", args: [id] })));
    await topUpStakes(jury);
    if ((await readClaim(id)).status === PENDING) log(`Too few jurors voted on claim #${id}, so a new jury will be drawn.`, id);
    else await finishClaim(id);
  }

  /** Reports a verdict once, then pays the claim when its week is over. */
  async function finishClaim(id: bigint) {
    const c = await readClaim(id);
    if (c.status === WITHDRAWN) {
      open.delete(id);
      return;
    }
    if (!announced.has(id)) {
      announced.add(id);
      const [yes, no] = await client.readContract({ ...claims, functionName: "getTally", args: [id] });
      const approved = c.status !== DENIED;
      // What really happened, now that it can't sway a vote. Nobody but the visitor knows theirs.
      const genuine = c.claimant === VISITOR ? undefined : truths.get(id)?.genuine;
      let truth = "";
      if (genuine === true && !approved) truth = " It was genuine: the jury got it wrong.";
      if (genuine === false) truth = approved ? " It was fake: the jury missed it." : " It was fake: caught.";
      const whose = c.claimant === VISITOR ? "Your claim" : `${nameOf(c.claimant)}'s claim`;
      log(`${whose} was ${approved ? "approved" : "denied"} ${yes}–${no}.${truth}`, id, c.claimant === VISITOR);
    }
    if (c.status !== APPROVED) {
      open.delete(id); // denied, or already paid
      return;
    }
    const ends = Number(await client.readContract({ ...claims, functionName: "batchEnds", args: [c.payoutBatch] }));
    if (chain.now() < ends) {
      open.set(id, ends);
      return;
    }
    const ids = await client.readContract({ ...claims, functionName: "getBatch", args: [c.payoutBatch] });
    await act(claimsCall(`pay week ${c.payoutBatch}`, KEEPER, encodeFunctionData({ ...claims, functionName: "settleBatch", args: [c.payoutBatch] })));
    for (const paidId of ids) {
      const p = await readClaim(paidId);
      log(`${nameOf(p.claimant)} received ${usd(p.paidAmount)} of the ${usd(p.amount)} requested.`, paidId, p.claimant === VISITOR);
      open.delete(paidId);
    }
  }

  async function topUpStakes(jury: readonly Address[]) {
    const jurors = jury.filter((j) => byAddress.has(j));
    const stakes = await client.multicall({
      allowFailure: false,
      contracts: jurors.map((j) => ({ ...claims, functionName: "stakeOf", args: [j] }) as const),
    });
    const short = jurors.filter((_, i) => stakes[i] < JUROR_STAKE);
    await act(...short.map((j) => claimsCall(`${nameOf(j)} tops up`, j, encodeFunctionData({ ...claims, functionName: "topUpStake" }))));
  }

  /** The driving oracle reports each bot's year, as script/ReportDriving.s.sol does on the testnet. */
  async function reportDriving() {
    await act(
      ...bots.flatMap((b) => {
        const [lo, hi] = DRIVER_TYPES[b.type].driving;
        const points = BigInt(Math.round(between(rng, lo, hi) * 10_000));
        if (points === 0n) return [];
        return [poolCall(`driving ${b.name}`, KEEPER, encodeFunctionData({ ...pool, functionName: "reportDriving", args: [b.address, points] }))];
      }),
    );
    log("The year's driving data came in, lowering risky drivers' safety scores.");
  }

  async function closeYear(year: number) {
    const epoch = BigInt(year);
    if (!(await client.readContract({ ...pool, functionName: "epochFinalized", args: [epoch] }))) {
      await act(poolCall(`close year ${year + 1}`, KEEPER, encodeFunctionData({ ...pool, functionName: "finalizeEpoch", args: [epoch] })));
    }
    const pot = await client.readContract({ ...pool, functionName: "refundPot", args: [epoch] });
    log(`Year ${year + 1} closed with ${usd(pot)} to refund. Any share of yours is on the Refunds page for 90 days.`);
    if (pot === 0n) return;
    const everyone = [...bots.map((b) => b.address), VISITOR];
    const readAll = (functionName: "refundWeight" | "safetyScore" | "premiumsIn") =>
      client.multicall({ allowFailure: false, contracts: everyone.map((a) => ({ ...pool, functionName, args: [epoch, a] }) as const) });
    const weights = await readAll("refundWeight");
    const scores = await readAll("safetyScore");
    const premiums = await readAll("premiumsIn");
    const total = await client.readContract({ ...pool, functionName: "totalWeight", args: [epoch] });
    refunds.push({
      year,
      members: everyone.flatMap((a, i) =>
        premiums[i] > 0n
          ? [{ name: nameOf(a), score: Number(scores[i]), premiums: premiums[i], refund: total > 0n ? (pot * weights[i]) / total : 0n }]
          : [],
      ),
    });
    const owed = bots.filter((_, i) => weights[i] > 0n);
    await act(...owed.map((b) => poolCall(`${b.name} refund`, b.address, encodeFunctionData({ ...pool, functionName: "claimRefund", args: [epoch] }))));
  }

  /** Picks up anything the visitor did: new claims, votes, payments. */
  async function noticeVisitor() {
    const [m, count] = await Promise.all([
      client.readContract({ ...pool, functionName: "getMember", args: [VISITOR] }),
      client.readContract({ ...claims, functionName: "claimCount" }),
    ]);
    visitorPaidUntil = m.active ? Number(m.paidUntil) : 0;
    if (m.active && !visitorJoined) {
      visitorJoined = true;
      log(`You joined with your ${m.car.year} ${m.car.make} ${m.car.model}.`, undefined, true);
    }
    while (seenClaims < count) {
      const id = ++seenClaims;
      open.set(id, 0);
      if (truths.has(id)) continue; // a bot's, logged when it was filed
      truths.set(id, await judgeVisitorClaim(id));
      log(`You filed a claim for ${usd((await readClaim(id)).amount, 0)}.`, id, true);
    }
  }

  /** One half-day. Nothing touches the chain unless something happens in it. */
  async function tick(k: number): Promise<Pause[]> {
    const time = start + k * TICK;
    const accidents = drawAccidents();
    const due = bots.filter((b) => paidUntil.get(b)! - time < TICK);
    const ready = () => [...open].filter(([, at]) => at <= time).map(([id]) => id);
    const drivingDue = k % TICKS_PER_YEAR === TICKS_PER_YEAR - 10;
    const yearOver = closedYears < Math.floor(k / TICKS_PER_YEAR);
    const lapsing = visitorPaidUntil > time && visitorPaidUntil - time <= TICK;
    if (!accidents.length && !due.length && !ready().length && !drivingDue && !yearOver && !lapsing) return [];

    await chain.warpTo(time);
    if (drivingDue) await reportDriving();
    for (; closedYears < Math.floor(k / TICKS_PER_YEAR); closedYears++) await closeYear(closedYears);
    await renewCoverage(due);
    if (accidents.length > 0) {
      await fileClaims(accidents);
      await noticeVisitor();
    }
    // Every pause counts: two claims can need the visitor's vote in the same half-day.
    const pauses: (Pause | undefined)[] = [];
    for (const id of ready()) if (open.has(id)) pauses.push(await advanceClaim(id));
    if (lapsing) {
      pauses.push(pauseOnce(`lapse:${visitorPaidUntil}`, { text: "Your coverage runs out within 12 hours. Pay for more to stay insured.", href: "/" }));
    }
    await recordBalance();
    return pauses.filter((p) => p !== undefined);
  }

  return {
    bots,
    truths,
    failures,
    timeline,
    balances,
    refunds,
    /** When the current policy year ends. */
    yearEnd: () => start + (Math.floor((chain.now() - start) / (360 * DAY)) + 1) * 360 * DAY,
    /** Skips to `target` with the bots living through it, stopping early if the visitor is needed. */
    async skipTo(target: number, onProgress?: (time: number) => void): Promise<SkipResult> {
      const before = timeline.length;
      await noticeVisitor();
      await recordBalance(); // whatever the visitor paid or collected since the last skip
      while (start + (lastTick + 1) * TICK <= target) {
        lastTick++;
        const pauses = await tick(lastTick);
        if (pauses.length > 0) return { events: timeline.slice(before), pauses };
        if (lastTick % 4 === 0) {
          onProgress?.(start + lastTick * TICK);
          await new Promise((r) => setTimeout(r)); // let the page draw
        }
      }
      if (target > chain.now()) await chain.warpTo(target);
      return { events: timeline.slice(before), pauses: [] };
    },
  };
}
export type Simulation = Awaited<ReturnType<typeof createSimulation>>;
