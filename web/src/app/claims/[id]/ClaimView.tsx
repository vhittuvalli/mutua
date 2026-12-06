"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { zeroHash } from "viem";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { EvidenceCard } from "@/components/Evidence";
import { Icon } from "@/components/icons";
import { AddressLink, Button, Card, Notice, Row, StatusBadge, TxStatus, WithAction } from "@/components/ui";
import { claims, STATUS, type Status } from "@/lib/contracts";
import { countdown, date, usd } from "@/lib/format";
import { useNow, useTx } from "@/lib/useTx";
import { commitmentFor, loadVote, randomSalt, saveVote } from "@/lib/vote";
import { chain } from "@/lib/wagmi";

const JURY_SIZE = 5;

export function ClaimView() {
  const params = useParams<{ id: string }>();
  const id = /^\d+$/.test(params.id) ? BigInt(params.id) : 0n;
  const now = useNow();
  const { address } = useConnection();

  const { data } = useReadContracts({
    contracts: [
      { ...claims, functionName: "getClaim", args: [id] },
      { ...claims, functionName: "getJury", args: [id] },
      { ...claims, functionName: "getTally", args: [id] },
    ],
  });
  const claim = data?.[0].result;
  const [jury = [], , commitEnds = 0n, revealEnds = 0n, round = 0] = data?.[1].result ?? [];
  const [approveVotes = 0, denyVotes = 0, faultVotes = 0] = data?.[2].result ?? [];

  const { data: ballotReads } = useReadContracts({
    contracts: jury.map((j) => ({ ...claims, functionName: "getBallot", args: [id, round, j] }) as const),
  });
  const ballots = jury.map((_, i) => ballotReads?.[i]?.result);

  const { data: batchEnds } = useReadContract({
    ...claims,
    functionName: "batchEnds",
    args: [claim?.payoutBatch ?? 0n],
    query: { enabled: !!claim },
  });
  const { write, run, tx, busy } = useTx();

  if (!claim) return <p className="text-muted">Loading claim…</p>;
  if (claim.status === 0) return <Notice>Claim #{params.id} doesn&apos;t exist.</Notice>;

  const status = STATUS[claim.status];
  const isClaimant = address?.toLowerCase() === claim.claimant.toLowerCase();
  const commits = ballots.filter((b) => b && b.commitment !== zeroHash).length;
  const votesCast = approveVotes + denyVotes;
  const revealOpen = now >= Number(commitEnds) || commits === JURY_SIZE;
  const canResolve = status === "Voting" && (votesCast === JURY_SIZE || now >= Number(revealEnds));
  const myIndex = address ? jury.findIndex((j) => j.toLowerCase() === address.toLowerCase()) : -1;

  const send = (label: string, fn: () => Promise<`0x${string}`>, done: string) => run([{ label, send: fn }], done);

  const votes = ballots.map((b) => (b?.voted ? (b.approve ? "approve" : "deny") : b && b.commitment !== zeroHash ? "sealed" : "none") as Vote);

  return (
    <>
      <Link href="/claims" className="mb-3 inline-flex items-center gap-1 font-medium text-muted hover:text-ink">
        <Icon name="back" className="size-4" /> All claims
      </Link>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Claim #{id.toString()}</h1>
        <StatusBadge status={status} />
      </div>
      <WithAction
        actionFirst
        action={
          <Card title={status === "Voting" && myIndex >= 0 ? "You're on this jury" : "What happens next"}>
            <Progress status={status} />
            {status === "Pending" && (
              <>
                <p>
                  Waiting for a jury. Anyone can draw one: 5 staked members, picked at random from a block hash
                  nobody could know when the claim was filed.
                </p>
                <div className="mt-4 flex flex-col gap-2">
                  <Button disabled={busy} onClick={() => send("Drawing jury", () => write({ ...claims, functionName: "selectJury", args: [id] }), "Jury drawn (if it says Pending still, the random seed was too old and was refreshed: click again).")}>
                    Draw the jury
                  </Button>
                  {isClaimant && (
                    <Button variant="secondary" disabled={busy} onClick={() => send("Withdrawing", () => write({ ...claims, functionName: "withdrawClaim", args: [id] }), "Claim withdrawn and your bond returned.")}>
                      Withdraw claim
                    </Button>
                  )}
                </div>
              </>
            )}
            {status === "Voting" && (
              <div className="space-y-3">
                <p>
                  {revealOpen ? "Reveal phase" : "Commit phase"}: {commits}/{JURY_SIZE} sealed votes, {votesCast}/{JURY_SIZE} revealed.
                </p>
                {!revealOpen && <p>Sealing closes in {countdown(commitEnds, now)} (or as soon as all 5 have voted).</p>}
                {revealOpen && now < Number(revealEnds) && <p>Revealing closes in {countdown(revealEnds, now)}.</p>}
                <p className="text-sm text-muted">
                  Votes are sealed first and revealed later, so no juror can copy another. Jurors who vote with the
                  majority earn $5; the minority and no-shows lose $10 of stake.
                </p>
                {canResolve && (
                  <Button className="w-full" disabled={busy} onClick={() => send("Resolving", () => write({ ...claims, functionName: "resolve", args: [id] }), "Claim decided.")}>
                    Count the votes
                  </Button>
                )}
              </div>
            )}
            {status === "Approved" && batchEnds !== undefined && (
              <div className="space-y-3">
                <p>
                  Approved {approveVotes}–{denyVotes}. The bond went back to the claimant. Approved claims are paid together
                  each week, so if many arrive at once (a hailstorm) everyone gets the same share.
                </p>
                {now < Number(batchEnds) ? (
                  <p>This week&apos;s payout batch closes in {countdown(batchEnds, now)} ({date(batchEnds)}).</p>
                ) : (
                  <Button className="w-full" disabled={busy} onClick={() => send("Paying the batch", () => write({ ...claims, functionName: "settleBatch", args: [claim.payoutBatch] }), "Batch paid.")}>
                    Pay this week&apos;s claims
                  </Button>
                )}
              </div>
            )}
            {status === "Paid" && <p>Paid {usd(claim.paidAmount)} of {usd(claim.amount)} requested.</p>}
            {status === "Denied" && (
              <p>
                Denied ({approveVotes}–{denyVotes}). The claimant&apos;s bond was split among the jurors who voted deny.
              </p>
            )}
            {status === "Withdrawn" && <p>Withdrawn by the claimant before a jury was seated.</p>}
            {status === "Voting" && myIndex >= 0 && address && (
              <JurorPanel
                id={id}
                round={round}
                juror={address}
                committed={ballots[myIndex]?.commitment !== zeroHash}
                voted={!!ballots[myIndex]?.voted}
                commitOpen={now < Number(commitEnds)}
                revealOpen={revealOpen && now < Number(revealEnds)}
                tx={{ write, run, tx, busy }}
              />
            )}
            <TxStatus tx={tx} />
          </Card>
        }
      >
        <Card>
          <p className="text-muted">Requested</p>
          <p className="mt-1 text-4xl font-semibold tracking-tight">{usd(claim.amount)}</p>
          <div className="mt-4">
            <Row label="Claimant">
              <AddressLink address={claim.claimant} />
            </Row>
            <Row label="Accident">{date(claim.accidentTime)}</Row>
            <Row label="Filed">{date(claim.filedAt)}</Row>
            <Row label="Bond">
              {status === "Pending" || status === "Voting"
                ? `${usd(claim.bond)} held`
                : status === "Denied"
                  ? "Paid to the deny-voters"
                  : "Returned to the claimant"}
            </Row>
            {status === "Paid" && <Row label="Paid">{usd(claim.paidAmount)}</Row>}
            {(status === "Approved" || status === "Paid" || status === "Denied") && (
              <Row label="Jury on fault">{claim.claimantAtFault ? "Claimant at fault" : "Not at fault"}</Row>
            )}
            <Row label="Evidence CID">
              <span className="font-mono" title={claim.evidenceCid}>
                {claim.evidenceCid.slice(0, 16)}…
              </span>
            </Row>
          </div>
        </Card>
        <EvidenceCard cid={claim.evidenceCid} />

        {jury.length > 0 && (
          <Card title={`Jury${round > 0 ? ` (round ${round + 1})` : ""}`}>
            <VoteBar votes={votes} />
            <table className="mt-4 w-full text-[15px]">
              <tbody>
                {jury.map((j, i) => {
                  const b = ballots[i];
                  const state = !b ? "…" : b.voted ? (b.approve ? "Approve" : "Deny") + (b.claimantAtFault ? ", at fault" : "") : b.commitment !== zeroHash ? "Sealed" : "Not voted";
                  return (
                    <tr key={j} className="border-t border-line first:border-0">
                      <td className="py-2.5">
                        <AddressLink address={j} /> {i === myIndex && <span className="ml-1 text-sm text-brand-text">(you)</span>}
                      </td>
                      <td className="text-right">{state}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {faultVotes > 0 && votesCast > 0 && <p className="mt-2 text-sm text-muted">{faultVotes} of {votesCast} said the claimant caused it.</p>}
          </Card>
        )}
      </WithAction>
    </>
  );
}

/** Filed, judged, decided, paid: where the claim is, and what's left. */
function Progress({ status }: { status: Status }) {
  const steps = ["Filed", "Jury votes", status === "Denied" ? "Denied" : status === "Withdrawn" ? "Withdrawn" : "Decision", "Payout"];
  const done = { None: 0, Pending: 1, Voting: 1, Approved: 3, Denied: 3, Withdrawn: 1, Paid: 4 }[status];
  const over = status === "Denied" || status === "Withdrawn";
  return (
    <ol className="mb-5 grid grid-cols-4 gap-1.5 text-sm">
      {steps.map((step, i) => (
        <li key={step} aria-current={i === done && !over ? "step" : undefined} className={i < done ? "font-medium" : i === done && !over ? "font-semibold" : "text-muted"}>
          <span className={`mb-1.5 block h-1.5 rounded-full ${i < done ? "bg-brand" : i === done && !over ? "bg-ink" : "bg-sunken"}`} />
          {step}
        </li>
      ))}
    </ol>
  );
}

type Vote = "approve" | "deny" | "sealed" | "none";
const VOTES: [Vote, string, string][] = [
  ["approve", "approve", "bg-brand"],
  ["deny", "deny", "bg-bad"],
  ["sealed", "sealed", "bg-control"],
  ["none", "not voted", "bg-sunken"],
];

/** One block per juror, grouped by vote. */
function VoteBar({ votes }: { votes: Vote[] }) {
  return (
    <div>
      <div className="flex gap-1" aria-hidden="true">
        {VOTES.flatMap(([vote, , color]) =>
          votes.filter((v) => v === vote).map((_, i) => <span key={vote + i} className={`h-2.5 flex-1 rounded-full ${color}`} />),
        )}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        {VOTES.map(([vote, label, color]) => {
          const n = votes.filter((v) => v === vote).length;
          return (
            n > 0 && (
              <span key={vote} className="flex items-center gap-1.5">
                <span className={`size-2.5 rounded-full ${color}`} /> {n} {label}
              </span>
            )
          );
        })}
      </p>
    </div>
  );
}

function JurorPanel({
  id,
  round,
  juror,
  committed,
  voted,
  commitOpen,
  revealOpen,
  tx: { write, run, busy },
}: {
  id: bigint;
  round: number;
  juror: `0x${string}`;
  committed: boolean;
  voted: boolean;
  commitOpen: boolean;
  revealOpen: boolean;
  tx: ReturnType<typeof useTx>;
}) {
  const [approve, setApprove] = useState<boolean | null>(null);
  const [atFault, setAtFault] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const saved = committed ? loadVote(chain.id, id, round, juror) : null;

  if (voted) return <p className="mt-4 font-medium text-brand-text">Your vote is revealed and counted.</p>;

  if (!committed) {
    if (!commitOpen) return <p className="mt-4 text-bad-text">The sealing phase is over; you missed this vote.</p>;
    const seal = () => {
      if (approve === null) return;
      const salt = randomSalt();
      if (!saveVote(chain.id, id, round, juror, { approve, atFault, salt })) {
        setStorageFailed(true);
        return;
      }
      run(
        [{ label: "Sealing your vote", send: () => write({ ...claims, functionName: "commitVote", args: [id, commitmentFor(id, round, juror, approve, atFault, salt)] }) }],
        "Vote sealed. Come back here to reveal it once all jurors have voted (or the sealing phase ends).",
      );
    };
    return (
      <div className="mt-5 space-y-3 border-t border-line pt-5">
        <p className="font-medium">Look at the evidence, then vote. Is this claim genuine?</p>
        <div className="grid grid-cols-2 gap-2">
          <VoteChoice label="Genuine: approve" selected={approve === true} tone="approve" onSelect={() => setApprove(true)} />
          <VoteChoice label="Not genuine: deny" selected={approve === false} tone="deny" onSelect={() => setApprove(false)} />
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input type="checkbox" className="size-5 accent-brand" checked={atFault} onChange={(e) => setAtFault(e.target.checked)} />
          The claimant caused the accident
        </label>
        <Button className="w-full" onClick={seal} disabled={approve === null || busy}>
          Seal my vote
        </Button>
        {storageFailed && (
          <p className="text-sm text-bad-text" role="alert">
            This browser can&apos;t store your secret, so you couldn&apos;t reveal the vote later. Enable site storage and try again.
          </p>
        )}
        <p className="text-sm text-muted">
          Your choice is hidden behind a hash. The secret needed to reveal it is saved in this browser only.
        </p>
      </div>
    );
  }

  if (!saved) {
    return (
      <Notice>
        You sealed a vote, but its secret isn&apos;t in this browser, so it can&apos;t be revealed from here. Use the
        browser you voted from.
      </Notice>
    );
  }
  if (!revealOpen) return <p className="mt-4">Vote sealed. Revealing opens once all jurors have voted or the sealing phase ends.</p>;
  return (
    <div className="mt-5 border-t border-line pt-5">
      <p>
        Your sealed vote: <strong>{saved.approve ? "approve" : "deny"}</strong>
        {saved.atFault ? ", claimant at fault" : ""}.
      </p>
      <Button
        className="mt-3 w-full"
        disabled={busy}
        onClick={() =>
          run(
            [{ label: "Revealing your vote", send: () => write({ ...claims, functionName: "revealVote", args: [id, saved.approve, saved.atFault, saved.salt] }) }],
            "Vote revealed.",
          )
        }
      >
        Reveal my vote
      </Button>
    </div>
  );
}

function VoteChoice({ label, selected, tone, onSelect }: { label: string; selected: boolean; tone: "approve" | "deny"; onSelect: () => void }) {
  const styles =
    tone === "approve"
      ? { on: "bg-brand text-on-brand", off: "bg-brand-soft text-brand-text hover:ring-2 hover:ring-brand" }
      : { on: "bg-bad text-on-bad", off: "bg-bad-soft text-bad-text hover:ring-2 hover:ring-bad" };
  return (
    <label className={`relative flex min-h-14 items-center justify-center gap-1.5 rounded-xl px-2 text-center font-semibold has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-text ${selected ? styles.on : styles.off}`}>
      <input type="radio" name="vote" className="absolute inset-0 cursor-pointer opacity-0" checked={selected} onChange={onSelect} />
      {selected && <Icon name="check" className="size-4" />}
      {label}
    </label>
  );
}
