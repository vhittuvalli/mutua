import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/evidence/route";
import { fileProblem, isCid, parseManifest, uploadEvidence } from "./evidence";

const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
const post = (body: unknown) => POST(new Request("http://x/api/evidence", { method: "POST", body: JSON.stringify(body) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("evidence checks", () => {
  it("accepts real CIDs and nothing that could change a URL", () => {
    expect(isCid(CID)).toBe(true);
    expect(isCid("QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojuXBAtG")).toBe(true); // CIDv0
    for (const bad of ["", "bafy", `${CID}/../x`, `${CID}?a=b`, null]) expect(isCid(bad)).toBe(false);
  });

  it("limits file type, size and count", () => {
    const ok = { name: "a.jpg", type: "image/jpeg", size: 10 };
    expect(fileProblem([ok])).toBeNull();
    expect(fileProblem([{ ...ok, type: "image/svg+xml" }])).toMatch(/use JPEG/);
    expect(fileProblem([{ ...ok, size: 5_000_001 }])).toMatch(/over 5 MB/);
    expect(fileProblem(Array(6).fill(ok))).toMatch(/at most 5/);
  });

  it("rejects manifests with unsafe entries", () => {
    const file = { name: "a.jpg", type: "image/jpeg", cid: CID };
    expect(parseManifest({ version: 1, files: [file] })?.files).toEqual([file]);
    for (const bad of [null, {}, { version: 1, files: [] }, { version: 1, files: [null] }, { version: 1, files: [{ ...file, cid: "javascript:1" }] }, { version: 1, files: [{ ...file, type: "text/html" }] }]) {
      expect(parseManifest(bad)).toBeNull();
    }
  });
});

describe("POST /api/evidence", () => {
  it("says so when no key is configured", async () => {
    vi.stubEnv("PINATA_JWT", "");
    expect((await post({ type: "image/png", size: 5 })).status).toBe(503);
  });

  it("signs a URL limited to the declared type and size, without leaking the key", async () => {
    vi.stubEnv("PINATA_JWT", "secret-jwt");
    const pinata = vi.fn<typeof fetch>(async () => Response.json({ data: "https://upload.example/signed" }));
    vi.stubGlobal("fetch", pinata);
    const res = await post({ type: "image/png", size: 1234 });
    expect(await res.json()).toEqual({ url: "https://upload.example/signed" });
    const init = pinata.mock.calls[0][1]!;
    expect(JSON.parse(init.body as string)).toMatchObject({ network: "public", max_file_size: 1234, allow_mime_types: ["image/png"] });
    expect(init.headers).toMatchObject({ authorization: "Bearer secret-jwt" });
  });

  it("stops a visitor who uploads too much, but not other visitors", async () => {
    vi.stubEnv("PINATA_JWT", "secret-jwt");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: "https://upload.example/signed" })));
    const from = (ip: string) =>
      POST(new Request("http://x/api/evidence", { method: "POST", headers: { "x-real-ip": ip }, body: JSON.stringify({ type: "image/png", size: 5 }) }));
    for (let i = 0; i < 20; i++) expect((await from("1.1.1.1")).status).toBe(200);
    const blocked = await from("1.1.1.1");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await from("2.2.2.2")).status).toBe(200);
  });

  it("refuses bad types and sizes before calling Pinata", async () => {
    vi.stubEnv("PINATA_JWT", "secret-jwt");
    const pinata = vi.fn();
    vi.stubGlobal("fetch", pinata);
    for (const bad of [null, {}, { type: "text/html", size: 5 }, { type: "image/png", size: 5_000_001 }, { type: "image/png", size: -1 }]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(pinata).not.toHaveBeenCalled();
  });
});

it("uploads each file, then a manifest that lists them", async () => {
  const uploads: File[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/evidence") return Response.json({ url: "https://upload.example/signed" });
    const form = init.body as FormData;
    expect(form.get("network")).toBe("public");
    uploads.push(form.get("file") as File);
    return Response.json({ data: { cid: CID } });
  });
  expect(await uploadEvidence([new File(["x"], "crash.jpg", { type: "image/jpeg" })])).toBe(CID);
  expect(uploads.map((f) => f.name)).toEqual(["crash.jpg", "evidence.json"]);
  expect(parseManifest(JSON.parse(await uploads[1].text()))?.files[0]).toEqual({ name: "crash.jpg", type: "image/jpeg", cid: CID });
});
