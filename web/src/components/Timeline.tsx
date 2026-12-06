"use client";

import { useState } from "react";
import type { SimEvent } from "@/lib/bots/engine";
import { useSimulationRecord } from "@/lib/bots/simulation";
import { date } from "@/lib/format";
import { Button, Card, Segmented, TextLink } from "./ui";

export function EventList({ events }: { events: SimEvent[] }) {
  return (
    <ul className="divide-y divide-line">
      {events.map((e, i) => (
        <li key={i} className="flex flex-wrap gap-x-4 py-2.5">
          <span className="w-44 shrink-0 text-sm leading-6 text-muted">{date(e.time)}</span>
          <span className="min-w-0 flex-1 basis-60">
            {e.text} {e.claimId !== undefined && <TextLink href={`/claims/${e.claimId}`}>Claim #{e.claimId.toString()}</TextLink>}
          </span>
        </li>
      ))}
    </ul>
  );
}

const FILTERS = ["All", "Claims", "Yours"] as const;
const PAGE = 10;

/** Everything that has happened in the sandbox, newest first. */
export function Timeline() {
  const record = useSimulationRecord();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [limit, setLimit] = useState(PAGE);
  if (!record) return null;
  const events = record.timeline
    .filter((e) => (filter === "All" ? true : filter === "Claims" ? e.claimId !== undefined : e.yours))
    .reverse();
  return (
    <Card
      title="Timeline"
      actions={
        <Segmented
          label="Show events"
          options={FILTERS}
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setLimit(PAGE);
          }}
        />
      }
    >
      {events.length === 0 ? (
        <p className="text-muted">Nothing here yet. Skip ahead to make things happen.</p>
      ) : (
        <EventList events={events.slice(0, limit)} />
      )}
      {events.length > limit && (
        <Button variant="secondary" className="mt-3 w-full" onClick={() => setLimit(limit + 50)}>
          Show {Math.min(50, events.length - limit)} more
        </Button>
      )}
    </Card>
  );
}
