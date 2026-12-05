"use client";

import Link from "next/link";
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { shortAddr } from "@/lib/format";
import { mode, switchMode, type Mode } from "@/lib/mode";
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
        <div className="flex items-center gap-3">
          {wallet}
        </div>
      </div>
    </header>
  );
}

const MODES: [Mode, string, string][] = [
  ["sandbox", "Sandbox", "A private chain in your browser with bot members. Nothing to install."],
  ["live", "Live testnet", "The real contracts on Base Sepolia, with your own wallet."],
];

export function ModeSwitch() {
  return (
    <div className="flex rounded-lg bg-zinc-100 p-0.5 text-xs dark:bg-zinc-800" role="group" aria-label="Network">
      {MODES.map(([m, label, title]) => (
        <button
          key={m}
          title={title}
          aria-pressed={mode === m}
          onClick={() => mode !== m && switchMode(m)}
          className={`rounded-md px-2.5 py-1 font-medium ${
            mode === m
              ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-950 dark:text-white"
              : "text-zinc-500 hover:text-zinc-900 dark:hover:text-white"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function WalletButton() {
  return mode === "sandbox" ? <SandboxWallet /> : <LiveWallet />;
}

/** The built-in wallet connects itself (see Providers) and can't be disconnected. */
function SandboxWallet() {
  const { address } = useConnection();
  return (
    <span
      className="rounded-lg bg-emerald-50 px-3 py-2 font-mono text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
      title="Built-in sandbox wallet: transactions go through without confirmation."
    >
      {address ? `You: ${shortAddr(address)}` : "Starting sandbox…"}
    </span>
  );
}

function LiveWallet() {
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

export function FooterNote() {
  return mode === "sandbox"
    ? "Sandbox: the real Mutua contracts, running on a private chain in this tab. Refresh to start over. Not real insurance."
    : "Live on Base Sepolia (testnet). Not real insurance; mUSDC has no value.";
}
