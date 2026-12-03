import { encodeAbiParameters, keccak256, toBytes, type Address, type Hex } from "viem";

/** Same as Claims.commitmentFor: keccak256(abi.encode(claimId, round, juror, approve, atFault, salt)). */
export function commitmentFor(
  claimId: bigint,
  round: number,
  juror: Address,
  approve: boolean,
  atFault: boolean,
  salt: Hex,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "uint32" },
        { type: "address" },
        { type: "bool" },
        { type: "bool" },
        { type: "bytes32" },
      ],
      [claimId, round, juror, approve, atFault, salt],
    ),
  );
}

/** A car is registered by the hash of its VIN, so the VIN itself never goes on-chain. */
export function vinHash(vin: string): Hex {
  return keccak256(toBytes(vin.trim().toUpperCase()));
}

export type SealedVote = { approve: boolean; atFault: boolean; salt: Hex };

/**
 * The salt is the secret that keeps a committed vote hidden until reveal. It's kept in this
 * browser only: lose it (clear site data, switch browser) and the vote can't be revealed.
 */
const key = (chainId: number, claimId: bigint, round: number, juror: Address) =>
  `mutua:vote:${chainId}:${claimId}:${round}:${juror.toLowerCase()}`;

export function saveVote(chainId: number, claimId: bigint, round: number, juror: Address, v: SealedVote): boolean {
  try {
    localStorage.setItem(key(chainId, claimId, round, juror), JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
}

export function loadVote(chainId: number, claimId: bigint, round: number, juror: Address): SealedVote | null {
  try {
    const raw = localStorage.getItem(key(chainId, claimId, round, juror));
    return raw ? (JSON.parse(raw) as SealedVote) : null;
  } catch {
    return null;
  }
}

/** Only ever called from a click handler, never while rendering. */
export function randomSalt(): Hex {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
