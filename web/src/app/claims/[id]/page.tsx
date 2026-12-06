import { Suspense } from "react";
import { ClaimView } from "./ClaimView";

export default function ClaimPage() {
  return (
    <Suspense fallback={<p className="text-muted">Loading claim…</p>}>
      <ClaimView />
    </Suspense>
  );
}
