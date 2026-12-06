// End-to-end UI test against an anvil fork of Base Sepolia (the real deployed contracts).
// A fake injected wallet forwards requests to anvil, which impersonates any address, so the
// test clicks through every flow (join, pay, file, jury vote, payout, staking) without MetaMask.
//
//   ./e2e/run.sh            (starts the fork and the app, then runs this)
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const RPC = "http://127.0.0.1:8545";
const APP = "http://localhost:3123";
const out = process.argv[2] ?? join(ROOT, "web", "e2e", "screenshots");
const rpc = async (method, params = []) => {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
};
const NEWBIE = "0x000000000000000000000000000000000000bEEF";
const MEMBERS = JSON.parse(await readFile(join(ROOT, "deployments", "84532-members.json"), "utf8")).members;
for (const a of [NEWBIE, ...MEMBERS]) await rpc("anvil_setBalance", [a, "0x56BC75E2D63100000"]);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1200, height: 1000 } });
await ctx.addInitScript(() => {
  localStorage.setItem("mutua-mode", "live"); // the site defaults to the in-browser sandbox
  window.ethereum = {
    isMetaMask: true,
    on: () => {},
    removeListener: () => {},
    async request({ method, params = [] }) {
      const acct = localStorage.getItem("e2e-account");
      if (method === "eth_requestAccounts" || method === "eth_accounts") return acct ? [acct] : [];
      if (method === "eth_chainId") return "0x14a34";
      if (method.startsWith("wallet_")) return method === "wallet_getPermissions" ? [] : null;
      if (method === "eth_sendTransaction") params[0].from = acct;
      const r = await fetch("http://127.0.0.1:8545", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const j = await r.json();
      if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
      return j.result;
    },
  };
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

async function as(account, path) {
  await page.goto(APP + "/");
  await page.evaluate((a) => localStorage.setItem("e2e-account", a), account);
  await page.goto(APP + path);
  const connect = page.getByRole("button", { name: "Connect wallet" });
  const disconnect = page.getByRole("button", { name: "Disconnect" });
  await connect.or(disconnect).first().waitFor({ timeout: 10000 });
  // The site may reconnect by itself and replace the button mid-click; "Disconnect" settles it.
  if (await connect.isVisible()) await connect.click({ timeout: 3000 }).catch(() => {});
  await disconnect.waitFor({ timeout: 10000 });
}
async function click(name, done) {
  await page.getByRole("button", { name }).click();
  await page.getByText(done).first().waitFor({ timeout: 30000 });
  console.log("  ok:", typeof name === "string" ? name : name.source);
}
const step = (s) => console.log("==", s);

try {
  step("new member gets test dollars, joins, pays ahead");
  await as(NEWBIE, "/");
  await click("Get $1,000 of mUSDC", "Added $1,000");
  await page.goto(APP + "/join");
  await page.getByPlaceholder("1HGCM82633A004352").fill("2T1BURHE0JC123456");
  await page.getByPlaceholder("Honda").fill("Toyota");
  await page.getByPlaceholder("Civic").fill("Corolla");
  await page.getByPlaceholder("2019").fill("2018");
  await page.getByPlaceholder("18000").fill("15000");
  await page.getByText("$20.00").first().waitFor(); // $5 + 0.1% x $15,000
  await click("Join and pay first month", "You're a member");
  await page.goto(APP + "/");
  await page.getByText("2018 Toyota Corolla").waitFor();
  await click(/^Pay \$/, "Premium paid");
  await page.screenshot({ path: `${out}/e2e-dashboard.png`, fullPage: true });

  step("new member files a claim");
  await page.goto(APP + "/claims");
  const localTime = (msAgo) =>
    page.evaluate((ago) => {
      const d = new Date(Date.now() - ago);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      return d.toISOString().slice(0, 19);
    }, msAgo);
  // An accident before coverage started is caught by the form.
  await page.locator('input[type="datetime-local"]').fill(await localTime(600e3));
  await page.getByPlaceholder("1500").fill("800");
  await page.getByPlaceholder("bafy…").fill("bafybeie2etestevidencecid");
  await page.getByText("You weren't covered then").waitFor();
  console.log("  ok: form rejects an accident before coverage");
  // A real one, a few seconds ago (the chain is moved ahead so it's safely after joining).
  await rpc("evm_increaseTime", [60]);
  await rpc("anvil_mine", ["0x1"]);
  await page.locator('input[type="datetime-local"]').fill(await localTime(2e3));
  await page.getByText("Bond: $80.00").waitFor();
  await click("File claim", "You have an open claim");
  const id = 2;

  step("anyone draws the jury");
  await rpc("anvil_mine", ["0x2"]);
  await page.goto(`${APP}/claims/${id}`);
  await click("Draw the jury", "Jury drawn");
  await page.getByText("Commit phase").waitFor();

  step("each juror seals a vote in the UI (4 approve, 1 deny)");
  const jurors = await page.locator("table tr td:first-child a").allTextContents();
  const full = (short) => MEMBERS.find((m) => m.startsWith(short.slice(0, 6)) && m.endsWith(short.slice(-4)));
  const jury = jurors.map(full);
  if (jury.some((j) => !j) || jury.length !== 5) throw new Error("couldn't map jurors: " + jurors);
  for (const [i, j] of jury.entries()) {
    await as(j, `/claims/${id}`);
    await page.getByLabel(i < 4 ? "Genuine: approve" : "Not genuine: deny").check();
    await click("Seal my vote", "Vote sealed");
  }

  step("each juror reveals");
  for (const j of jury) {
    await as(j, `/claims/${id}`);
    await click("Reveal my vote", "Vote revealed");
  }
  await page.screenshot({ path: `${out}/e2e-voted.png`, fullPage: true });

  step("count votes, wait for the week, pay the batch");
  await click("Count the votes", "Claim decided");
  await page.getByText("Approved 4–1").waitFor();
  await rpc("evm_increaseTime", [7 * 86400]);
  await rpc("anvil_mine", ["0x1"]);
  await page.reload();
  await click("Pay this week's claims", "Batch paid");
  await page.getByText(/^Paid \$[0-9.,]+ of \$800.00 requested/).waitFor();
  await page.screenshot({ path: `${out}/e2e-paid.png`, fullPage: true });

  step("jury duty page: newbie stakes as a juror");
  await as(NEWBIE, "/jury");
  await click("Stake $50 and register", "You're a juror");
  await page.getByText("Registered juror").waitFor();

  step("refunds page renders");
  await page.goto(APP + "/refunds");
  await page.getByText("This year (year 1)").waitFor();
  await page.screenshot({ path: `${out}/e2e-refunds.png`, fullPage: true });

  console.log(errors.length ? "PAGE ERRORS:\n" + errors.join("\n") : "E2E PASSED, no page errors");
} catch (e) {
  await page.screenshot({ path: `${out}/e2e-failure.png`, fullPage: true });
  console.log("E2E FAILED:", e.message);
  if (errors.length) console.log("page errors:", errors.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
}
