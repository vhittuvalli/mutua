import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, keccak256, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { poolAbi, usdcAbi } from "../contracts/generated";
import { boot, sandboxChain, sandboxDeployment as d, sandboxTransport as transport, VISITOR } from "./sandbox";

const pub = createPublicClient({ chain: sandboxChain, transport });
const wallet = createWalletClient({ chain: sandboxChain, transport, account: VISITOR });

describe("sandbox chain", () => {
  it("deploys Mutua at the precomputed addresses and funds the visitor", async () => {
    expect(await pub.getChainId()).toBe(sandboxChain.id);
    expect(await pub.readContract({ address: d.pool, abi: poolAbi, functionName: "claimsContract" })).toBe(d.claims);
    expect(await pub.readContract({ address: d.pool, abi: poolAbi, functionName: "stablecoin" })).toBe(d.usdc);
    expect(await pub.readContract({ address: d.usdc, abi: usdcAbi, functionName: "balanceOf", args: [VISITOR] })).toBe(
      2_000_000_000n,
    );
  });

  it("lets the built-in wallet join the pool, as the site does", async () => {
    const value = 18_000_000_000n;
    const premium = await pub.readContract({ address: d.pool, abi: poolAbi, functionName: "quotePremium", args: [value, 10_000n] });
    expect(premium).toBe(23_000_000n); // $5 + 0.1% of $18,000

    for (const hash of [
      await wallet.writeContract({ address: d.usdc, abi: usdcAbi, functionName: "approve", args: [d.pool, premium] }),
      await wallet.writeContract({
        address: d.pool,
        abi: poolAbi,
        functionName: "join",
        args: [keccak256(toHex("1HGCM82633A004352")), "Honda", "Civic", 2019, value],
      }),
    ]) {
      expect((await pub.waitForTransactionReceipt({ hash })).status).toBe("success");
    }
    const member = await pub.readContract({ address: d.pool, abi: poolAbi, functionName: "getMember", args: [VISITOR] });
    expect(member.active).toBe(true);
    expect(await pub.readContract({ address: d.pool, abi: poolAbi, functionName: "poolBalance" })).toBe(premium);
  });

  it("surfaces the contract's custom error, quickly, when a call would revert", async () => {
    // The site shows "Rejected by the contract: <errorName>", so the revert data must survive.
    const started = performance.now();
    const error = await pub
      .simulateContract({ account: VISITOR, address: d.pool, abi: poolAbi, functionName: "payPremium", args: [13n] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BaseError);
    const revert = (error as BaseError).walk((e) => e instanceof ContractFunctionRevertedError);
    expect((revert as ContractFunctionRevertedError).data?.errorName).toBe("InvalidMonths");
    expect(performance.now() - started).toBeLessThan(1_000); // no retries with backoff
  });

  it("skips time exactly, keeps ticking afterwards, and stays fast over many blocks", async () => {
    const chain = await boot();
    const target = chain.now() + 30 * 86_400;
    await chain.warpTo(target);
    const t = Number((await pub.getBlock()).timestamp);
    expect(t - target).toBeGreaterThanOrEqual(0);
    expect(t - target).toBeLessThan(5);
    expect(await pub.readContract({ address: d.pool, abi: poolAbi, functionName: "isCovered", args: [VISITOR] })).toBe(false);

    const time = async (n: number) => {
      const start = performance.now();
      for (let i = 0; i < n; i++) await chain.mine();
      return performance.now() - start;
    };
    await time(100);
    const early = await time(100);
    await time(600);
    expect(await time(100)).toBeLessThan(early * 3 + 200);
  }, 60_000);
});
