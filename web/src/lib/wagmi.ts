import { createConfig, http, injected } from "wagmi";
import { baseSepolia } from "wagmi/chains";

/** Base Sepolia only: the contracts are deployed there (see deployments/84532.json). */
export const chain = baseSepolia;

export const wagmiConfig = createConfig({
  chains: [baseSepolia],
  connectors: [injected()], // MetaMask, Coinbase Wallet, Rabby... any browser wallet
  transports: {
    [baseSepolia.id]: http(process.env.NEXT_PUBLIC_RPC_URL || "https://sepolia.base.org"),
  },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
