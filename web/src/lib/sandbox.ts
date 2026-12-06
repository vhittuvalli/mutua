import { custom, defineChain, encodeAbiParameters, encodeFunctionData, getAddress, getContractAddress, toHex, type Address, type Hex, type RpcLog } from "viem";
import { poolAbi, usdcAbi } from "@/contracts/generated";

/** Where BotBatch lives: batched actions for the bots, batched reads for everyone. */
export const BATCH: Address = getAddress("0x0000000000000000000000000000000000ba7c40");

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
  // Lets wagmi fetch a page's reads in one call (see src/sandbox/Bots.sol).
  contracts: { multicall3: { address: BATCH } },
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

/** What the sandbox's own code (bots, time controls) uses to act on the chain. */
export type SandboxChain = {
  request: Request;
  /** Sends a transaction from any account and returns its receipt. Throws if it reverts. */
  send: (from: Address, to: Address | undefined, data: Hex) => Promise<{ logs: RpcLog[] }>;
  /** Puts contract code at an address, without a deployment. */
  setCode: (address: Address, code: Hex) => Promise<void>;
  mine: () => Promise<void>;
  /** The chain's clock, in unix seconds. It ticks with real time, plus whatever was skipped. */
  now: () => number;
  /** Moves the clock forward to `time` (never back) and makes a block there. */
  warpTo: (time: number) => Promise<void>;
};

/** Tevm keeps a copy of the whole state per block and gets slower with each; only recent ones matter. */
const KEPT_STATES = 8;

let booting: Promise<SandboxChain> | undefined;

/** Starts the chain and deploys Mutua, once per page load. */
export function boot(): Promise<SandboxChain> {
  booting ??= (async () => {
    // Loaded only in sandbox mode: the EVM and the bytecode are most of the sandbox's weight.
    const [{ createMemoryClient }, { createCommon }, code] = await Promise.all([
      import("@tevm/memory-client"),
      import("@tevm/common"),
      import("@/contracts/bytecode"),
    ]);
    const client = createMemoryClient({
      miningConfig: { type: "auto" },
      // Shanghai plus the later opcodes solc uses (1153 TLOAD/TSTORE, 5656 MCOPY), and 4844 blobs
      // because Tevm expects their settings. Newer hardforks
      // also store three history entries in every block, which nothing here reads and which
      // would make each block slower than the last.
      common: createCommon({ ...sandboxChain, hardfork: "shanghai", eips: [1153, 4844, 5656] }),
    });
    // The node's own handler, not client.request: that wrapper retries failures with backoff and
    // turns a revert into an "unknown RPC error" without its data, so the site couldn't name the
    // contract's custom error (e.g. NotCoveredAtAccident).
    const node = client.transport.tevm;
    const request: Request = (args) => node.request(args as Parameters<typeof node.request>[0]);

    let skipped = 0; // seconds the clock is ahead of real time
    let last = 0; // the latest block's timestamp
    const now = () => Math.max(last, Math.floor(Date.now() / 1000) + skipped);

    // One block at a time: the visitor, the bots and the heartbeat all make blocks, and each
    // block's timestamp has to be set just before it's made.
    let queue: Promise<unknown> = Promise.resolve();
    const exclusive = <T>(job: () => Promise<T>): Promise<T> => {
      const run = queue.then(job);
      queue = run.catch(() => {}); // a failed transaction mustn't block the ones after it
      return run;
    };
    const makeBlock = (method: string, params: unknown) =>
      exclusive(async () => {
        const time = Math.max(last + 1, now());
        await request({ method: "evm_setNextBlockTimestamp", params: [toHex(time)] });
        const result = await request({ method, params });
        last = time;
        const { stateRoots, getCurrentStateRoot } = (await node.getVm()).stateManager._baseState;
        for (const root of stateRoots.keys()) {
          if (stateRoots.size <= KEPT_STATES) break;
          if (root !== getCurrentStateRoot()) stateRoots.delete(root);
        }
        return result;
      });
    const mine = async () => void (await makeBlock("evm_mine", []));
    const send = async (from: Address, to: Address | undefined, data: Hex) => {
      const hash = (await makeBlock("eth_sendTransaction", [{ from, to, data }])) as Hex;
      const receipt = (await request({ method: "eth_getTransactionReceipt", params: [hash] })) as { status: Hex; logs: RpcLog[] } | null;
      if (receipt?.status !== "0x1") throw new Error("A sandbox transaction reverted.");
      return receipt;
    };
    const warpTo = async (time: number) => {
      skipped = Math.max(skipped, time - Math.floor(Date.now() / 1000));
      await mine();
    };

    // In the queue: a block being made works on a copy of the state, and would undo this.
    const setCode = (address: Address, c: Hex) =>
      exclusive(async () => void (await request({ method: "anvil_setCode", params: [address, c] })));

    await setCode(BATCH, code.botBatchCode);
    for (const address of [DEPLOYER, VISITOR]) {
      await request({ method: "anvil_setBalance", params: [address, toHex(10n ** 24n)] });
    }
    const deploy = (data: Hex) => send(DEPLOYER, undefined, data);
    const setup = (to: Address, data: Hex) => send(DEPLOYER, to, data);
    const args = (types: { type: string }[], values: unknown[]) => encodeAbiParameters(types, values).slice(2);
    const d = sandboxDeployment;

    await deploy(code.usdcBytecode);
    await deploy(
      `${code.poolBytecode}${args([{ type: "address" }, { type: "uint256" }, { type: "uint256" }], [d.usdc, BASE_PREMIUM, VALUE_RATE_BPS])}`,
    );
    await deploy(`${code.claimsBytecode}${args([{ type: "address" }], [d.pool])}`);
    await setup(d.pool, encodeFunctionData({ abi: poolAbi, functionName: "setClaimsContract", args: [d.claims] }));
    await setup(d.pool, encodeFunctionData({ abi: poolAbi, functionName: "setDrivingOracle", args: [DEPLOYER] }));
    await setup(d.usdc, encodeFunctionData({ abi: usdcAbi, functionName: "mint", args: [VISITOR, STARTING_MUSDC] }));

    const codeAt = (await request({ method: "eth_getCode", params: [d.claims, "latest"] })) as Hex;
    if (codeAt === "0x") throw new Error("Sandbox setup failed: Claims isn't at its expected address.");

    // Like Base, make a block every 2 seconds even when nobody transacts. Jury selection waits
    // for the block after a claim (its hash is the random seed), and idle blocks keep the
    // chain's clock in step with the wall clock.
    if (typeof window !== "undefined") {
      window.setInterval(() => void mine(), BLOCK_TIME_MS);
    }
    return {
      // Transactions and blocks sent through the provider keep to the same queue and clock.
      request: ({ method, params }) =>
        method === "eth_sendTransaction" || method === "evm_mine" ? makeBlock(method, params) : request({ method, params }),
      send,
      setCode,
      mine,
      now,
      warpTo,
    };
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
    const { request } = await boot();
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
