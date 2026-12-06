"use client";

import Link from "next/link";
import { useState } from "react";
import { useReadContract, useReadContracts } from "wagmi";
import { claims, STATUS } from "@/lib/contracts";
import { date, usd } from "@/lib/format";
import { Icon } from "./icons";
import { AddressLink, Card, StatusBadge, TextLink } from "./ui";

const OPEN = ["Pending", "Voting", "Approved"];
const FILTERS = ["All", "Open", "Closed"] as const;

/** Claims, newest first. With `latest`, only that many, and a link to the rest. */
export function ClaimList({ latest }: { latest?: number }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const { data: count } = useReadContract({ ...claims, functionName: "claimCount" });
  const total = Number(count ?? 0n);
  const ids = Array.from({ length: Math.min(total, latest ?? total) }, (_, i) => BigInt(total - i));
  const { data } = useReadContracts({
    contracts: ids.map((id) => ({ ...claims, functionName: "getClaim", args: [id] }) as const),
  });
  const shown = ids
    .map((id, i) => ({ id, claim: data?.[i]?.result }))
    .filter(({ claim }) => filter === "All" || (claim && OPEN.includes(STATUS[claim.status]) === (filter === "Open")));

  return (
    <Card
      title={latest ? "Latest claims" : "All claims"}
      actions={
        latest ? (
          <TextLink href="/claims">See all</TextLink>
        ) : (
          <div className="flex gap-1 rounded-xl bg-sunken p-1 text-sm" role="group" aria-label="Show claims">
            {FILTERS.map((f) => (
              <button
                key={f}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={`rounded-lg px-3 py-1.5 font-medium ${filter === f ? "bg-card shadow-sm" : "text-muted hover:text-ink"}`}
              >
                {f}
              </button>
            ))}
          </div>
        )
      }
    >
      {shown.length === 0 ? (
        <p className="text-muted">{count === undefined ? "Loading…" : total === 0 ? "No claims yet." : `No ${filter.toLowerCase()} claims.`}</p>
      ) : (
        <ul className="-mx-3 -mb-3">
          {shown.map(({ id, claim }) => (
            <li key={id.toString()} className="border-t border-line first:border-0">
              <Link href={`/claims/${id}`} className="flex items-center gap-3 rounded-xl p-3 transition-colors hover:bg-sunken">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">
                    Claim #{id.toString()}
                    {claim && (
                      <span className="font-normal text-muted">
                        {" "}
                        by <AddressLink address={claim.claimant} plain />
                      </span>
                    )}
                  </div>
                  <div className="text-sm text-muted">{claim && date(claim.filedAt)}</div>
                </div>
                <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                  <span className="font-semibold tabular-nums">{claim && usd(claim.amount)}</span>
                  <span className="text-right sm:w-20">{claim && <StatusBadge status={STATUS[claim.status]} />}</span>
                </div>
                <Icon name="chevron" className="size-4 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
