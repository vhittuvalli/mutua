import { describe, expect, it } from "vitest";
import { commitmentFor, vinHash } from "./vote";

// Expected values computed with Foundry's `cast`, i.e. exactly what Solidity produces:
//   cast keccak "$(cast abi-encode 'f(uint256,uint32,address,bool,bool,bytes32)' 7 2 <juror> true false 0x11..11)"
//   cast keccak 1HGCM82633A004352
describe("vote commitments", () => {
  it("matches Claims.commitmentFor", () => {
    const salt = `0x${"11".repeat(32)}` as const;
    expect(commitmentFor(7n, 2, "0x8fc5D58eBDc2136CE94d6014AdF0C7077441B07a", true, false, salt)).toBe(
      "0x4ae311c0c35a5086f7eb92f5b26fc48c8ec5d34e6768a3c5b666a4e5f147a28e",
    );
  });

  it("changes with the vote, so a commitment hides it", () => {
    const salt = `0x${"11".repeat(32)}` as const;
    const juror = "0x8fc5D58eBDc2136CE94d6014AdF0C7077441B07a";
    expect(commitmentFor(7n, 2, juror, true, false, salt)).not.toBe(commitmentFor(7n, 2, juror, false, false, salt));
  });
});

describe("vinHash", () => {
  it("hashes the VIN like the contract tests do", () => {
    expect(vinHash("1HGCM82633A004352")).toBe("0x2f3bc5a57c876287d96b71ebe0215fa9b8c45c3f8cf5fb3edd574c4ef032617b");
  });

  it("ignores case and surrounding spaces", () => {
    expect(vinHash(" 1hgcm82633a004352 ")).toBe(vinHash("1HGCM82633A004352"));
  });
});
