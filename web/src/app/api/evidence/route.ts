import { connection } from "next/server";
import { FILE_TYPES, MANIFEST_TYPE, MAX_FILE_BYTES } from "@/lib/evidence";
import { createRateLimiter } from "@/lib/rateLimit";

// A claim is at most 6 uploads (5 files and their manifest), so this is a few claims per visitor.
const perVisitor = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });
const everyone = createRateLimiter({ limit: 200, windowMs: 60 * 60_000 });

/** The gateway that serves evidence. Not a secret, but configured next to the key. */
export async function GET() {
  await connection(); // read the variable per request, not at build time
  const host = process.env.PINATA_GATEWAY?.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return Response.json({ gateway: `https://${host || "ipfs.io"}` });
}

/**
 * Hands the browser a short-lived Pinata URL for uploading one file, limited to the declared type
 * and size. The file goes straight to Pinata, and the API key never leaves the server.
 */
export async function POST(request: Request) {
  const jwt = process.env.PINATA_JWT?.trim();
  if (!jwt) return fail(503, "Uploads aren't set up on this server. Paste a CID instead.");

  const body = (await request.json().catch(() => null)) as { type?: unknown; size?: unknown } | null;
  const type = body?.type;
  const size = body?.size;
  if (typeof type !== "string" || ![...FILE_TYPES, MANIFEST_TYPE].includes(type)) return fail(400, "Unsupported file type.");
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_FILE_BYTES) {
    return fail(400, "Unsupported file size.");
  }

  // Vercel sets x-real-ip itself, so a visitor can't fake it.
  const wait = perVisitor(request.headers.get("x-real-ip") ?? "unknown") || everyone("all");
  if (wait > 0) {
    const minutes = Math.ceil(wait / 60);
    return fail(429, `Too many uploads. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`, { "retry-after": String(wait) });
  }

  const res = await fetch("https://uploads.pinata.cloud/v3/files/sign", {
    method: "POST",
    headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" },
    body: JSON.stringify({
      date: Math.floor(Date.now() / 1000),
      expires: 60,
      network: "public",
      max_file_size: size,
      allow_mime_types: [type],
    }),
  }).catch(() => null);
  if (!res?.ok) {
    console.error("Pinata refused to sign an upload:", res?.status ?? "unreachable");
    return fail(502, `The file store refused the upload (${res?.status ?? "unreachable"}).`);
  }
  const { data } = (await res.json()) as { data?: string };
  return data ? Response.json({ url: data }) : fail(502, "The file store returned no upload URL.");
}

const fail = (status: number, error: string, headers?: HeadersInit) => Response.json({ error }, { status, headers });
