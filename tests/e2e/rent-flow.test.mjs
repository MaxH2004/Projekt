// End-to-end: a landlord registers, records a tenancy, imports a bank
// statement and assigns the rent payment, all through the web interface.
//
// Needs built apps (`pnpm build`) and TEST_DATABASE_URL (name ending in _test;
// the schema is reset). Run with `pnpm e2e`.
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const root = new URL("../../", import.meta.url).pathname;
const pg = createRequire(join(root, "packages/db/package.json"))("pg");
const { migrate } = await import(join(root, "packages/db/dist/index.js"));

const DB = process.env.TEST_DATABASE_URL;
if (!DB) throw new Error("TEST_DATABASE_URL is not set");
if (!new URL(DB).pathname.endsWith("_test")) throw new Error("The e2e test resets the schema and only runs against databases whose name ends in _test");

const API_PORT = 3101;
const WEB_PORT = 3100;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
// Invented data; the IBANs are the published sample IBANs.
const OWN_IBAN = "DE89370400440532013000";
const TENANT_IBAN = "DE02120300000000202051";

const children = [];

/** RFC 6238 code for a base32 secret, computed independently of the API's implementation. */
function totp(secret, now = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "")) bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
let browser;

function start(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  child.log = () => log;
  children.push(child);
  return child;
}

async function waitFor(url, child) {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not start:\n${child.log()}`);
}

before(async () => {
  const admin = new pg.Client({ connectionString: DB });
  await admin.connect();
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(admin);
  await admin.end();

  const env = { ...process.env, NODE_ENV: "production" };
  const api = start("node", [join(root, "apps/api/dist/main.js")], {
    env: { ...env, DATABASE_URL: DB, AUTH_SECRET_KEY: randomBytes(32).toString("base64"), COOKIE_SECURE: "false", PORT: String(API_PORT), HOST: "127.0.0.1" },
  });
  const web = start("node", [join(root, "apps/web/node_modules/next/dist/bin/next"), "start", "-p", String(WEB_PORT), "-H", "127.0.0.1"], {
    cwd: join(root, "apps/web"),
    env: { ...env, API_URL: `http://127.0.0.1:${API_PORT}` },
  });
  await waitFor(`http://127.0.0.1:${API_PORT}/health`, api);
  await waitFor(`${WEB}/login`, web);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  for (const child of children) child.kill();
});

const camt = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>1</MsgId></GrpHdr>
<Stmt><Id>1</Id><Acct><Id><IBAN>${OWN_IBAN}</IBAN></Id></Acct>
<Ntry><Amt Ccy="EUR">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-02-03</Dt></BookgDt><AcctSvcrRef>E2E-1</AcctSvcrRef>
<NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Erika Musterfrau</Nm></Dbtr><DbtrAcct><Id><IBAN>${TENANT_IBAN}</IBAN></Id></DbtrAcct></RltdPties>
<RmtInf><Ustrd>Miete Februar</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
</Stmt></BkToCstmrStmt></Document>`;

test("a landlord records a tenancy and assigns a rent payment", async () => {
  const context = await browser.newContext({ locale: "de-DE", baseURL: WEB });
  const page = await context.newPage();
  const text = async (selector) => (await page.locator(selector).innerText()).replace(/\s/g, " ");
  // Waits until the element's text (with any kind of space as a plain space) contains `expected`.
  const waitForText = async (selector, expected) => {
    for (let i = 0; i < 40; i++) {
      if ((await text(selector)).includes(expected)) return;
      await page.waitForTimeout(250);
    }
    assert.fail(`"${expected}" not found in: ${await text(selector)}`);
  };

  // Register; the new account lands on the open items.
  await page.goto("/register");
  await page.getByLabel("Name (Sie oder Ihre Firma)").fill("Anna Vermieterin");
  await page.getByLabel("E-Mail").fill("anna@example.com");
  await page.getByLabel("Passwort").fill("a long enough password");
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await page.waitForURL("**/open-items");

  // Property, building, unit.
  await page.goto("/properties");
  await page.getByLabel("Name").fill("Lindenstraße 5");
  await page.getByRole("button", { name: "Anlegen" }).click();
  await page.waitForURL(/\/properties\/[0-9a-f-]{36}$/);
  await page.getByLabel("Straße und Hausnummer").fill("Lindenstraße 5");
  await page.getByLabel("PLZ").fill("12345");
  await page.getByLabel("Ort").fill("Musterstadt");
  await page.getByLabel("Bundesland").selectOption("BY");
  await page.getByRole("button", { name: "Anlegen" }).click();
  await page.getByLabel("Bezeichnung").last().fill("EG links");
  await page.getByLabel("Fläche in m²").fill("54,37");
  await page.getByRole("button", { name: "Anlegen" }).first().click();
  await page.getByText("54,37 m²").waitFor();

  // Tenant and tenancy from 16 January 2026.
  await page.goto("/persons");
  await page.getByLabel("Nachname").fill("Musterfrau");
  await page.getByLabel("Vorname").fill("Erika");
  await page.getByRole("button", { name: "Anlegen" }).click();
  await page.getByRole("cell", { name: "Erika Musterfrau" }).waitFor();

  await page.goto("/tenancies");
  await page.getByLabel("Erika Musterfrau").check();
  await page.getByLabel("Beginn").fill("2026-01-16");
  await page.getByLabel("Kaltmiete").fill("800");
  await page.getByLabel("Betriebskostenvorauszahlung").fill("150,00");
  await page.getByRole("button", { name: "Anlegen" }).click();
  await page.waitForURL(/\/tenancies\/[0-9a-f-]{36}$/);
  const tenancyUrl = page.url();

  // Charges for January (16/31 of the month) and February.
  // January: 80 000 × 16 / 31 = 41 290; 15 000 × 16 / 31 = 7 742. February: 95 000. Total 144 032.
  await page.goto("/open-items");
  for (const [month, total] of [["2026-01", "490,32 €"], ["2026-02", "1.440,32 €"]]) {
    await page.getByLabel("Monat").fill(month);
    await page.getByRole("button", { name: "Erzeugen" }).click();
    await waitForText("main", `Summe offen: ${total}`);
  }

  // Bank account and statement import.
  await page.goto("/bank");
  await page.getByLabel("Name").fill("Mietkonto");
  await page.getByLabel("IBAN").fill("DE89 3704 0044 0532 0130 00");
  await page.getByRole("button", { name: "Anlegen" }).click();
  const file = join(mkdtempSync(join(tmpdir(), "e2e-")), "statement.xml");
  writeFileSync(file, camt);
  await page.getByLabel("Kontoauszug (CAMT.053, XML)").setInputFiles(file);
  await page.getByRole("button", { name: "Importieren" }).click();
  await page.getByText("1 Buchungen importiert, 0 schon vorhanden.").waitFor();

  // Assign the payment: January in full, the rest to February (oldest first).
  await page.getByLabel("Mietzahlung von").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Zuordnen" }).click();
  await page.getByText("Keine Kontobewegungen.").waitFor();

  // Open: 144 032 − 100 000 = 44 032.
  await page.goto("/open-items");
  assert.match(await text("main"), /Summe offen: 440,32 €/);
  await page.goto(tenancyUrl);
  assert.match(await text(".figures"), /Bezahlt 1\.000,00 €.*Offen 440,32 €.*Guthaben 0,00 €/);

  // Undo the assignment: everything is open again.
  await page.goto("/bank/transactions?status=assigned");
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await page.getByText("Keine Kontobewegungen.").waitFor();
  await page.goto("/open-items");
  assert.match(await text("main"), /Summe offen: 1\.440,32 €/);

  // Wrong input is answered with a translated error, not a sentence from the API.
  await page.goto("/bank");
  await page.getByLabel("Name").last().fill("Typo");
  await page.getByLabel("IBAN").fill("DE89370400440532013001");
  await page.getByRole("button", { name: "Anlegen" }).click();
  await page.getByText("Bitte prüfen Sie Ihre Eingaben. (IBAN)").waitFor();

  await page.goto(tenancyUrl);
  await page.screenshot({ path: join(root, "tests/e2e/last-run.png"), fullPage: true });
  await context.close();
});

test("two-factor login with a recovery code, and security headers", async () => {
  const context = await browser.newContext({ locale: "de-DE", baseURL: WEB });
  const page = await context.newPage();

  const response = await page.goto("/login");
  const headers = response.headers();
  assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-powered-by"], undefined);

  await page.goto("/register");
  await page.getByLabel("Name (Sie oder Ihre Firma)").fill("Bert");
  await page.getByLabel("E-Mail").fill("bert@example.com");
  await page.getByLabel("Passwort").fill("a long enough password");
  await page.getByRole("button", { name: "Konto anlegen" }).click();
  await page.waitForURL("**/open-items");

  await page.goto("/settings");
  await page.getByRole("button", { name: "Einrichten" }).click();
  const secret = await page.locator("code").innerText();
  await page.getByLabel("Code aus der Authenticator-App").fill(totp(secret));
  await page.getByRole("button", { name: "Bestätigen und einschalten" }).click();
  await page.locator(".codes li").first().waitFor();
  const codes = await page.locator(".codes li").allInnerTexts();
  assert.equal(codes.length, 10);

  await page.getByRole("button", { name: "Abmelden" }).click();
  await page.waitForURL("**/login");
  await page.getByLabel("E-Mail").fill("bert@example.com");
  await page.getByLabel("Passwort").fill("a long enough password");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.getByText("Bitte geben Sie zusätzlich den Code aus Ihrer Authenticator-App ein.").waitFor();

  await page.getByLabel("E-Mail").fill("bert@example.com");
  await page.getByLabel("Passwort").fill("a long enough password");
  await page.getByLabel("Code aus der Authenticator-App").fill(codes[0]);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL("**/open-items");

  // The audit log shows the chart of accounts created at registration.
  await page.goto("/settings/audit-log");
  await page.getByText("INSERT account").first().waitFor();
  await context.close();
});
