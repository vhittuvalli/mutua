import { Suspense } from "react";
import { ClaimView } from "./ClaimView";

export default function ClaimPage() {
  return (
    <Suspense fallback={<p className="text-sm text-zinc-500">Loading claim…</p>}>
      <ClaimView />
    </Suspense>
  );
}
