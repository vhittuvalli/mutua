// End-to-end UI test of sandbox mode: the real contracts on the in-browser chain, with the
// built-in wallet. Needs no anvil, no network and no wallet extension.
//
//   ./e2e/run-sandbox.sh    (builds and starts the app, then runs this)
//
// The sandbox chain lives in the page, so the test moves between pages with the nav links (a
// full reload would start a new chain).
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const APP = process.env.APP_URL ?? "http://localhost:3124";
const out = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "screenshots");

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

// A stand-in for Pinata, so the test needs no key and uploads nothing: it keeps what the page
// uploads and serves it back from the "gateway" under made-up CIDs.
const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const FAKE = "https://pinata.test";
const cors = { "access-control-allow-origin": "*" };
const photoCid = "b" + "a".repeat(58);
const manifestCid = "b" + "c".repeat(58);
let manifest;
await page.route("**/api/evidence", (r) =>
  r.fulfill({ json: r.request().method() === "POST" ? { url: `${FAKE}/upload` } : { gateway: FAKE } }),
);
await page.route(`${FAKE}/**`, (r) => {
  const url = r.request().url();
  if (url.endsWith("/upload")) {
    const json = r.request().postDataBuffer()?.toString("latin1").match(/\{"version":1.*\}/)?.[0];
    if (json) manifest = json;
    return r.fulfill({ headers: cors, json: { data: { cid: json ? manifestCid : photoCid } } });
  }
  if (url.endsWith(manifestCid)) return r.fulfill({ headers: cors, contentType: "application/json", body: manifest });
  return r.fulfill({ headers: cors, contentType: "image/png", body: PHOTO });
});

async function click(name, done) {
  await page.getByRole("button", { name }).click();
  await page.getByText(done).first().waitFor({ timeout: 30000 });
  console.log("  ok:", typeof name === "string" ? name : name.source);
}
const nav = (label) => page.getByRole("navigation").getByRole("link", { name: label, exact: true }).click();
const step = (s) => console.log("==", s);

try {
  step("the sandbox boots with the built-in wallet signed in and funded");
  const started = Date.now();
  await page.goto(APP + "/");
  await page.getByText("You: 0x0000…bEEF").waitFor({ timeout: 30000 });
  await page.getByText("$2,000.00").first().waitFor({ timeout: 30000 });
  console.log(`  ok: ready in ${Date.now() - started} ms`);
  await page.getByRole("button", { name: "Sandbox", pressed: true }).waitFor();

  step("visitor joins and pays ahead, with no wallet prompts");
  await nav("Join");
  await page.getByPlaceholder("1HGCM82633A004352").fill("1HGCM82633A004352");
  await page.getByPlaceholder("Honda").fill("Honda");
  await page.getByPlaceholder("Civic").fill("Civic");
  await page.getByPlaceholder("2019").fill("2019");
  await page.getByPlaceholder("18000").fill("18000");
  await page.getByText("$23.00").first().waitFor(); // $5 + 0.1% x $18,000
  await click("Join and pay first month", "You're a member");
  await nav("Dashboard");
  await page.getByText("2019 Honda Civic").waitFor();
  await click(/^Pay \$/, "Premium paid");
  await page.screenshot({ path: `${out}/sandbox-dashboard.png`, fullPage: true });

  step("visitor stakes as a juror");
  await nav("Jury duty");
  await click("Stake $50 and register", "You're a juror");

  step("visitor files a claim");
  await nav("Claims");
  // The chain's clock runs ahead of the browser's (each block is at least a second after the
  // last), so the accident time comes from the chain: the "Now" button.
  await page.getByRole("button", { name: "Now", exact: true }).click();
  await page.getByPlaceholder("1500").fill("800");
  const picker = page.getByLabel("Photos and police report");
  await picker.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
  await page.getByText("notes.txt: use JPEG, PNG, WebP or PDF.").waitFor();
  await picker.setInputFiles({ name: "crash.png", mimeType: "image/png", buffer: PHOTO });
  await click("Upload to IPFS", "Uploaded. The CID is filled in.");
  await page.getByText("Bond: $80.00").waitFor();
  await click("File claim", "You have an open claim");

  step("the claim page shows the evidence");
  await page.getByRole("link", { name: "#1" }).first().click();
  const photo = page.getByRole("img", { name: "crash.png" });
  await photo.waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('img[alt="crash.png"]')?.naturalWidth > 0);
  console.log("  ok: photo loaded through the manifest");

  step("a contract revert reaches the page by name");
  await page.waitForTimeout(4500); // the jury's random seed is the next block's hash (2s blocks)
  // The visitor is the only juror and can't judge their own claim, so the contract refuses.
  await click("Draw the jury", "Rejected by the contract: NotEnoughJurors");
  await page.screenshot({ path: `${out}/sandbox-claim.png`, fullPage: true });

  step("switching to live mode asks for a real wallet");
  await page.getByRole("button", { name: "Live testnet" }).click();
  await page.getByRole("button", { name: "Connect wallet" }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Live testnet", pressed: true }).waitFor();
  console.log("  ok: live mode");

  console.log(errors.length ? "PAGE ERRORS:\n" + errors.join("\n") : "E2E PASSED, no page errors");
  if (errors.length) process.exitCode = 1;
} catch (e) {
  await page.screenshot({ path: `${out}/sandbox-failure.png`, fullPage: true });
  console.log("E2E FAILED:", e.message);
  if (errors.length) console.log("page errors:", errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
