"use client";

import Link from "next/link";
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { shortAddr } from "@/lib/format";
import { chain } from "@/lib/wagmi";
import { Button } from "./ui";

const NAV = [
  ["/", "Dashboard"],
  ["/join", "Join"],
  ["/claims", "Claims"],
  ["/jury", "Jury duty"],
  ["/refunds", "Refunds"],
] as const;

export function Header({ wallet }: { wallet: React.ReactNode }) {
  return (
    <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-5">
          <Link href="/" className="text-lg font-bold text-emerald-700 dark:text-emerald-400">
            Mutua
          </Link>
          <nav className="flex flex-wrap gap-4 text-sm">
            {NAV.map(([href, label]) => (
              <Link key={href} href={href} className="text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white">
                {label}
              </Link>
            ))}
          </nav>
        </div>
        {wallet}
      </div>
    </header>
  );
}

export function WalletButton() {
  const { address, chainId, isConnected } = useConnection();
  const connectors = useConnectors();
  const { mutate: connect, isPending } = useConnect();
  const { mutate: disconnect } = useDisconnect();
  const { mutate: switchChain } = useSwitchChain();

  if (!isConnected) {
    const injected = connectors[0];
    return (
      <Button onClick={() => connect({ connector: injected })} disabled={isPending || !injected}>
        {isPending ? "Connecting…" : "Connect wallet"}
      </Button>
    );
  }
  if (chainId !== chain.id) {
    return (
      <Button variant="danger" onClick={() => switchChain({ chainId: chain.id })}>
        Switch to {chain.name}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="rounded-lg bg-zinc-100 px-3 py-2 font-mono text-sm dark:bg-zinc-800">{shortAddr(address)}</span>
      <Button variant="secondary" onClick={() => disconnect()}>
        Disconnect
      </Button>
    </div>
  );
}
