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
      <body className="flex min-h-full flex-col bg-page pb-[calc(4rem+env(safe-area-inset-bottom))] text-ink lg:pb-0">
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
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">
            <ClientOnly fallback={<p className="text-muted">Loading…</p>}>{children}</ClientOnly>
          </main>
          <footer className="border-t border-line px-4 py-5 text-center text-sm text-muted">
            <ClientOnly fallback="Not real insurance; mUSDC has no value.">
              <FooterNote />
            </ClientOnly>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
