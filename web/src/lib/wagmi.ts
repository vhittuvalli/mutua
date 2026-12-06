import type { Chain, Transport } from "viem";
import { createConfig, http, injected } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { mode } from "./mode";
import { sandboxChain, sandboxProvider, sandboxTransport } from "./sandbox";

/** Live: Base Sepolia, where the contracts are deployed (see deployments/84532.json). */
const live = {
  chain: baseSepolia,
  connector: injected(), // MetaMask, Coinbase Wallet, Rabby... any browser wallet
  transport: http(process.env.NEXT_PUBLIC_RPC_URL || "https://sepolia.base.org"),
};

/** Sandbox: the in-browser chain, with a built-in wallet that needs no extension. */
const sandbox = {
  chain: sandboxChain,
  connector: injected({ target: { id: "sandbox", name: "Sandbox wallet", provider: sandboxProvider as never } }),
  transport: sandboxTransport,
};

const active = mode === "live" ? live : sandbox;

export const chain = active.chain;

export const wagmiConfig = createConfig({
  // One chain per page load (see mode.ts), so the config is typed for "a chain", not both.
  chains: [active.chain as Chain],
  connectors: [active.connector],
  transports: { [active.chain.id]: active.transport as Transport },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
