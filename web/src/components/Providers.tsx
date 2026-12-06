"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { useConnect, useConnection, useConnectors, WagmiProvider } from "wagmi";
import { mode } from "@/lib/mode";
import { wagmiConfig } from "@/lib/wagmi";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { refetchInterval: 12_000 } } }));
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        {mode === "sandbox" && <ConnectSandboxWallet />}
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  );
}

/**
 * Everything here depends on the visitor's wallet and the current time, which only exist in
 * the browser. Rendering it after mount keeps the server-rendered shell static and avoids
 * hydration mismatches.
 */
export function ClientOnly({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the standard mount gate
  useEffect(() => setMounted(true), []);
  return mounted ? children : fallback;
}

/** In the sandbox the visitor is always signed in, as the built-in wallet's account. */
function ConnectSandboxWallet() {
  const { status } = useConnection();
  const [connector] = useConnectors();
  const { mutate: connect } = useConnect();
  useEffect(() => {
    if (status === "disconnected" && connector) connect({ connector });
  }, [status, connector, connect]);
  return null;
}
