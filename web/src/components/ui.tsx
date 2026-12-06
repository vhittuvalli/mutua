import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { botName } from "@/lib/bots/people";
import { explorer, type Status } from "@/lib/contracts";
import { shortAddr } from "@/lib/format";
import type { TxState } from "@/lib/useTx";

export function Card({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      {(title || actions) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="text-lg font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" }) {
  const styles = {
    primary: "bg-emerald-600 text-white hover:bg-emerald-700",
    secondary:
      "border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700",
    danger: "bg-red-600 text-white hover:bg-red-700",
  }[variant];
  return (
    <button
      className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
      {...props}
    />
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-zinc-500">{hint}</div>}
    </div>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-zinc-100 py-2 text-sm last:border-0 dark:border-zinc-800">
      <span className="text-zinc-500">{label}</span>
      <span className="text-right font-medium">{children}</span>
    </div>
  );
}

const statusColors: Record<Status, string> = {
  None: "bg-zinc-100 text-zinc-700",
  Pending: "bg-amber-100 text-amber-800",
  Voting: "bg-sky-100 text-sky-800",
  Approved: "bg-emerald-100 text-emerald-800",
  Denied: "bg-red-100 text-red-800",
  Withdrawn: "bg-zinc-100 text-zinc-600",
  Paid: "bg-emerald-600 text-white",
};

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${statusColors[status]}`}>{status}</span>;
}

export function AddressLink({ address }: { address?: string }) {
  if (!address) return null;
  const href = explorer("address", address);
  if (!href) {
    // The sandbox: its members are bots with names.
    const name = botName(address);
    return name ? <span title={address}>{name}</span> : <span className="font-mono">{shortAddr(address)}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className="font-mono hover:underline">
      {shortAddr(address)}
    </a>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-xs text-zinc-500">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-800";

export function TxStatus({ tx }: { tx: TxState }) {
  if (tx.status === "idle") return null;
  const tone =
    tx.status === "error"
      ? "text-red-600"
      : tx.status === "done"
        ? "text-emerald-600"
        : "text-zinc-600 dark:text-zinc-300";
  return (
    <p className={`mt-3 text-sm ${tone}`}>
      {tx.message}
      {tx.hash && explorer("tx", tx.hash) && (
        <>
          {" "}
          <a className="underline" href={explorer("tx", tx.hash)} target="_blank" rel="noreferrer">
            view transaction
          </a>
        </>
      )}
    </p>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
      {children}
    </div>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="font-medium text-emerald-700 hover:underline dark:text-emerald-400">
      {children}
    </Link>
  );
}
