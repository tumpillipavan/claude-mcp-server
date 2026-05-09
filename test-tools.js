/**
 * test-tools.js — Multi-user smoke test
 *
 * Tests both:
 *   A) Your default sheet (from .env → GOOGLE_SHEET_ID)
 *   B) A custom sheetId passed inline (simulates a "friend" using their own sheet)
 *
 * Usage:
 *   node test-tools.js
 *   node test-tools.js <friend_sheet_id>
 */

import "dotenv/config";
import { google } from "googleapis";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── Resolve sheet ID ──────────────────────────────────────────────────────────
// Priority: CLI arg → GOOGLE_SHEET_ID env var
const TARGET_SHEET_ID = process.argv[2] || process.env.GOOGLE_SHEET_ID;

if (!TARGET_SHEET_ID) {
  console.error("❌ No sheet ID found.");
  console.error("   Either set GOOGLE_SHEET_ID in .env");
  console.error("   Or pass it as an argument: node test-tools.js YOUR_SHEET_ID");
  process.exit(1);
}

const CREDENTIALS_PATH =
  process.env.GOOGLE_CREDENTIALS_PATH || path.join(__dirname, "credentials.json");

const OAUTH_CREDENTIALS_PATH = path.join(__dirname, "oauth_credentials.json");
const TOKEN_PATH = path.join(__dirname, "token.json");

/* ─── OLD SERVICE ACCOUNT AUTH (Commented out per request) ────────────
function getAuth() {
  if (fs.existsSync(CREDENTIALS_PATH)) {
    const creds = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, "utf8"));
    return new google.auth.GoogleAuth({
      credentials: creds,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
  }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    return new google.auth.GoogleAuth({
      credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON),
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
  }
  throw new Error("No credentials found. Provide credentials.json or GOOGLE_SERVICE_ACCOUNT_JSON.");
}
──────────────────────────────────────────────────────────────────────── */

// ─── NEW OAUTH 2.0 AUTH ───────────────────────────────────────────────
async function getOAuthClient() {
  if (!fs.existsSync(OAUTH_CREDENTIALS_PATH)) {
    throw new Error("Missing oauth_credentials.json.");
  }
  
  const creds = JSON.parse(fs.readFileSync(OAUTH_CREDENTIALS_PATH, "utf8"));
  const { client_secret, client_id } = creds.installed || creds.web;
  const redirectUri = "http://localhost:3000";
  
  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirectUri);

  if (fs.existsSync(TOKEN_PATH)) {
    const token = JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8"));
    oAuth2Client.setCredentials(token);
    return oAuth2Client;
  }
  
  throw new Error("❌ Not authenticated! You must ask Claude to 'authenticate_google' first before running tests.");
}

// ── Tests ─────────────────────────────────────────────────────────────────────
async function run() {
  const isCustomSheet = !!process.argv[2];

  console.log("─".repeat(60));
  console.log(`🔌 Connecting to Google Sheets via OAuth 2.0...`);
  console.log(`📊 Sheet ID : ${TARGET_SHEET_ID}`);
  console.log(`👤 Mode     : ${isCustomSheet ? "Custom (friend's sheet)" : "Default (your sheet)"}`);
  console.log("─".repeat(60) + "\n");

  const auth = await getOAuthClient();
  const sheets = google.sheets({ version: "v4", auth });

  // ── Test 1: list_sheets ───────────────────────────────────────────────────
  console.log("📋 TEST 1 — list_sheets");
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: TARGET_SHEET_ID,
    fields: "sheets.properties",
  });
  const sheetNames = meta.data.sheets.map((s) => s.properties.title);
  console.log("   Sheet tabs found:", sheetNames);
  console.log("   ✅ PASS\n");

  const firstSheet = sheetNames[0];

  // ── Test 2: read_sheet ────────────────────────────────────────────────────
  console.log(`📖 TEST 2 — read_sheet ("${firstSheet}", first 5 rows)`);
  const readResp = await sheets.spreadsheets.values.get({
    spreadsheetId: TARGET_SHEET_ID,
    range: `${firstSheet}!A1:Z6`,
  });
  const rows = readResp.data.values || [];
  if (rows.length === 0) {
    console.log("   ⚠️  Sheet is empty — skipping write/search tests.");
    console.log("   Add a header row first, then re-run.");
    return;
  }
  console.log(`   Headers: ${rows[0].join(", ")}`);
  console.log(`   Data rows: ${rows.length - 1}`);
  console.log("   ✅ PASS\n");

  // ── Test 3: write_sheet ───────────────────────────────────────────────────
  console.log(`✍️  TEST 3 — write_sheet (append test row to "${firstSheet}")`);
  const appendResp = await sheets.spreadsheets.values.append({
    spreadsheetId: TARGET_SHEET_ID,
    range: `${firstSheet}!A:A`,
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: {
      values: [["MCP_TEST", new Date().toISOString(), "Multi-user test row"]],
    },
  });
  console.log("   Appended to:", appendResp.data.updates?.updatedRange);
  console.log("   ✅ PASS\n");

  // ── Test 4: search_sheet ──────────────────────────────────────────────────
  console.log(`🔍 TEST 4 — search_sheet (search "MCP_TEST" in "${firstSheet}")`);
  const allRows = await sheets.spreadsheets.values.get({
    spreadsheetId: TARGET_SHEET_ID,
    range: firstSheet,
  });
  const allData = allRows.data.values || [];
  const matches = allData.filter((row) =>
    row.some((cell) => String(cell).includes("MCP_TEST"))
  );
  console.log(`   Found ${matches.length} match(es)`);
  console.log("   ✅ PASS\n");

  console.log("─".repeat(60));
  console.log("🎉 All tests passed!");
  console.log(`   Sheet ID: ${TARGET_SHEET_ID}`);
  if (!isCustomSheet) {
    console.log("\n💡 Tip: Test a friend's sheet by running:");
    console.log("   node test-tools.js THEIR_SHEET_ID");
  }
  console.log("─".repeat(60) + "\n");
}

run().catch((err) => {
  console.error("\n❌ Test failed:", err.message);
  console.error("\nTroubleshooting:");
  console.error("  • 403 error → Share the sheet with your service account email");
  console.error("  • 404 error → Check that the Sheet ID is correct");
  console.error("  • Credentials error → credentials.json missing or invalid");
  process.exit(1);
});
