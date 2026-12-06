import { sha256, stringToBytes } from "viem";
import { pick, type Rng } from "./people";

/** A bot's evidence: made-up facts for jurors to weigh, shown on the claim page. */
export type BotEvidence = { statement: string; policeReport: string; photos: string; estimate: string };

const CRASHES = {
  atFault: [
    "I looked down for a second and ran into the car ahead of me at a light.",
    "I backed out of a parking space and hit a pole.",
    "I took a wet corner too fast and slid into the guardrail.",
  ],
  notAtFault: [
    "I was stopped at a red light when another car hit me from behind.",
    "Someone ran a stop sign and hit my front door.",
    "My car was parked overnight, and I found the side smashed in.",
  ],
};
const GOOD = {
  policeReport: ["Filed the same day; matches the statement.", "Filed the next morning; matches the statement."],
  photos: ["Fresh damage, taken on the day of the accident.", "Several angles, plate visible, taken that day."],
  estimate: ["Itemized parts and labor from a licensed shop.", "Two itemized quotes within 10% of each other."],
};
const BAD = {
  policeReport: ["None.", "The report number belongs to a different accident."],
  photos: ["Taken three weeks before the accident.", "One blurry close-up; the plate isn't visible."],
  estimate: ["One round number, no parts listed.", "Covers repairs to parts the photos show undamaged."],
};

/** Fakes have two or three weak spots. One genuine claim in four has one, so it isn't a giveaway. */
export function writeEvidence(rng: Rng, genuine: boolean, atFault: boolean): BotEvidence {
  const keys = ["policeReport", "photos", "estimate"] as const;
  const odd = pick(rng, keys);
  const some = rng() < (genuine ? 0.25 : 0.5);
  const isBad = (k: (typeof keys)[number]) => (genuine ? some && k === odd : !(some && k === odd));
  const line = (k: (typeof keys)[number]) => pick(rng, (isBad(k) ? BAD : GOOD)[k]);
  return {
    statement: pick(rng, atFault ? CRASHES.atFault : CRASHES.notAtFault),
    policeReport: line("policeReport"),
    photos: line("photos"),
    estimate: line("estimate"),
  };
}

const store = new Map<string, BotEvidence>();

/**
 * Keeps the evidence in this tab and returns its real CID (CIDv1, raw, sha2-256): what IPFS would
 * call it, without publishing made-up accidents to the public network.
 */
export function storeEvidence(evidence: BotEvidence): string {
  const digest = sha256(stringToBytes(JSON.stringify(evidence)), "bytes");
  const cid = "b" + base32(Uint8Array.from([0x01, 0x55, 0x12, 0x20, ...digest]));
  store.set(cid, evidence);
  return cid;
}
export const botEvidence = (cid: string): BotEvidence | undefined => store.get(cid);

function base32(bytes: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "";
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + alphabet[(value << (5 - bits)) & 31] : out;
}
