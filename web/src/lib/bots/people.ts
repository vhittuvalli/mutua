import { getAddress, type Address } from "viem";

/** Seeded random numbers in [0, 1) (mulberry32): the same seed gives the same bots. Juries still differ, as they come from block hashes. */
export type Rng = () => number;
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
export const between = (rng: Rng, lo: number, hi: number) => lo + rng() * (hi - lo);
export const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];

/**
 * Driver types from the Python simulation (sim/mutua_sim/model.py, DRIVER_TYPES): chance per month
 * of a real accident, chance it's their fault, score lost to risky driving per year, and chance
 * per month of a fake claim.
 */
export const DRIVER_TYPES = {
  safe: { accident: 0.003, atFault: 0.3, driving: [0, 0.05], fake: 0 },
  average: { accident: 0.005, atFault: 0.5, driving: [0, 0.15], fake: 0 },
  risky: { accident: 0.012, atFault: 0.75, driving: [0.1, 0.4], fake: 0 },
  fraudster: { accident: 0.005, atFault: 0.5, driving: [0, 0.15], fake: 0.02 },
} as const;
export type DriverType = keyof typeof DRIVER_TYPES;

/**
 * 30 drivers at real accident rates file about two claims a year, which is dull to watch. Claims
 * here are 5x as frequent and 1/5 the size, so the pool's expected losses stay the simulation's.
 */
export const CLAIM_SCALE = 5;

export type Bot = {
  name: string;
  address: Address;
  type: DriverType;
  car: { make: string; model: string; year: number; value: bigint };
  /** Months of premium paid at a time. Not 12: the contract refuses to go past 12 prepaid, so it couldn't be renewed early. */
  plan: number;
  isJuror: boolean;
  /** Chance of judging a claim correctly (the simulation uses 0.9 for everyone). */
  accuracy: number;
};

const NAMES = [
  "Ada", "Bo", "Cleo", "Dev", "Esme", "Finn", "Gia", "Hugo", "Iris", "Jude", "Kai", "Lena", "Milo", "Nora", "Omar",
  "Pia", "Quinn", "Ravi", "Sana", "Theo", "Uma", "Vik", "Wren", "Ximena", "Yuki", "Zane", "Amir", "Bea", "Cruz", "Dara",
]; // prettier-ignore
const CARS = [
  ["Honda", "Civic"], ["Toyota", "Corolla"], ["Ford", "Escape"], ["Subaru", "Outback"], ["Mazda", "CX-5"],
  ["Hyundai", "Elantra"], ["Tesla", "Model 3"], ["Kia", "Soul"], ["Chevrolet", "Malibu"], ["Nissan", "Altima"],
] as const; // prettier-ignore
/** About the simulation's mix, with two fraudsters so there's something to catch. */
const MIX: [DriverType, number][] = [["safe", 14], ["average", 10], ["risky", 4], ["fraudster", 2]]; // prettier-ignore
const JURORS = 15;

const addressOf = (i: number) => getAddress(`0x${(0xb07000 + i).toString(16).padStart(40, "0")}`);
const nameByAddress = new Map(NAMES.map((name, i) => [addressOf(i), name]));
export const botName = (address: string): string | undefined => nameByAddress.get(address as Address);

function shuffle<T>(rng: Rng, xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}

export function createBots(rng: Rng): Bot[] {
  // Shuffled separately, so a name or a juror's seat says nothing about the driver.
  const types = shuffle(rng, MIX.flatMap(([type, n]) => Array<DriverType>(n).fill(type)));
  const jurors = new Set(shuffle(rng, NAMES.map((_, i) => i)).slice(0, JURORS));
  return NAMES.map((name, i) => {
    const [make, model] = pick(rng, CARS);
    return {
      name,
      address: addressOf(i),
      type: types[i],
      car: { make, model, year: Math.floor(between(rng, 2012, 2026)), value: BigInt(Math.round(between(rng, 80, 360))) * 100_000_000n },
      plan: pick(rng, [1, 3, 6]),
      isJuror: jurors.has(i),
      accuracy: between(rng, 0.82, 0.98),
    };
  });
}

/** Damage as a share of the car's value: the simulation's 70% minor, 25% moderate, 5% total loss, scaled. */
export function severity(rng: Rng): number {
  const kind = rng();
  const share = kind < 0.7 ? between(rng, 0.02, 0.1) : kind < 0.95 ? between(rng, 0.1, 0.4) : 1;
  return share / CLAIM_SCALE;
}
/** Fraudsters ask for more than a typical accident costs, as in the simulation. */
export const fakeSeverity = (rng: Rng) => between(rng, 0.3, 0.6) / CLAIM_SCALE;
