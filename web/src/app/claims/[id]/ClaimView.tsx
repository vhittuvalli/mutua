"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { zeroHash } from "viem";
import { useConnection, useReadContract, useReadContracts } from "wagmi";
import { EvidenceCard } from "@/components/Evidence";
import { AddressLink, Button, Card, Notice, Row, StatusBadge, TextLink, TxStatus } from "@/components/ui";
import { claims, STATUS } from "@/lib/contracts";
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

  if (!claim) return <p className="text-sm text-zinc-500">Loading claim…</p>;
  if (claim.status === 0) return <Notice>Claim #{params.id} doesn&apos;t exist.</Notice>;

  const status = STATUS[claim.status];
  const isClaimant = address?.toLowerCase() === claim.claimant.toLowerCase();
  const commits = ballots.filter((b) => b && b.commitment !== zeroHash).length;
  const votesCast = approveVotes + denyVotes;
  const revealOpen = now >= Number(commitEnds) || commits === JURY_SIZE;
  const canResolve = status === "Voting" && (votesCast === JURY_SIZE || now >= Number(revealEnds));
  const myIndex = address ? jury.findIndex((j) => j.toLowerCase() === address.toLowerCase()) : -1;

  const send = (label: string, fn: () => Promise<`0x${string}`>, done: string) => run([{ label, send: fn }], done);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Claim #{id.toString()}</h1>
        <StatusBadge status={status} />
        <TextLink href="/claims">← all claims</TextLink>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Details">
          <Row label="Claimant">
            <AddressLink address={claim.claimant} />
          </Row>
          <Row label="Accident">{date(claim.accidentTime)}</Row>
          <Row label="Filed">{date(claim.filedAt)}</Row>
          <Row label="Requested">{usd(claim.amount)}</Row>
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
        </Card>

        <Card title="What happens next">
          {status === "Pending" && (
            <>
              <p className="text-sm">
                Waiting for a jury. Anyone can draw one: 5 staked members, picked at random from a block hash
                nobody could know when the claim was filed.
              </p>
              <div className="mt-4 flex gap-2">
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
            <div className="space-y-2 text-sm">
              <p>
                {revealOpen ? "Reveal phase" : "Commit phase"}: {commits}/{JURY_SIZE} sealed votes, {votesCast}/{JURY_SIZE} revealed.
              </p>
              {!revealOpen && <p>Sealing closes in {countdown(commitEnds, now)} (or as soon as all 5 have voted).</p>}
              {revealOpen && now < Number(revealEnds) && <p>Revealing closes in {countdown(revealEnds, now)}.</p>}
              <p className="text-zinc-500">
                Votes are sealed first and revealed later, so no juror can copy another. Jurors who vote with the
                majority earn $5; the minority and no-shows lose $10 of stake.
              </p>
              {canResolve && (
                <Button disabled={busy} onClick={() => send("Resolving", () => write({ ...claims, functionName: "resolve", args: [id] }), "Claim decided.")}>
                  Count the votes
                </Button>
              )}
            </div>
          )}
          {status === "Approved" && batchEnds !== undefined && (
            <div className="space-y-2 text-sm">
              <p>
                Approved {approveVotes}–{denyVotes}. The bond went back to the claimant. Approved claims are paid together
                each week, so if many arrive at once (a hailstorm) everyone gets the same share.
              </p>
              {now < Number(batchEnds) ? (
                <p>This week&apos;s payout batch closes in {countdown(batchEnds, now)} ({date(batchEnds)}).</p>
              ) : (
                <Button disabled={busy} onClick={() => send("Paying the batch", () => write({ ...claims, functionName: "settleBatch", args: [claim.payoutBatch] }), "Batch paid.")}>
                  Pay this week&apos;s claims
                </Button>
              )}
            </div>
          )}
          {status === "Paid" && <p className="text-sm">Paid {usd(claim.paidAmount)} of {usd(claim.amount)} requested.</p>}
          {status === "Denied" && (
            <p className="text-sm">
              Denied ({approveVotes}–{denyVotes}). The claimant&apos;s bond was split among the jurors who voted deny.
            </p>
          )}
          {status === "Withdrawn" && <p className="text-sm">Withdrawn by the claimant before a jury was seated.</p>}
        </Card>
      </div>

      <EvidenceCard cid={claim.evidenceCid} />

      {jury.length > 0 && (
        <Card title={`Jury${round > 0 ? ` (round ${round + 1})` : ""}`}>
          <table className="w-full text-sm">
            <tbody>
              {jury.map((j, i) => {
                const b = ballots[i];
                const state = !b ? "…" : b.voted ? (b.approve ? "Approve" : "Deny") + (b.claimantAtFault ? ", at fault" : "") : b.commitment !== zeroHash ? "Sealed" : "Not voted";
                return (
                  <tr key={j} className="border-t border-zinc-100 first:border-0 dark:border-zinc-800">
                    <td className="py-2">
                      <AddressLink address={j} /> {i === myIndex && <span className="ml-1 text-xs text-emerald-600">(you)</span>}
                    </td>
                    <td className="text-right">{state}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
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
          {faultVotes > 0 && votesCast > 0 && <p className="mt-2 text-xs text-zinc-500">{faultVotes} of {votesCast} said the claimant caused it.</p>}
          {status === "Voting" && <TxStatus tx={tx} />}
        </Card>
      )}
      {status !== "Voting" && <TxStatus tx={tx} />}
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
  const saved = committed ? loadVote(chain.id, id, round, juror) : null;

  if (voted) return <p className="mt-4 text-sm text-emerald-600">Your vote is revealed and counted.</p>;

  if (!committed) {
    if (!commitOpen) return <p className="mt-4 text-sm text-red-600">The sealing phase is over; you missed this vote.</p>;
    const seal = () => {
      if (approve === null) return;
      const salt = randomSalt();
      if (!saveVote(chain.id, id, round, juror, { approve, atFault, salt })) {
        alert("This browser can't store your secret, so you couldn't reveal the vote later. Enable site storage and try again.");
        return;
      }
      run(
        [{ label: "Sealing your vote", send: () => write({ ...claims, functionName: "commitVote", args: [id, commitmentFor(id, round, juror, approve, atFault, salt)] }) }],
        "Vote sealed. Come back here to reveal it once all jurors have voted (or the sealing phase ends).",
      );
    };
    return (
      <div className="mt-4 space-y-3 rounded-lg bg-zinc-50 p-4 text-sm dark:bg-zinc-800">
        <p className="font-medium">You&apos;re on this jury. Review the evidence, then seal your vote.</p>
        <div className="flex gap-4">
          <label className="flex items-center gap-2">
            <input type="radio" checked={approve === true} onChange={() => setApprove(true)} /> Genuine: approve
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={approve === false} onChange={() => setApprove(false)} /> Not genuine: deny
          </label>
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={atFault} onChange={(e) => setAtFault(e.target.checked)} /> The claimant caused the
          accident
        </label>
        <Button onClick={seal} disabled={approve === null || busy}>
          Seal my vote
        </Button>
        <p className="text-xs text-zinc-500">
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
  if (!revealOpen) return <p className="mt-4 text-sm">Vote sealed. Revealing opens once all jurors have voted or the sealing phase ends.</p>;
  return (
    <div className="mt-4 rounded-lg bg-zinc-50 p-4 text-sm dark:bg-zinc-800">
      <p>
        Your sealed vote: <strong>{saved.approve ? "approve" : "deny"}</strong>
        {saved.atFault ? ", claimant at fault" : ""}.
      </p>
      <Button
        className="mt-3"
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
