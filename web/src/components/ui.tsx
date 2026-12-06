import Link from "next/link";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { botName } from "@/lib/bots/people";
import { explorer, type Status } from "@/lib/contracts";
import { shortAddr } from "@/lib/format";
import type { TxState } from "@/lib/useTx";
import { Icon } from "./icons";

export function PageTitle({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      {children && <p className="mt-2 max-w-2xl text-muted">{children}</p>}
    </div>
  );
}

export function Card({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-card p-5 sm:p-6">
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {title && <h2 className="text-lg font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * The page's content with its main action in a side panel. On small screens they stack, with the
 * panel first if `actionFirst` (when acting matters more than reading).
 */
export function WithAction({ action, actionFirst = false, children }: { action: ReactNode; actionFirst?: boolean; children: ReactNode }) {
  const content = (
    <div key="content" className="min-w-0 space-y-6 lg:col-start-1 lg:row-start-1">
      {children}
    </div>
  );
  const panel = (
    <div key="panel" className="min-w-0 space-y-6 lg:col-start-2 lg:row-start-1">
      {action}
    </div>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
      {actionFirst ? [panel, content] : [content, panel]}
    </div>
  );
}

const buttonBase =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition-colors";
const buttonSizes = { md: "min-h-11 px-5 py-2 text-[15px]", sm: "min-h-9 px-3.5 py-1 text-sm" };
const buttonStyles = {
  primary: "bg-brand text-on-brand enabled:hover:bg-brand-hover",
  // Tinted, so it never looks like a disabled (grey) button.
  secondary: "bg-brand-soft text-brand-text ring-1 ring-inset ring-brand/40 enabled:hover:ring-2 enabled:hover:ring-brand",
  danger: "bg-bad text-on-bad enabled:hover:bg-bad-hover",
};

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof buttonStyles; size?: keyof typeof buttonSizes }) {
  return (
    <button
      className={`${buttonBase} ${buttonSizes[size]} disabled:cursor-not-allowed ${
        props.disabled ? "bg-sunken text-muted" : buttonStyles[variant]
      } ${className}`}
      {...props}
    />
  );
}

/** A link that looks like the main button, for "go and do this". */
export function ButtonLink({ href, children, className = "", onClick }: { href: string; children: ReactNode; className?: string; onClick?: () => void }) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={`${buttonBase} ${buttonSizes.md} bg-brand text-on-brand hover:bg-brand-hover ${className}`}
    >
      {children}
    </Link>
  );
}

/** A row of choices where exactly one is on. */
export function Segmented<T extends string>({ label, options, value, onChange }: { label: string; options: readonly T[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex gap-1 rounded-xl bg-sunken p-1 text-sm" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o}
          aria-pressed={o === value}
          onClick={() => onChange(o)}
          className={`rounded-lg px-3 py-1.5 font-medium ${o === value ? "bg-card shadow-sm" : "text-muted hover:text-ink"}`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      {hint && <div className="mt-0.5 text-sm text-muted">{hint}</div>}
    </div>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-line py-2.5 text-[15px] last:border-0">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right font-medium">{children}</span>
    </div>
  );
}

const statusColors: Record<Status, string> = {
  None: "bg-sunken text-muted",
  Pending: "bg-warn-soft text-warn-text",
  Voting: "bg-info-soft text-info-text",
  Approved: "bg-brand-soft text-brand-text",
  Denied: "bg-bad-soft text-bad-text",
  Withdrawn: "bg-sunken text-muted",
  Paid: "bg-brand text-on-brand",
};

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`rounded-md px-2 py-1 text-xs font-semibold ${statusColors[status]}`}>{status}</span>;
}

export function AddressLink({ address, plain = false }: { address?: string; plain?: boolean }) {
  if (!address) return null;
  const href = explorer("address", address);
  if (!href || plain) {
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
    <label className="block text-[15px]">
      <span className="font-medium">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="mt-1.5 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

// 16px text: iPhones zoom the page when a smaller input is focused.
export const inputClass =
  "w-full min-w-0 min-h-11 rounded-xl border border-control bg-card px-3.5 py-2 text-base text-ink placeholder:text-muted/70 focus:border-brand-text focus:outline-2 focus:-outline-offset-1 focus:outline-brand-text";

export function MoneyInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-muted">$</span>
      <input inputMode="decimal" {...props} className={`${inputClass} pl-7`} />
    </div>
  );
}

/** Under a form's button: what's wrong, or else what's still empty, so a grey button explains itself. */
export function FormProblems({ errors, missing }: { errors: string[]; missing: (string | false)[] }) {
  if (errors.length > 0) {
    return (
      <ul className="space-y-1 rounded-xl bg-bad-soft p-3 text-sm text-bad-text" role="alert">
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    );
  }
  const left = missing.filter(Boolean);
  return left.length > 0 ? <p className="text-center text-sm text-muted">Still needed: {left.join(", ")}</p> : null;
}

export function TxStatus({ tx }: { tx: TxState }) {
  if (tx.status === "idle") return null;
  const [tone, icon] =
    tx.status === "error"
      ? (["bg-bad-soft text-bad-text", "alert"] as const)
      : tx.status === "done"
        ? (["bg-brand-soft text-brand-text", "check"] as const)
        : (["bg-sunken text-ink", null] as const);
  return (
    <div role="status" className={`mt-4 flex gap-2.5 rounded-xl p-3 text-sm font-medium ${tone}`}>
      {icon ? (
        <Icon name={icon} />
      ) : (
        <span className="m-0.5 size-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
      )}
      <p className="min-w-0">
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
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-2.5 rounded-xl bg-warn-soft p-4 text-[15px] text-warn-text">
      <Icon name="alert" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="font-semibold text-brand-text underline-offset-4 hover:underline">
      {children}
    </Link>
  );
}
