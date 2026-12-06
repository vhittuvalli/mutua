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
  await page.getByText("Sandbox time:").waitFor({ timeout: 60000 });
  console.log(`  ok: 30 bots joined after ${Date.now() - started} ms`);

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

  step("skipping time: bots judge the claim and it's decided");
  const status = page.getByRole("region", { name: "Sandbox time" }).getByRole("status");
  // Skips pause when the visitor is drawn for a jury; skipping again carries on without voting.
  const skip = async (label) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await status.getByText("Sandbox time:").waitFor({ timeout: 120000 });
  };
  const decided = page.locator("main").getByText(/^(Paid \$[0-9.,]+ of \$800.00 requested|Denied \()/);
  for (let i = 0; i < 8 && !(await decided.isVisible()); i++) await skip("+1 week");
  await decided.waitFor({ timeout: 15000 });
  console.log("  ok:", (await decided.textContent()).slice(0, 60));
  await page.screenshot({ path: `${out}/sandbox-claim.png`, fullPage: true });

  step("a whole year passes and the visitor collects a refund");
  await nav("Refunds");
  const collect = page.getByRole("button", { name: /^Collect/ });
  const yearStarted = Date.now();
  for (let i = 0; i < 30 && !(await collect.isVisible()); i++) {
    await skip("To year end");
    await page.waitForTimeout(500);
  }
  console.log(`  ok: year simulated in ${Date.now() - yearStarted} ms`);
  await page.screenshot({ path: `${out}/sandbox-year-end.png`, fullPage: true });
  await click(/^Collect/, "You collected this refund");

  step("the dashboard charts the year and lists everything that happened");
  await nav("Dashboard");
  const balanceChart = page.getByRole("img", { name: /^Pool balance from/ });
  await balanceChart.hover();
  await page.locator("main").getByText(/^\$[0-9,.]+$/).first().waitFor();
  await page.getByRole("img", { name: /^Share of premiums refunded/ }).waitFor();
  await page.getByRole("button", { name: "Yours", exact: true }).click();
  await page.getByText("You joined with your 2019 Honda Civic.").waitFor();
  await page.getByText("You filed a claim for $800.").waitFor();
  console.log("  ok: charts and timeline");
  await page.screenshot({ path: `${out}/sandbox-history.png`, fullPage: true });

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
