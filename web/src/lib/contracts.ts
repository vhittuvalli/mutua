import { claimsAbi, deployments, poolAbi, usdcAbi } from "@/contracts/generated";
import { mode } from "./mode";
import { sandboxDeployment } from "./sandbox";
import { chain } from "./wagmi";

const d = mode === "sandbox" ? sandboxDeployment : deployments[chain.id];
if (!d) throw new Error(`No Mutua deployment for chain ${chain.id}: run npm run sync`);

export const pool = { address: d.pool, abi: poolAbi } as const;
export const claims = { address: d.claims, abi: claimsAbi } as const;
export const usdc = { address: d.usdc, abi: usdcAbi } as const;

/** Mirrors Claims.Status. */
export const STATUS = ["None", "Pending", "Voting", "Approved", "Denied", "Withdrawn", "Paid"] as const;
export type Status = (typeof STATUS)[number];

/** Block explorer link, or undefined in the sandbox (its chain only exists in this tab). */
export const explorer = (kind: "address" | "tx", value: string) =>
  chain.blockExplorers ? `${chain.blockExplorers.default.url}/${kind}/${value}` : undefined;
