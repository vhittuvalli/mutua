"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  type Hash,
} from "viem";
import { useBlock, useConnection, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { mode } from "./mode";
import { chain } from "./wagmi";

export type TxState = {
  status: "idle" | "pending" | "confirming" | "done" | "error";
  message?: string;
  hash?: Hash;
};

/** Turn a wallet/contract error into something a person can read. */
export function errorMessage(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((err) => err instanceof UserRejectedRequestError)) return "Cancelled in your wallet.";
    const revert = e.walk((err) => err instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      return `Rejected by the contract: ${revert.data?.errorName ?? revert.reason ?? "unknown reason"}`;
    }
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * Sends one or more transactions in order (e.g. approve, then join), waiting for each to be
 * mined, then refreshes every on-chain read on the page.
 */
export function useTx() {
  const { mutateAsync } = useWriteContract();
  const client = usePublicClient({ chainId: chain.id });
  const { address, chainId } = useConnection();

  /**
   * Simulate first, then send. A call the contract would reject fails here with its custom
   * error (e.g. NotCoveredAtAccident), instead of the wallet guessing at gas for a doomed
   * transaction.
   */
  const write = (async (params, options) => {
    await client!.simulateContract({ ...params, account: address } as Parameters<
      NonNullable<typeof client>["simulateContract"]
    >[0]);
    return mutateAsync(params, options);
  }) as typeof mutateAsync;
  const { mutateAsync: switchChain } = useSwitchChain();
  const queryClient = useQueryClient();
  const [tx, setTx] = useState<TxState>({ status: "idle" });

  async function run(steps: { label: string; send: () => Promise<Hash> }[], done = "Done.") {
    try {
      if (chainId !== chain.id) await switchChain({ chainId: chain.id });
      for (const [i, step] of steps.entries()) {
        const prefix = steps.length > 1 ? `Step ${i + 1}/${steps.length}: ` : "";
        setTx({ status: "pending", message: `${prefix}${step.label}${mode === "sandbox" ? "…" : ": confirm in your wallet…"}` });
        const hash = await step.send();
        setTx({ status: "confirming", message: `${prefix}${step.label}: waiting for the block…`, hash });
        const receipt = await client!.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`${step.label} failed on-chain.`);
      }
      setTx((t) => ({ status: "done", message: done, hash: t.hash }));
      await queryClient.invalidateQueries();
      return true;
    } catch (e) {
      setTx({ status: "error", message: errorMessage(e) });
      return false;
    }
  }

  const busy = tx.status === "pending" || tx.status === "confirming";
  return { write, run, tx, busy };
}

/**
 * Current time in unix seconds, as the chain sees it: the latest block's timestamp (what the
 * contracts compare deadlines against), advanced by the browser clock between refreshes.
 * Browser-only (see ClientOnly).
 */
export function useNow(): number {
  const { data: block } = useBlock({ chainId: chain.id, query: { refetchInterval: 12_000 } });
  const [wall, setWall] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setWall(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  const [fetchedAt, setFetchedAt] = useState(wall);
  const [seen, setSeen] = useState<bigint | undefined>(undefined);
  if (block && block.timestamp !== seen) {
    setSeen(block.timestamp); // adjust state during render when the block changes (React-endorsed pattern)
    setFetchedAt(wall);
  }
  if (!block) return Math.floor(wall / 1000);
  return Number(block.timestamp) + Math.max(0, Math.floor((wall - fetchedAt) / 1000));
}
