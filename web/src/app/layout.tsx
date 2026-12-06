import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { FooterNote, Header, ModeSwitch, WalletButton } from "@/components/Header";
import { ClientOnly, Providers } from "@/components/Providers";
import { TimeControls } from "@/components/TimeControls";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Mutua: peer-to-peer car insurance",
  description:
    "Members pool premiums in a smart contract, juries of members decide claims, and safe drivers get money back. Try it in an in-browser sandbox, or live on Base Sepolia.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        <Providers>
          <Header
            wallet={
              <ClientOnly>
                <ModeSwitch />
                <WalletButton />
              </ClientOnly>
            }
          />
          <ClientOnly>
            <TimeControls />
          </ClientOnly>
          <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
            <ClientOnly fallback={<p className="text-sm text-zinc-500">Loading…</p>}>{children}</ClientOnly>
          </main>
          <footer className="border-t border-zinc-200 py-4 text-center text-xs text-zinc-500 dark:border-zinc-800">
            <ClientOnly fallback="Not real insurance; mUSDC has no value.">
              <FooterNote />
            </ClientOnly>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
