import { custom, defineChain, encodeAbiParameters, encodeFunctionData, getAddress, getContractAddress, toHex, type Address, type Hex } from "viem";
import { poolAbi, usdcAbi } from "@/contracts/generated";

/**
 * The sandbox: a private Ethereum chain that runs inside the browser tab (Tevm, an EVM written in
 * JavaScript). On first use it deploys the same compiled contracts as Base Sepolia, so the site
 * works with no wallet, no faucet and no gas, and time can be fast-forwarded. Refreshing the
 * page starts a new chain.
 */
export const sandboxChain = defineChain({
  id: 900, // Tevm's default chain id
  name: "Mutua sandbox",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

/** Tevm accepts unsigned transactions from any funded address, so these need no keys. */
export const DEPLOYER: Address = getAddress("0x000000000000000000000000000000000000d3d0");
export const VISITOR: Address = "0x000000000000000000000000000000000000bEEF";

/** Same pricing as script/Deploy.s.sol: $5/month + 0.1% of the car's value per month. */
const BASE_PREMIUM = 5_000_000n;
const VALUE_RATE_BPS = 10n;
const STARTING_MUSDC = 2_000_000_000n; // $2,000
const BLOCK_TIME_MS = 2_000; // Base's block time

/** Contract addresses follow from the deployer's nonce, so they're known before anything runs. */
export const sandboxDeployment = {
  usdc: getContractAddress({ from: DEPLOYER, nonce: 0n }),
  pool: getContractAddress({ from: DEPLOYER, nonce: 1n }),
  claims: getContractAddress({ from: DEPLOYER, nonce: 2n }),
  deployedAtBlock: 0,
};

type Request = (args: { method: string; params?: unknown }) => Promise<unknown>;

let booting: Promise<Request> | undefined;

/** Starts the chain and deploys Mutua, once per page load. */
function boot(): Promise<Request> {
  booting ??= (async () => {
    // Loaded only in sandbox mode: the EVM and the bytecode are most of the sandbox's weight.
    const [{ createMemoryClient }, code] = await Promise.all([
      import("@tevm/memory-client"),
      import("@/contracts/bytecode"),
    ]);
    const client = createMemoryClient({ miningConfig: { type: "auto" } });
    // The node's own handler, not client.request: that wrapper retries failures with backoff and
    // turns a revert into an "unknown RPC error" without its data, so the site couldn't name the
    // contract's custom error (e.g. NotCoveredAtAccident).
    const node = client.transport.tevm;
    const request: Request = (args) => node.request(args as Parameters<typeof node.request>[0]);

    const ETH = toHex(10n ** 24n);
    for (const address of [DEPLOYER, VISITOR]) {
      await request({ method: "anvil_setBalance", params: [address, ETH] });
    }
    const send = async (to: Address | undefined, data: Hex) => {
      const hash = (await request({ method: "eth_sendTransaction", params: [{ from: DEPLOYER, to, data }] })) as Hex;
      const receipt = (await request({ method: "eth_getTransactionReceipt", params: [hash] })) as { status: Hex };
      if (receipt?.status !== "0x1") throw new Error("Sandbox setup failed: a deployment transaction reverted.");
    };
    const args = (types: { type: string }[], values: unknown[]) => encodeAbiParameters(types, values).slice(2);
    const d = sandboxDeployment;

    await send(undefined, code.usdcBytecode);
    await send(
      undefined,
      `${code.poolBytecode}${args([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], [d.usdc, BASE_PREMIUM, VALUE_RATE_BPS])}`,
    );
    await send(undefined, `${code.claimsBytecode}${args([{ type: "address" }], [d.pool])}`);
    await send(d.pool, encodeFunctionData({ abi: poolAbi, functionName: "setClaimsContract", args: [d.claims] }));
    await send(d.pool, encodeFunctionData({ abi: poolAbi, functionName: "setDrivingOracle", args: [DEPLOYER] }));
    await send(d.usdc, encodeFunctionData({ abi: usdcAbi, functionName: "mint", args: [VISITOR, STARTING_MUSDC] }));

    const codeAt = (await request({ method: "eth_getCode", params: [d.claims, "latest"] })) as Hex;
    if (codeAt === "0x") throw new Error("Sandbox setup failed: Claims isn't at its expected address.");

    // Like Base, make a block every 2 seconds even when nobody transacts. Jury selection waits
    // for the block after a claim (its hash is the random seed), and idle blocks keep the
    // chain's clock in step with the wall clock.
    if (typeof window !== "undefined") {
      window.setInterval(() => void request({ method: "evm_mine", params: [] }), BLOCK_TIME_MS);
    }
    return request;
  })();
  return booting;
}

/**
 * An EIP-1193 provider for the sandbox: the built-in wallet (always the VISITOR account) and the
 * RPC that wagmi reads through. Requests wait until the chain has booted.
 */
export const sandboxProvider = {
  on: () => {},
  removeListener: () => {},
  async request({ method, params }: { method: string; params?: unknown }) {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [VISITOR];
      case "eth_chainId":
        return toHex(sandboxChain.id);
      case "wallet_getPermissions":
      case "wallet_requestPermissions":
        return [{ parentCapability: "eth_accounts" }];
      case "wallet_switchEthereumChain":
        return null;
    }
    const request = await boot();
    if (method === "eth_sendTransaction") {
      const [tx] = params as [{ from?: Address }];
      tx.from = VISITOR; // the built-in wallet only ever signs as the visitor
    }
    return request({ method, params });
  },
};

/**
 * The transport wagmi reads through. No retries: an in-memory chain has no flaky network, and
 * viem would otherwise retry every revert three times with backoff (about a second each time
 * the site checks a transaction that the contract would reject).
 */
export const sandboxTransport = custom(sandboxProvider, { retryCount: 0 });
