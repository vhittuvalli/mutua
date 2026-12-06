"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { useConnect, useConnection, useConnectors, useDisconnect, useReadContract, useSwitchChain } from "wagmi";
import { usdc } from "@/lib/contracts";
import { shortAddr, usd } from "@/lib/format";
import { mode, switchMode, type Mode } from "@/lib/mode";
import { chain } from "@/lib/wagmi";
import { Icon } from "./icons";
import { Button, Card } from "./ui";

const NAV = [
  ["/", "Dashboard", "home"],
  ["/join", "Join", "shield"],
  ["/claims", "Claims", "claim"],
  ["/jury", "Jury duty", "jury"],
  ["/refunds", "Refunds", "refund"],
] as const;

export function Header({ wallet }: { wallet: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-card">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2 text-xl font-bold tracking-tight">
            <span className="grid size-8 place-items-center rounded-lg bg-brand text-on-brand">
              <Icon name="shield" />
            </span>
            Mutua
          </Link>
          {/* A claim's address isn't known when the page is built, so the highlight comes after. */}
          <Suspense fallback={<NavLinks />}>
            <Nav />
          </Suspense>
        </div>
        <div className="flex items-center gap-2">{wallet}</div>
      </div>
    </header>
  );
}

function Nav() {
  return <NavLinks path={usePathname()} />;
}

/** Links in the header on wide screens, a tab bar along the bottom on small ones. */
function NavLinks({ path = "" }: { path?: string }) {
  return (
    <nav className="fixed inset-x-0 bottom-0 flex border-t border-line bg-card pb-[env(safe-area-inset-bottom)] lg:static lg:gap-1 lg:border-0 lg:pb-0">
      {NAV.map(([href, label, icon]) => {
        const active = href === "/" ? path === "/" : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex min-w-0 flex-1 flex-col items-center gap-1 py-2 text-xs font-medium transition-colors lg:flex-none lg:rounded-lg lg:px-3 lg:text-[15px] ${
              active ? "text-brand-text lg:bg-brand-soft" : "text-muted hover:text-ink lg:hover:bg-sunken"
            }`}
          >
            <Icon name={icon} className="size-6 lg:hidden" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

const MODES: [Mode, string, string][] = [
  ["sandbox", "Sandbox", "A private chain in your browser with bot members. Nothing to install."],
  ["live", "Live testnet", "The real contracts on Base Sepolia, with your own wallet."],
];

export function ModeSwitch() {
  return (
    <div className="flex rounded-xl bg-sunken p-1 text-sm" role="group" aria-label="Network">
      {MODES.map(([m, label, title]) => (
        <button
          key={m}
          title={title}
          aria-pressed={mode === m}
          onClick={() => mode !== m && switchMode(m)}
          className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 font-medium ${
            mode === m ? "bg-card text-ink shadow-sm" : "text-muted hover:text-ink"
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

function Cash({ address }: { address: `0x${string}` }) {
  const { data } = useReadContract({ ...usdc, functionName: "balanceOf", args: [address] });
  return (
    <span className="hidden px-2 text-right text-xs leading-tight text-muted sm:block" title="Your mUSDC, a test stablecoin">
      Cash
      <span className="block text-sm font-semibold text-ink">{usd(data)}</span>
    </span>
  );
}

const chip = "hidden rounded-xl bg-brand-soft px-3 py-2 font-mono text-sm text-brand-text sm:block";

/** The built-in wallet connects itself (see Providers) and can't be disconnected. */
function SandboxWallet() {
  const { address } = useConnection();
  return (
    <>
      {address && <Cash address={address} />}
      <span className={chip} title="Built-in sandbox wallet: transactions go through without confirmation.">
        {address ? `You: ${shortAddr(address)}` : "Starting sandbox…"}
      </span>
    </>
  );
}

function LiveWallet() {
  const { address, chainId, isConnected } = useConnection();
  const { mutate: disconnect } = useDisconnect();
  const { mutate: switchChain } = useSwitchChain();

  if (!isConnected || !address) return <ConnectButton label="Connect wallet" size="sm" />;
  if (chainId !== chain.id) {
    return (
      <Button size="sm" variant="danger" onClick={() => switchChain({ chainId: chain.id })}>
        Switch to {chain.name}
      </Button>
    );
  }
  return (
    <>
      <Cash address={address} />
      <span className={chip}>{shortAddr(address)}</span>
      <Button size="sm" variant="secondary" onClick={() => disconnect()}>
        Disconnect
      </Button>
    </>
  );
}

function ConnectButton({ label, size, showError }: { label: string; size?: "sm" | "md"; showError?: boolean }) {
  const [injected] = useConnectors();
  const { mutate: connect, isPending, error } = useConnect();
  return (
    <>
      <Button size={size} onClick={() => connect({ connector: injected })} disabled={isPending || !injected}>
        {isPending ? "Connecting…" : label}
      </Button>
      {showError && error && (
        <p className="mt-3 text-sm text-bad-text" role="alert">
          {(error.name as string) === "ProviderNotFoundError"
            ? "No wallet found in this browser. Install one such as MetaMask, or use the sandbox instead."
            : "The wallet didn't connect. Open it and try again."}
        </p>
      )}
    </>
  );
}

/** Shown in place of anything that needs an account, with both ways to get one. */
export function ConnectPrompt({ title }: { title: string }) {
  if (mode === "sandbox") return <p className="text-muted">Starting sandbox…</p>;
  return (
    <Card title={title}>
      <p className="mb-4 text-muted">Live mode uses your own browser wallet on {chain.name}. The sandbox needs no wallet.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" className="order-last" onClick={() => switchMode("sandbox")}>
          Use the sandbox
        </Button>
        <div>
          <ConnectButton label="Connect a wallet" showError />
        </div>
      </div>
    </Card>
  );
}

export function FooterNote() {
  return mode === "sandbox"
    ? "Sandbox: the real Mutua contracts, running on a private chain in this tab. Refresh to start over. Not real insurance."
    : "Live on Base Sepolia (testnet). Not real insurance; mUSDC has no value.";
}
