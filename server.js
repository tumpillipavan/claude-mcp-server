/**
 * Claude ⇄ MCP Server ⇄ Google Sheets  (Multi-User Edition v3.0)
 *
 * Every tool accepts an optional `sheetId` parameter.
 * If omitted, falls back to GOOGLE_SHEET_ID environment variable.
 *
 * Tools:
 *   read_sheet          – Read rows from a sheet tab
 *   write_sheet         – Append new rows
 *   update_sheet        – Update specific cells
 *   search_sheet        – Search rows by keyword
 *   list_sheets         – List all tabs in a spreadsheet
 *   clear_range         – Clear a cell range
 *   format_cells        – Apply bold/colors/alignment/borders to a range
 *   format_header_row   – One-click style the header row
 *   auto_resize_columns – Auto-fit column widths to content
 *   logout_google       – Log out of the current Google Account
 */

import "dotenv/config";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { google } from "googleapis";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";

// ─── Resolve __dirname in ESM ────────────────────────────────────────────────
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ─── Default (fallback) sheet ID ─────────────────────────────────────────────
const DEFAULT_SHEET_ID = process.env.GOOGLE_SHEET_ID || null;
const CREDENTIALS_PATH =
  process.env.GOOGLE_CREDENTIALS_PATH ||
  path.join(__dirname, "credentials.json");

const OAUTH_CREDENTIALS_PATH = path.join(__dirname, "oauth_credentials.json");
const TOKEN_PATH = path.join(__dirname, "token.json");

/* ─── OLD SERVICE ACCOUNT AUTH (Commented out per request) ─────────────
function getAuthClient() {
  if (fs.existsSync(CREDENTIALS_PATH)) {
    const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_PATH, "utf8"));
    return new google.auth.GoogleAuth({
      credentials,
      scopes: [
        "https://www.googleapis.com/auth/spreadsheets",
        "https://www.googleapis.com/auth/drive.readonly",
      ],
    });
  }

  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return new google.auth.GoogleAuth({
      credentials,
      scopes: [
        "https://www.googleapis.com/auth/spreadsheets",
        "https://www.googleapis.com/auth/drive.readonly",
      ],
    });
  }

  throw new Error(
    "No Google credentials found. Provide credentials.json or GOOGLE_SERVICE_ACCOUNT_JSON env var."
  );
}

let sheetsClient;
async function getSheets() {
  if (!sheetsClient) {
    const auth = getAuthClient();
    sheetsClient = google.sheets({ version: "v4", auth });
  }
  return sheetsClient;
}
───────────────────────────────────────────────────────────────────────── */

// ─── NEW OAUTH 2.0 AUTH ENGINE (IN-MEMORY ONLY) ───────────────────────────────
let IN_MEMORY_TOKEN = null;

// Cleanup old token file if it exists so we truly start fresh
if (fs.existsSync(TOKEN_PATH)) {
  try { fs.unlinkSync(TOKEN_PATH); } catch(e) {}
}

async function getOAuthClient() {
  if (!fs.existsSync(OAUTH_CREDENTIALS_PATH)) {
    throw new Error("Missing oauth_credentials.json. Please ensure the file is present.");
  }
  
  const creds = JSON.parse(fs.readFileSync(OAUTH_CREDENTIALS_PATH, "utf8"));
  const { client_secret, client_id } = creds.installed || creds.web;
  const redirectUri = "http://localhost:3000"; // Desktop app flows support any localhost port
  
  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirectUri);

  if (IN_MEMORY_TOKEN) {
    oAuth2Client.setCredentials(IN_MEMORY_TOKEN);
    return oAuth2Client;
  }
  
  // If no token exists, tell Claude to instruct the user
  throw new Error(
    "Not logged in to Google. Please run the `authenticate_google` tool to log in, then retry your command!"
  );
}

let sheetsClient;
async function getSheets() {
  if (!sheetsClient) {
    const auth = await getOAuthClient();
    sheetsClient = google.sheets({ version: "v4", auth });
  }
  return sheetsClient;
}

// ─── LOGIN SERVER TOOL ───────────────────────────────────────────────────────
let authServer = null;

async function authenticateGoogle() {
  if (IN_MEMORY_TOKEN) {
    return { message: "✅ You are already authenticated! You don't need to log in again." };
  }

  const creds = JSON.parse(fs.readFileSync(OAUTH_CREDENTIALS_PATH, "utf8"));
  const { client_secret, client_id } = creds.installed || creds.web;
  const redirectUri = "http://localhost:3000";
  
  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirectUri);
  
  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/spreadsheets",
      "https://www.googleapis.com/auth/drive.readonly"
    ],
  });

  // Start temporary Express server to catch the login callback
  if (!authServer) {
    const app = express();
    app.get("/", async (req, res) => {
      const code = req.query.code;
      if (code) {
        try {
          const { tokens } = await oAuth2Client.getToken(code);
          oAuth2Client.setCredentials(tokens);
          IN_MEMORY_TOKEN = tokens; // Save to memory only
          res.send(
            "<h1 style='font-family:sans-serif; text-align:center; margin-top:100px; color:#2E7D32;'>" +
            "Successfully Authenticated! ✅</h1>" +
            "<p style='font-family:sans-serif; text-align:center;'>You can safely close this tab and return to Claude.</p>"
          );
          sheetsClient = null; // Clear cached client so it picks up the new token
          
          // Shut down server after successful login
          authServer.close();
          authServer = null;
        } catch (e) {
          res.send("<h1 style='color:red;'>Authentication Failed</h1><p>" + e.message + "</p>");
        }
      } else {
        res.send("<h1>Waiting for login...</h1>");
      }
    });
    authServer = app.listen(3000);
  }

  return {
    message: "🚨 ACTION REQUIRED: Please log in to Google to continue.",
    loginUrl: authUrl,
    instructions: "Click the loginUrl above to securely sign in with your Google account. Once you see the 'Successfully Authenticated' page, return here and ask me to retry your request!"
  };
}

// ─── LOGOUT SERVER TOOL ──────────────────────────────────────────────────────
async function logoutGoogle() {
  if (IN_MEMORY_TOKEN) {
    IN_MEMORY_TOKEN = null;
    sheetsClient = null; // Clear cached client
    return {
      message: "✅ Successfully logged out. The session memory has been wiped. You can now use the `authenticate_google` tool to log in with a different account."
    };
  }
  return {
    message: "⚠️ You are already logged out (no active session found)."
  };
}

// ─── Resolve Sheet ID (per-request or fallback) ───────────────────────────────
/**
 * Resolves which spreadsheet to use.
 * Priority: explicit sheetId argument → GOOGLE_SHEET_ID env var
 */
function resolveSheetId(sheetId) {
  const id = sheetId || DEFAULT_SHEET_ID;
  if (!id) {
    throw new Error(
      "No spreadsheet ID provided. Either pass `sheetId` in your request, " +
        "or set GOOGLE_SHEET_ID in the server .env file."
    );
  }
  return id;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function rowsToObjects(rows) {
  if (!rows || rows.length === 0) return [];
  const [headers, ...dataRows] = rows;
  return dataRows.map((row) => {
    const obj = {};
    headers.forEach((header, i) => {
      obj[header] = row[i] ?? "";
    });
    return obj;
  });
}

function toText(data) {
  return JSON.stringify(data, null, 2);
}

// ─── Formatting Helpers ───────────────────────────────────────────────────────

/** Convert hex color string (#RRGGBB) to Google API { red, green, blue } object */
function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.substring(0, 2), 16) / 255;
  const g = parseInt(clean.substring(2, 4), 16) / 255;
  const b = parseInt(clean.substring(4, 6), 16) / 255;
  if (isNaN(r) || isNaN(g) || isNaN(b)) throw new Error(`Invalid hex color: ${hex}`);
  return { red: r, green: g, blue: b };
}

/** Convert column letters (A, B, Z, AA…) to 0-based index */
function letterToColIndex(letters) {
  let col = 0;
  for (const ch of letters.toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return col - 1;
}

/**
 * Parse an A1 range string into a Google API GridRange object.
 * Requires the numeric sheetId (tab ID), NOT the spreadsheet ID.
 * Examples: "A1:C5", "B2", "A1:Z"
 */
function parseA1ToGridRange(a1, numericSheetId) {
  const match = a1.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/i);
  if (!match) throw new Error(`Invalid A1 range: "${a1}". Use formats like A1, A1:C5.`);
  const [, sc, sr, ec, er] = match;
  return {
    sheetId: numericSheetId,
    startRowIndex: parseInt(sr) - 1,
    endRowIndex: er ? parseInt(er) : parseInt(sr),
    startColumnIndex: letterToColIndex(sc),
    endColumnIndex: ec ? letterToColIndex(ec) + 1 : letterToColIndex(sc) + 1,
  };
}

/** Look up the numeric tab ID for a sheet name */
async function getNumericSheetId(sheets, spreadsheetId, sheetName) {
  const resp = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: "sheets.properties",
  });
  const tab = resp.data.sheets.find(
    (s) => s.properties.title.toLowerCase() === sheetName.toLowerCase()
  );
  if (!tab) throw new Error(`Sheet tab "${sheetName}" not found in spreadsheet.`);
  return tab.properties.sheetId;
}

// ─── Tool Handlers ────────────────────────────────────────────────────────────

async function readSheet({ sheetId, sheetName = "Sheet1", range, maxRows = 100 }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const fullRange = range
    ? `${sheetName}!${range}`
    : `${sheetName}!A1:ZZ${maxRows + 1}`;

  const response = await sheets.spreadsheets.values.get({
    spreadsheetId: id,
    range: fullRange,
  });

  const rows = response.data.values || [];
  if (rows.length === 0) {
    return { message: "Sheet is empty or range has no data.", rows: [] };
  }

  return {
    spreadsheetId: id,
    sheetName,
    range: fullRange,
    totalRows: rows.length - 1,
    headers: rows[0],
    rows: rowsToObjects(rows),
  };
}

async function writeSheet({ sheetId, sheetName = "Sheet1", rows }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();

  // Fetch headers to correctly order object-style rows
  const headerResp = await sheets.spreadsheets.values.get({
    spreadsheetId: id,
    range: `${sheetName}!1:1`,
  });
  const headers = headerResp.data.values?.[0] || [];

  let values;
  if (
    headers.length > 0 &&
    typeof rows[0] === "object" &&
    !Array.isArray(rows[0])
  ) {
    values = rows.map((row) => headers.map((h) => row[h] ?? ""));
  } else {
    values = rows;
  }

  const response = await sheets.spreadsheets.values.append({
    spreadsheetId: id,
    range: `${sheetName}!A:A`,
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values },
  });

  return {
    spreadsheetId: id,
    message: `✅ Appended ${values.length} row(s) to "${sheetName}".`,
    updatedRange: response.data.updates?.updatedRange,
    updatedRows: response.data.updates?.updatedRows,
  };
}

async function updateSheet({ sheetId, sheetName = "Sheet1", range, values }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const fullRange = `${sheetName}!${range}`;

  const response = await sheets.spreadsheets.values.update({
    spreadsheetId: id,
    range: fullRange,
    valueInputOption: "USER_ENTERED",
    requestBody: { values },
  });

  return {
    spreadsheetId: id,
    message: `✅ Updated "${fullRange}" successfully.`,
    updatedCells: response.data.updatedCells,
    updatedRange: response.data.updatedRange,
  };
}

async function searchSheet({
  sheetId,
  sheetName = "Sheet1",
  keyword,
  column,
  caseSensitive = false,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();

  const response = await sheets.spreadsheets.values.get({
    spreadsheetId: id,
    range: sheetName,
  });

  const rows = response.data.values || [];
  if (rows.length === 0) return { matches: [], totalMatches: 0 };

  const [headers, ...dataRows] = rows;
  const searchTerm = caseSensitive ? keyword : keyword.toLowerCase();

  let matchedRows;

  if (column) {
    const colIndex = headers.findIndex((h) =>
      caseSensitive ? h === column : h.toLowerCase() === column.toLowerCase()
    );
    if (colIndex === -1) {
      return {
        error: `Column "${column}" not found. Available: ${headers.join(", ")}`,
      };
    }
    matchedRows = dataRows.filter((row) => {
      const cell = caseSensitive
        ? String(row[colIndex] ?? "")
        : String(row[colIndex] ?? "").toLowerCase();
      return cell.includes(searchTerm);
    });
  } else {
    matchedRows = dataRows.filter((row) =>
      row.some((cell) => {
        const val = caseSensitive ? String(cell) : String(cell).toLowerCase();
        return val.includes(searchTerm);
      })
    );
  }

  const results = matchedRows.map((row) => {
    const obj = {};
    headers.forEach((h, i) => (obj[h] = row[i] ?? ""));
    return obj;
  });

  return {
    spreadsheetId: id,
    keyword,
    column: column || "all columns",
    sheetName,
    totalMatches: results.length,
    matches: results,
  };
}

async function listSheets({ sheetId }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();

  const response = await sheets.spreadsheets.get({
    spreadsheetId: id,
    fields: "sheets.properties",
  });

  const sheetList = response.data.sheets.map((s) => ({
    title: s.properties.title,
    sheetId: s.properties.sheetId,
    rowCount: s.properties.gridProperties?.rowCount,
    columnCount: s.properties.gridProperties?.columnCount,
  }));

  return {
    spreadsheetId: id,
    totalSheets: sheetList.length,
    sheets: sheetList,
  };
}

async function listAllSpreadsheets() {
  const auth = await getOAuthClient();
  const drive = google.drive({ version: "v3", auth });
  
  const response = await drive.files.list({
    q: "mimeType='application/vnd.google-apps.spreadsheet'",
    fields: "files(id, name)",
    pageSize: 1000
  });

  const files = response.data.files || [];
  
  return {
    totalSpreadsheets: files.length,
    spreadsheets: files.map(f => ({ name: f.name, id: f.id }))
  };
}

async function clearRange({ sheetId, sheetName = "Sheet1", range }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const fullRange = `${sheetName}!${range}`;

  await sheets.spreadsheets.values.clear({
    spreadsheetId: id,
    range: fullRange,
  });

  return {
    spreadsheetId: id,
    message: `✅ Cleared "${fullRange}" successfully.`,
    clearedRange: fullRange,
  };
}

// ─── Formatting Tool Handlers ─────────────────────────────────────────────────

/**
 * format_cells – Apply rich formatting to any cell range.
 * Supports: bold, italic, font size, text color, background color,
 *           horizontal alignment, text wrapping, borders.
 */
async function formatCells({
  sheetId,
  sheetName = "Sheet1",
  range,
  bold,
  italic,
  fontSize,
  textColor,
  backgroundColor,
  horizontalAlignment,
  wrapText,
  borders,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  const userEnteredFormat = {};
  const fields = [];

  if (bold !== undefined || italic !== undefined || fontSize !== undefined || textColor !== undefined) {
    userEnteredFormat.textFormat = {};
    if (bold !== undefined) { userEnteredFormat.textFormat.bold = bold; fields.push("userEnteredFormat.textFormat.bold"); }
    if (italic !== undefined) { userEnteredFormat.textFormat.italic = italic; fields.push("userEnteredFormat.textFormat.italic"); }
    if (fontSize !== undefined) { userEnteredFormat.textFormat.fontSize = fontSize; fields.push("userEnteredFormat.textFormat.fontSize"); }
    if (textColor) { userEnteredFormat.textFormat.foregroundColor = hexToRgb(textColor); fields.push("userEnteredFormat.textFormat.foregroundColor"); }
  }
  if (backgroundColor) { userEnteredFormat.backgroundColor = hexToRgb(backgroundColor); fields.push("userEnteredFormat.backgroundColor"); }
  if (horizontalAlignment) { userEnteredFormat.horizontalAlignment = horizontalAlignment.toUpperCase(); fields.push("userEnteredFormat.horizontalAlignment"); }
  if (wrapText !== undefined) { userEnteredFormat.wrapStrategy = wrapText ? "WRAP" : "OVERFLOW_CELL"; fields.push("userEnteredFormat.wrapStrategy"); }
  if (borders) {
    const makeBorder = (style = "SOLID", color = "#000000") => ({
      style,
      color: hexToRgb(color),
    });
    userEnteredFormat.borders = {
      top: makeBorder(borders.style, borders.color),
      bottom: makeBorder(borders.style, borders.color),
      left: makeBorder(borders.style, borders.color),
      right: makeBorder(borders.style, borders.color),
    };
    fields.push("userEnteredFormat.borders");
  }

  if (fields.length === 0) throw new Error("No formatting options provided.");

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{ repeatCell: { range: gridRange, cell: { userEnteredFormat }, fields: fields.join(",") } }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Formatted "${sheetName}!${range}" successfully.`,
    appliedOptions: { bold, italic, fontSize, textColor, backgroundColor, horizontalAlignment, wrapText, borders },
  };
}

/**
 * format_header_row – Quickly style the first row of a sheet.
 * Makes it bold, applies a background color, and optionally sets text color.
 */
async function formatHeaderRow({
  sheetId,
  sheetName = "Sheet1",
  backgroundColor = "#4A90D9",
  textColor = "#FFFFFF",
  fontSize = 11,
  freeze = true,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);

  const requests = [
    {
      repeatCell: {
        range: { sheetId: numericId, startRowIndex: 0, endRowIndex: 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: hexToRgb(backgroundColor),
            textFormat: { bold: true, fontSize, foregroundColor: hexToRgb(textColor) },
            horizontalAlignment: "CENTER",
            verticalAlignment: "MIDDLE",
          },
        },
        fields: "userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)",
      },
    },
  ];

  if (freeze) {
    requests.push({
      updateSheetProperties: {
        properties: { sheetId: numericId, gridProperties: { frozenRowCount: 1 } },
        fields: "gridProperties.frozenRowCount",
      },
    });
  }

  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests } });

  return {
    spreadsheetId: id,
    message: `✅ Header row styled in "${sheetName}".`,
    backgroundColor,
    textColor,
    fontSize,
    frozen: freeze,
  };
}

/**
 * auto_resize_columns – Auto-fit column widths to their content.
 */
async function autoResizeColumns({
  sheetId,
  sheetName = "Sheet1",
  startColumn = "A",
  endColumn,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);

  const startIndex = letterToColIndex(startColumn);
  // If no endColumn given, auto-resize from startColumn to column Z
  const endIndex = endColumn ? letterToColIndex(endColumn) + 1 : letterToColIndex("Z") + 1;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        autoResizeDimensions: {
          dimensions: {
            sheetId: numericId,
            dimension: "COLUMNS",
            startIndex,
            endIndex,
          },
        },
      }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Auto-resized columns ${startColumn}–${endColumn || "Z"} in "${sheetName}".`,
  };
}

/**
 * set_number_format – Format cells as currency, percentage, date, etc.
 */
async function setNumberFormat({
  sheetId,
  sheetName = "Sheet1",
  range,
  formatType,
  customPattern,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  // Built-in patterns for common types
  const PATTERNS = {
    NUMBER:     "#,##0.00",
    INTEGER:    "#,##0",
    CURRENCY:   "\"$\"#,##0.00",
    CURRENCY_INR: "\"₹\"#,##0.00",
    PERCENT:    "0.00%",
    DATE:       "DD/MM/YYYY",
    DATE_US:    "MM/DD/YYYY",
    DATETIME:   "DD/MM/YYYY HH:mm:ss",
    TIME:       "HH:mm:ss",
    TEXT:       "@",
    SCIENTIFIC: "0.00E+00",
  };

  const pattern = customPattern || PATTERNS[formatType?.toUpperCase()];
  if (!pattern) {
    throw new Error(
      `Unknown formatType "${formatType}". Choose from: ${Object.keys(PATTERNS).join(", ")}. Or use customPattern.`
    );
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        repeatCell: {
          range: gridRange,
          cell: { userEnteredFormat: { numberFormat: { type: "NUMBER", pattern } } },
          fields: "userEnteredFormat.numberFormat",
        },
      }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Applied "${formatType || "CUSTOM"}" format to "${sheetName}!${range}".`,
    pattern,
  };
}

/**
 * merge_cells – Merge or unmerge a cell range.
 */
async function mergeCells({
  sheetId,
  sheetName = "Sheet1",
  range,
  mergeType = "MERGE_ALL",
  unmerge = false,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  const requestType = unmerge ? "unmergeCells" : "mergeCells";
  const requestBody = unmerge
    ? { unmergeCells: { range: gridRange } }
    : { mergeCells: { range: gridRange, mergeType } };

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: { requests: [requestBody] },
  });

  return {
    spreadsheetId: id,
    message: `✅ ${unmerge ? "Unmerged" : "Merged"} "${sheetName}!${range}" (${mergeType}).`,
  };
}

/**
 * sort_range – Sort rows in a sheet by one or more columns.
 */
async function sortRange({
  sheetId,
  sheetName = "Sheet1",
  range,
  sortColumn,
  order = "ASCENDING",
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  // sortColumn can be a letter ("B") or 1-based number (2)
  let colIndex;
  if (typeof sortColumn === "string" && isNaN(sortColumn)) {
    colIndex = letterToColIndex(sortColumn);
  } else {
    colIndex = parseInt(sortColumn) - 1;
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        sortRange: {
          range: gridRange,
          sortSpecs: [{ dimensionIndex: colIndex, sortOrder: order.toUpperCase() }],
        },
      }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Sorted "${sheetName}!${range}" by column ${sortColumn} ${order}.`,
  };
}

/**
 * conditional_format – Highlight cells based on value rules.
 * E.g. color cells red if value < 0, green if > 100, etc.
 */
async function conditionalFormat({
  sheetId,
  sheetName = "Sheet1",
  range,
  rule,
  value,
  backgroundColor,
  textColor,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  // Map friendly rule names to Google Sheets condition types
  const RULE_MAP = {
    GREATER_THAN:          "NUMBER_GREATER",
    LESS_THAN:             "NUMBER_LESS",
    EQUAL_TO:              "NUMBER_EQ",
    NOT_EQUAL_TO:          "NUMBER_NOT_EQ",
    GREATER_THAN_OR_EQUAL: "NUMBER_GREATER_THAN_EQ",
    LESS_THAN_OR_EQUAL:    "NUMBER_LESS_THAN_EQ",
    TEXT_CONTAINS:         "TEXT_CONTAINS",
    TEXT_NOT_CONTAINS:     "TEXT_NOT_CONTAINS",
    TEXT_STARTS_WITH:      "TEXT_STARTS_WITH",
    TEXT_ENDS_WITH:        "TEXT_ENDS_WITH",
    IS_EMPTY:              "BLANK",
    IS_NOT_EMPTY:          "NOT_BLANK",
  };

  const conditionType = RULE_MAP[rule?.toUpperCase()];
  if (!conditionType) {
    throw new Error(
      `Unknown rule "${rule}". Choose from: ${Object.keys(RULE_MAP).join(", ")}`
    );
  }

  const condition = { type: conditionType };
  if (value !== undefined && value !== null) {
    condition.values = [{ userEnteredValue: String(value) }];
  }

  const format = {};
  if (backgroundColor) format.backgroundColor = hexToRgb(backgroundColor);
  if (textColor) format.textFormat = { foregroundColor: hexToRgb(textColor) };
  if (Object.keys(format).length === 0) {
    throw new Error("Provide at least one of: backgroundColor or textColor.");
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        addConditionalFormatRule: {
          rule: {
            ranges: [gridRange],
            booleanRule: { condition, format },
          },
          index: 0,
        },
      }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Conditional format added to "${sheetName}!${range}".`,
    rule,
    value,
    backgroundColor,
    textColor,
  };
}

// ─── Sheet Management + Extra Formatting Handlers ───────────────────────────

/** freeze_panes */
async function freezePanes({ sheetId, sheetName = "Sheet1", frozenRows = 1, frozenColumns = 0 }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        updateSheetProperties: {
          properties: { sheetId: numericId, gridProperties: { frozenRowCount: frozenRows, frozenColumnCount: frozenColumns } },
          fields: "gridProperties.frozenRowCount,gridProperties.frozenColumnCount",
        },
      }],
    },
  });
  return { spreadsheetId: id, message: `✅ Froze ${frozenRows} row(s) and ${frozenColumns} column(s) in "${sheetName}".` };
}

/** set_column_width */
async function setColumnWidth({ sheetId, sheetName = "Sheet1", startColumn, endColumn, widthPixels }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const startIndex = letterToColIndex(startColumn);
  const endIndex = endColumn ? letterToColIndex(endColumn) + 1 : startIndex + 1;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        updateDimensionProperties: {
          range: { sheetId: numericId, dimension: "COLUMNS", startIndex, endIndex },
          properties: { pixelSize: widthPixels },
          fields: "pixelSize",
        },
      }],
    },
  });
  return { spreadsheetId: id, message: `✅ Set columns ${startColumn}${endColumn ? "–" + endColumn : ""} width to ${widthPixels}px in "${sheetName}".` };
}

/** set_row_height */
async function setRowHeight({ sheetId, sheetName = "Sheet1", startRow, endRow, heightPixels }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const startIndex = startRow - 1;
  const endIndex = endRow ? endRow : startRow;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        updateDimensionProperties: {
          range: { sheetId: numericId, dimension: "ROWS", startIndex, endIndex },
          properties: { pixelSize: heightPixels },
          fields: "pixelSize",
        },
      }],
    },
  });
  return { spreadsheetId: id, message: `✅ Set row(s) ${startRow}${endRow ? "–" + endRow : ""} height to ${heightPixels}px in "${sheetName}".` };
}

/** add_filter */
async function addFilter({ sheetId, sheetName = "Sheet1", range, remove = false }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  let requestBody;
  if (remove) {
    requestBody = { requests: [{ clearBasicFilter: { sheetId: numericId } }] };
  } else {
    const gridRange = range
      ? parseA1ToGridRange(range, numericId)
      : { sheetId: numericId };
    requestBody = { requests: [{ setBasicFilter: { filter: { range: gridRange } } }] };
  }
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody });
  return { spreadsheetId: id, message: `✅ Filter ${remove ? "removed from" : "added to"} "${sheetName}".` };
}

/** protect_range */
async function protectRange({ sheetId, sheetName = "Sheet1", range, description = "Protected", warningOnly = false }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const protectedRange = {
    description,
    warningOnly,
    editors: { users: [], groups: [], domainUsersCanEdit: false },
  };
  if (range) {
    protectedRange.range = parseA1ToGridRange(range, numericId);
  } else {
    protectedRange.namedRangeId = undefined;
    protectedRange.sheetId = numericId;
  }
  const resp = await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: { requests: [{ addProtectedRange: { protectedRange } }] },
  });
  const pid = resp.data.replies?.[0]?.addProtectedRange?.protectedRange?.protectedRangeId;
  return {
    spreadsheetId: id,
    message: `✅ Protected "${sheetName}${range ? "!" + range : ""}".`,
    protectedRangeId: pid,
    warningOnly,
  };
}

/** set_tab_color */
async function setTabColor({ sheetId, sheetName = "Sheet1", color }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        updateSheetProperties: {
          properties: { sheetId: numericId, tabColorStyle: { rgbColor: hexToRgb(color) } },
          fields: "tabColorStyle",
        },
      }],
    },
  });
  return { spreadsheetId: id, message: `✅ Set tab color of "${sheetName}" to ${color}.` };
}

/** manage_sheet — add / rename / delete a sheet tab */
async function manageSheet({ sheetId, action, sheetName, newName, copyFrom }) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  let requests = [];

  if (action.toUpperCase() === "ADD") {
    if (!newName) throw new Error("newName is required for ADD action.");
    if (copyFrom) {
      const srcId = await getNumericSheetId(sheets, id, copyFrom);
      requests.push({ duplicateSheet: { sourceSheetId: srcId, newSheetName: newName } });
    } else {
      requests.push({ addSheet: { properties: { title: newName } } });
    }
  } else if (action.toUpperCase() === "RENAME") {
    if (!sheetName) throw new Error("sheetName is required for RENAME action.");
    if (!newName)   throw new Error("newName is required for RENAME action.");
    const numericId = await getNumericSheetId(sheets, id, sheetName);
    requests.push({ updateSheetProperties: { properties: { sheetId: numericId, title: newName }, fields: "title" } });
  } else if (action.toUpperCase() === "DELETE") {
    if (!sheetName) throw new Error("sheetName is required for DELETE action.");
    const numericId = await getNumericSheetId(sheets, id, sheetName);
    requests.push({ deleteSheet: { sheetId: numericId } });
  } else {
    throw new Error(`Unknown action "${action}". Use ADD, RENAME, or DELETE.`);
  }

  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests } });
  return {
    spreadsheetId: id,
    message: `✅ Sheet action "${action}" completed. ${
      action === "ADD"    ? `Added "${newName}".`    :
      action === "RENAME" ? `Renamed "${sheetName}" → "${newName}".` :
                            `Deleted "${sheetName}".`
    }`,
  };
}

// ─── Text Formatting + Theme Handlers ────────────────────────────────────────────

/**
 * set_text_format – Advanced text styling.
 * Underline, strikethrough, font family, vertical alignment, text rotation.
 * These are distinct from format_cells which covers visual cell styling.
 */
async function setTextFormat({
  sheetId,
  sheetName = "Sheet1",
  range,
  underline,
  strikethrough,
  fontFamily,
  verticalAlignment,
  textRotation,
  bold,
  italic,
  fontSize,
  textColor,
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  const userEnteredFormat = {};
  const fields = [];

  // ─ Text format properties ─────────────────────────────────────────
  const tf = {};
  let hasTf = false;
  if (underline !== undefined)    { tf.underline = underline;       hasTf = true; }
  if (strikethrough !== undefined){ tf.strikethrough = strikethrough; hasTf = true; }
  if (fontFamily)                 { tf.fontFamily = fontFamily;       hasTf = true; }
  if (bold !== undefined)         { tf.bold = bold;                   hasTf = true; }
  if (italic !== undefined)       { tf.italic = italic;               hasTf = true; }
  if (fontSize !== undefined)     { tf.fontSize = fontSize;           hasTf = true; }
  if (textColor)                  { tf.foregroundColor = hexToRgb(textColor); hasTf = true; }

  if (hasTf) {
    userEnteredFormat.textFormat = tf;
    // Build granular field paths so we don't wipe existing formatting
    const tfFields = [];
    if (underline !== undefined)    tfFields.push("underline");
    if (strikethrough !== undefined)tfFields.push("strikethrough");
    if (fontFamily)                 tfFields.push("fontFamily");
    if (bold !== undefined)         tfFields.push("bold");
    if (italic !== undefined)       tfFields.push("italic");
    if (fontSize !== undefined)     tfFields.push("fontSize");
    if (textColor)                  tfFields.push("foregroundColor");
    fields.push(...tfFields.map((f) => `userEnteredFormat.textFormat.${f}`));
  }

  // ─ Vertical alignment ───────────────────────────────────────────
  if (verticalAlignment) {
    userEnteredFormat.verticalAlignment = verticalAlignment.toUpperCase();
    fields.push("userEnteredFormat.verticalAlignment");
  }

  // ─ Text rotation ──────────────────────────────────────────────
  if (textRotation !== undefined) {
    // textRotation can be a number (degrees) or 'VERTICAL' for stacked text
    if (textRotation === "VERTICAL" || textRotation === "vertical") {
      userEnteredFormat.textRotation = { vertical: true };
    } else {
      const angle = parseInt(textRotation);
      if (isNaN(angle) || angle < -90 || angle > 90) {
        throw new Error("textRotation must be a number between -90 and 90, or 'VERTICAL'.");
      }
      userEnteredFormat.textRotation = { angle };
    }
    fields.push("userEnteredFormat.textRotation");
  }

  if (fields.length === 0) throw new Error("No text formatting options provided.");

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{ repeatCell: { range: gridRange, cell: { userEnteredFormat }, fields: fields.join(",") } }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Text format applied to "${sheetName}!${range}".`,
    applied: { underline, strikethrough, fontFamily, verticalAlignment, textRotation, bold, italic, fontSize, textColor },
  };
}

/**
 * apply_theme – Apply a preset professional color theme to a table range.
 * Styles header row + data rows in one shot.
 */
async function applyTheme({ sheetId, sheetName = "Sheet1", range, theme = "PROFESSIONAL_BLUE", headerRow = true }) {
  const THEMES = {
    PROFESSIONAL_BLUE:  { header: { bg: "#1565C0", text: "#FFFFFF" }, even: "#E3F2FD", odd: "#FFFFFF", accent: "#1565C0" },
    DARK_OCEAN:         { header: { bg: "#0D1B2A", text: "#E0FBFC" }, even: "#1B2838", odd: "#243447", accent: "#00B4D8" },
    EMERALD_GREEN:      { header: { bg: "#1B5E20", text: "#FFFFFF" }, even: "#E8F5E9", odd: "#FFFFFF", accent: "#2E7D32" },
    SUNSET_ORANGE:      { header: { bg: "#E65100", text: "#FFFFFF" }, even: "#FFF3E0", odd: "#FFFFFF", accent: "#F57C00" },
    PURPLE_GRAPE:       { header: { bg: "#4A148C", text: "#FFFFFF" }, even: "#F3E5F5", odd: "#FFFFFF", accent: "#7B1FA2" },
    ROSE_GOLD:          { header: { bg: "#880E4F", text: "#FCE4EC" }, even: "#FCE4EC", odd: "#FFFFFF", accent: "#C2185B" },
    MINIMAL_GRAY:       { header: { bg: "#37474F", text: "#FFFFFF" }, even: "#F5F5F5", odd: "#FFFFFF", accent: "#546E7A" },
    TEAL_MINT:          { header: { bg: "#004D40", text: "#E0F2F1" }, even: "#E0F2F1", odd: "#FFFFFF", accent: "#00796B" },
  };

  const t = THEMES[theme?.toUpperCase()];
  if (!t) throw new Error(`Unknown theme "${theme}". Choose from: ${Object.keys(THEMES).join(", ")}`);

  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const fullRange = parseA1ToGridRange(range, numericId);
  const requests = [];

  // Style header row
  if (headerRow) {
    requests.push({
      repeatCell: {
        range: { ...fullRange, endRowIndex: fullRange.startRowIndex + 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: hexToRgb(t.header.bg),
            textFormat: { bold: true, foregroundColor: hexToRgb(t.header.text), fontSize: 11 },
            horizontalAlignment: "CENTER",
            verticalAlignment: "MIDDLE",
          },
        },
        fields: "userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)",
      },
    });
  }

  // Style data rows (alternating)
  const dataStart = fullRange.startRowIndex + (headerRow ? 1 : 0);
  const dataEnd   = fullRange.endRowIndex;
  for (let r = dataStart; r < dataEnd; r++) {
    const bg = (r - dataStart) % 2 === 0 ? t.even : t.odd;
    requests.push({
      repeatCell: {
        range: { ...fullRange, startRowIndex: r, endRowIndex: r + 1 },
        cell: { userEnteredFormat: { backgroundColor: hexToRgb(bg) } },
        fields: "userEnteredFormat.backgroundColor",
      },
    });
  }

  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests } });

  return {
    spreadsheetId: id,
    message: `✅ Applied "${theme}" theme to "${sheetName}!${range}".`,
    theme,
    colors: t,
  };
}

/**
 * alternate_row_colors – Zebra-stripe rows with two alternating colors.
 * Uses Google Sheets native banding for best performance.
 */
async function alternateRowColors({
  sheetId,
  sheetName = "Sheet1",
  range,
  firstColor  = "#FFFFFF",
  secondColor = "#F3F3F3",
  headerColor = "#4A90D9",
  headerTextColor = "#FFFFFF",
}) {
  const id = resolveSheetId(sheetId);
  const sheets = await getSheets();
  const numericId = await getNumericSheetId(sheets, id, sheetName);
  const gridRange = parseA1ToGridRange(range, numericId);

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        addBanding: {
          bandedRange: {
            range: gridRange,
            rowProperties: {
              headerColor:       hexToRgb(headerColor),
              firstBandColor:    hexToRgb(firstColor),
              secondBandColor:   hexToRgb(secondColor),
            },
          },
        },
      }],
    },
  });

  return {
    spreadsheetId: id,
    message: `✅ Alternate row colors applied to "${sheetName}!${range}".`,
    firstColor,
    secondColor,
    headerColor,
  };
}

// ─── Shared sheetId schema fragment (injected into every tool) ────────────────
const SHEET_ID_PARAM = {
  sheetId: {
    type: "string",
    description:
      "The Google Spreadsheet ID to use. Found in the sheet URL: " +
      "https://docs.google.com/spreadsheets/d/THIS_IS_THE_ID/edit. " +
      "If omitted, uses the server default (GOOGLE_SHEET_ID env var).",
  },
};

// ─── Tool Definitions ─────────────────────────────────────────────────────────
const TOOLS = [
  {
    name: "authenticate_google",
    description: "Generates a login link for the user to securely authenticate via OAuth 2.0. Call this tool ONLY if another tool returns an error saying 'Not logged in'. Do NOT call this if the user is already authenticated.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "logout_google",
    description: "Logs the user out of their Google Account by deleting the local auth token. Call this if the user wants to switch Google accounts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "read_sheet",
    description:
      "Read rows from a Google Sheet. Returns headers + rows as JSON objects. " +
      "Pass `sheetId` to read ANY spreadsheet — each user can supply their own.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: {
          type: "string",
          description: "Sheet tab name (default: 'Sheet1')",
          default: "Sheet1",
        },
        range: {
          type: "string",
          description: "Optional A1 range, e.g. 'A1:E50'. Reads all data if omitted.",
        },
        maxRows: {
          type: "number",
          description: "Max rows to return (default: 100)",
          default: 100,
        },
      },
    },
  },
  {
    name: "write_sheet",
    description:
      "Append one or more rows to a Google Sheet. Rows can be objects " +
      "(matching column headers) or raw arrays. Pass `sheetId` for any spreadsheet.",
    inputSchema: {
      type: "object",
      required: ["rows"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: {
          type: "string",
          description: "Sheet tab name (default: 'Sheet1')",
          default: "Sheet1",
        },
        rows: {
          type: "array",
          description:
            "Array of row objects [{Name:'Alice', Age:30}] or arrays [['Alice', 30]].",
          items: {},
        },
      },
    },
  },
  {
    name: "update_sheet",
    description:
      "Update specific cells using A1 notation. Values must be a 2D array. " +
      "Pass `sheetId` to target any spreadsheet.",
    inputSchema: {
      type: "object",
      required: ["range", "values"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: {
          type: "string",
          description: "Sheet tab name (default: 'Sheet1')",
          default: "Sheet1",
        },
        range: {
          type: "string",
          description: "A1 range to update, e.g. 'B2:C4' or 'A5'",
        },
        values: {
          type: "array",
          description: "2D array: [['Alice','30'],['Bob','25']]",
          items: { type: "array" },
        },
      },
    },
  },
  {
    name: "search_sheet",
    description:
      "Search a Google Sheet for rows containing a keyword. " +
      "Searches all columns or a specific column. Pass `sheetId` for any spreadsheet.",
    inputSchema: {
      type: "object",
      required: ["keyword"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: {
          type: "string",
          description: "Sheet tab name (default: 'Sheet1')",
          default: "Sheet1",
        },
        keyword: {
          type: "string",
          description: "Keyword to search for.",
        },
        column: {
          type: "string",
          description:
            "Restrict search to this column name, e.g. 'Email'. Searches all columns if omitted.",
        },
        caseSensitive: {
          type: "boolean",
          description: "Case-sensitive search? (default: false)",
          default: false,
        },
      },
    },
  },
  {
    name: "list_sheets",
    description:
      "List all sheet tabs in a Google Spreadsheet. " +
      "Pass `sheetId` to inspect any spreadsheet.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
      },
    },
  },
  {
    name: "list_all_spreadsheets",
    description:
      "Search your entire Google Account and list all Google Spreadsheets. " +
      "Returns the name and ID of each spreadsheet. Use this to find the sheetId " +
      "for other tools when you only know the name of the spreadsheet.",
    inputSchema: {
      type: "object",
      properties: {}
    },
  },
  {
    name: "clear_range",
    description:
      "Clear all values from a cell range. CAUTION: permanently removes data. " +
      "Pass `sheetId` to target any spreadsheet.",
    inputSchema: {
      type: "object",
      required: ["range"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: {
          type: "string",
          description: "Sheet tab name (default: 'Sheet1')",
          default: "Sheet1",
        },
        range: {
          type: "string",
          description: "A1 range to clear, e.g. 'A2:Z100'",
        },
      },
    },
  },
  // ── Formatting Tools ───────────────────────────────────────────────────────
  {
    name: "format_cells",
    description:
      "Apply rich formatting to a cell range in Google Sheets: bold, italic, font size, " +
      "text color, background color, alignment, text wrap, and borders.",
    inputSchema: {
      type: "object",
      required: ["range"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range: { type: "string", description: "A1 range to format, e.g. 'A1:E1' or 'B2'" },
        bold: { type: "boolean", description: "Make text bold" },
        italic: { type: "boolean", description: "Make text italic" },
        fontSize: { type: "number", description: "Font size in points, e.g. 12" },
        textColor: { type: "string", description: "Text color as hex, e.g. '#FF0000'" },
        backgroundColor: { type: "string", description: "Cell background color as hex, e.g. '#FFFF00'" },
        horizontalAlignment: {
          type: "string",
          description: "Horizontal alignment: LEFT, CENTER, or RIGHT",
          enum: ["LEFT", "CENTER", "RIGHT"],
        },
        wrapText: { type: "boolean", description: "Wrap text in cell (true) or overflow (false)" },
        borders: {
          type: "object",
          description: "Add borders around cells",
          properties: {
            style: { type: "string", description: "Border style: SOLID, DOTTED, DASHED, DOUBLE, THICK", enum: ["SOLID", "DOTTED", "DASHED", "DOUBLE", "THICK"] },
            color: { type: "string", description: "Border color as hex, e.g. '#000000'" },
          },
        },
      },
    },
  },
  {
    name: "format_header_row",
    description:
      "One-click format the first (header) row of a sheet: bold text, background color, " +
      "centered alignment, and optionally freeze the row so it stays visible when scrolling.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        backgroundColor: { type: "string", description: "Header background color as hex (default: '#4A90D9')", default: "#4A90D9" },
        textColor: { type: "string", description: "Header text color as hex (default: '#FFFFFF')", default: "#FFFFFF" },
        fontSize: { type: "number", description: "Font size in points (default: 11)", default: 11 },
        freeze: { type: "boolean", description: "Freeze the header row (default: true)", default: true },
      },
    },
  },
  {
    name: "auto_resize_columns",
    description:
      "Auto-resize column widths to fit their content. Optionally specify a column range.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        startColumn: { type: "string", description: "Start column letter (default: 'A')", default: "A" },
        endColumn: { type: "string", description: "End column letter (e.g. 'F'). Defaults to column Z if omitted." },
      },
    },
  },
  // ── Advanced Formatting Tools ──────────────────────────────────────────────
  {
    name: "set_number_format",
    description:
      "Format cells as currency, percentage, date, number, etc. " +
      "Choose a built-in formatType or supply a custom Google Sheets number format pattern.",
    inputSchema: {
      type: "object",
      required: ["range", "formatType"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range: { type: "string", description: "A1 range, e.g. 'B2:B50' or 'C:C'" },
        formatType: {
          type: "string",
          description: "Built-in type: NUMBER, INTEGER, CURRENCY, CURRENCY_INR, PERCENT, DATE, DATE_US, DATETIME, TIME, TEXT, SCIENTIFIC",
          enum: ["NUMBER","INTEGER","CURRENCY","CURRENCY_INR","PERCENT","DATE","DATE_US","DATETIME","TIME","TEXT","SCIENTIFIC"],
        },
        customPattern: {
          type: "string",
          description: "Custom Google Sheets format pattern, e.g. '\"€\"#,##0.00'. Overrides formatType if provided.",
        },
      },
    },
  },
  {
    name: "merge_cells",
    description:
      "Merge a range of cells into one, or unmerge previously merged cells. " +
      "Useful for header labels that span multiple columns.",
    inputSchema: {
      type: "object",
      required: ["range"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range: { type: "string", description: "A1 range to merge, e.g. 'A1:D1'" },
        mergeType: {
          type: "string",
          description: "MERGE_ALL (default) merges all cells into one. MERGE_COLUMNS merges each column. MERGE_ROWS merges each row.",
          enum: ["MERGE_ALL", "MERGE_COLUMNS", "MERGE_ROWS"],
          default: "MERGE_ALL",
        },
        unmerge: {
          type: "boolean",
          description: "Set to true to UNMERGE cells instead of merging them.",
          default: false,
        },
      },
    },
  },
  {
    name: "sort_range",
    description:
      "Sort the rows in a sheet range by a specific column, ascending or descending.",
    inputSchema: {
      type: "object",
      required: ["range", "sortColumn"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range: { type: "string", description: "A1 range to sort, e.g. 'A2:F100' (exclude header row)" },
        sortColumn: {
          type: "string",
          description: "Column to sort by — use letter ('B') or 1-based number ('2')",
        },
        order: {
          type: "string",
          description: "Sort direction: ASCENDING (default) or DESCENDING",
          enum: ["ASCENDING", "DESCENDING"],
          default: "ASCENDING",
        },
      },
    },
  },
  {
    name: "conditional_format",
    description:
      "Highlight cells automatically based on their value. " +
      "E.g. color cells red if value < 0, green if > 100, yellow if text contains 'PENDING'.",
    inputSchema: {
      type: "object",
      required: ["range", "rule"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range: { type: "string", description: "A1 range to apply the rule to, e.g. 'B2:B100'" },
        rule: {
          type: "string",
          description: "Condition rule: GREATER_THAN, LESS_THAN, EQUAL_TO, NOT_EQUAL_TO, GREATER_THAN_OR_EQUAL, LESS_THAN_OR_EQUAL, TEXT_CONTAINS, TEXT_NOT_CONTAINS, TEXT_STARTS_WITH, TEXT_ENDS_WITH, IS_EMPTY, IS_NOT_EMPTY",
          enum: ["GREATER_THAN","LESS_THAN","EQUAL_TO","NOT_EQUAL_TO","GREATER_THAN_OR_EQUAL","LESS_THAN_OR_EQUAL","TEXT_CONTAINS","TEXT_NOT_CONTAINS","TEXT_STARTS_WITH","TEXT_ENDS_WITH","IS_EMPTY","IS_NOT_EMPTY"],
        },
        value: {
          type: "string",
          description: "The value to compare against, e.g. '0' or 'PENDING'. Not needed for IS_EMPTY / IS_NOT_EMPTY.",
        },
        backgroundColor: {
          type: "string",
          description: "Cell highlight color as hex, e.g. '#FF4444' for red",
        },
        textColor: {
          type: "string",
          description: "Text color as hex when condition is true, e.g. '#FFFFFF'",
        },
      },
    },
  },
  // ── Sheet Management Tools ─────────────────────────────────────────────────
  {
    name: "freeze_panes",
    description: "Freeze rows and/or columns so they stay visible while scrolling. Set frozenRows=0 and frozenColumns=0 to unfreeze all.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        frozenRows:    { type: "number", description: "Number of rows to freeze from top (0 = unfreeze). Default: 1", default: 1 },
        frozenColumns: { type: "number", description: "Number of columns to freeze from left (0 = unfreeze). Default: 0", default: 0 },
      },
    },
  },
  {
    name: "set_column_width",
    description: "Set the exact pixel width of one or more columns.",
    inputSchema: {
      type: "object",
      required: ["startColumn", "widthPixels"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName:    { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        startColumn:  { type: "string", description: "Start column letter, e.g. 'A'" },
        endColumn:    { type: "string", description: "End column letter (inclusive). Omit to set only startColumn." },
        widthPixels:  { type: "number", description: "Width in pixels, e.g. 150" },
      },
    },
  },
  {
    name: "set_row_height",
    description: "Set the exact pixel height of one or more rows.",
    inputSchema: {
      type: "object",
      required: ["startRow", "heightPixels"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName:    { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        startRow:     { type: "number", description: "First row number (1-based)" },
        endRow:       { type: "number", description: "Last row number (inclusive). Omit to set only startRow." },
        heightPixels: { type: "number", description: "Height in pixels, e.g. 30" },
      },
    },
  },
  {
    name: "add_filter",
    description: "Add a filter (dropdown arrows) to the header row of a sheet range, or remove all filters.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range:     { type: "string", description: "A1 range to apply the filter to (e.g. 'A1:F1'). If omitted, applies to all used columns from row 1." },
        remove:    { type: "boolean", description: "Set to true to REMOVE existing filters from the sheet.", default: false },
      },
    },
  },
  {
    name: "protect_range",
    description: "Protect a cell range or entire sheet from editing. Returns the protection ID for future reference.",
    inputSchema: {
      type: "object",
      properties: {
        ...SHEET_ID_PARAM,
        sheetName:   { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range:       { type: "string", description: "A1 range to protect, e.g. 'A1:C10'. Omit to protect the entire sheet." },
        description: { type: "string", description: "Label for this protection, e.g. 'Header — do not edit'" },
        warningOnly: { type: "boolean", description: "If true, shows a warning but still allows editing (default: false)", default: false },
      },
    },
  },
  {
    name: "set_tab_color",
    description: "Change the color of a sheet tab.",
    inputSchema: {
      type: "object",
      required: ["color"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName: { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        color:     { type: "string", description: "Tab color as hex, e.g. '#FF0000' for red or '#00C853' for green" },
      },
    },
  },
  {
    name: "manage_sheet",
    description: "Add a new sheet tab, rename an existing tab, or delete a sheet tab.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        ...SHEET_ID_PARAM,
        action:      { type: "string", description: "Action to perform: ADD, RENAME, or DELETE", enum: ["ADD", "RENAME", "DELETE"] },
        sheetName:   { type: "string", description: "Name of the sheet to rename or delete." },
        newName:     { type: "string", description: "New name (required for ADD and RENAME)." },
        copyFrom:    { type: "string", description: "For ADD: optionally copy the layout/data from this existing sheet tab name." },
      },
    },
  },
  // ── Text & Theme Formatting Tools ──────────────────────────────────────────────
  {
    name: "set_text_format",
    description:
      "Advanced text styling for a cell range. Handles underline, strikethrough, font family, " +
      "vertical alignment (TOP/MIDDLE/BOTTOM), and text rotation (angle or VERTICAL). " +
      "Also supports bold, italic, font size, and text color.",
    inputSchema: {
      type: "object",
      required: ["range"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName:         { type: "string",  description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range:             { type: "string",  description: "A1 range, e.g. 'A1:F1' or 'B2:B50'" },
        underline:         { type: "boolean", description: "Underline text" },
        strikethrough:     { type: "boolean", description: "Strikethrough text" },
        fontFamily:        { type: "string",  description: "Font name: Arial, Times New Roman, Courier New, Georgia, Verdana, Roboto, Calibri, Comic Sans MS, Impact, Trebuchet MS" },
        verticalAlignment: { type: "string",  description: "Vertical alignment: TOP, MIDDLE, or BOTTOM", enum: ["TOP", "MIDDLE", "BOTTOM"] },
        textRotation:      { type: "string",  description: "Rotate text: angle -90 to 90 (e.g. '45') or 'VERTICAL' for stacked text" },
        bold:              { type: "boolean", description: "Bold text" },
        italic:            { type: "boolean", description: "Italic text" },
        fontSize:          { type: "number",  description: "Font size in points" },
        textColor:         { type: "string",  description: "Text color as hex, e.g. '#FF0000'" },
      },
    },
  },
  {
    name: "apply_theme",
    description:
      "Apply a full pre-built professional color theme to a table range in one command. " +
      "Styles the header row and alternates data row colors automatically.",
    inputSchema: {
      type: "object",
      required: ["range", "theme"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName:  { type: "string",  description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range:      { type: "string",  description: "A1 range covering both header + data rows, e.g. 'A1:F50'" },
        theme: {
          type: "string",
          description: "Theme preset to apply",
          enum: ["PROFESSIONAL_BLUE", "DARK_OCEAN", "EMERALD_GREEN", "SUNSET_ORANGE", "PURPLE_GRAPE", "ROSE_GOLD", "MINIMAL_GRAY", "TEAL_MINT"],
        },
        headerRow:  { type: "boolean", description: "Whether the first row in the range is a header (default: true)", default: true },
      },
    },
  },
  {
    name: "alternate_row_colors",
    description:
      "Apply zebra-stripe alternating row colors to a range. " +
      "Uses Google Sheets native banding for best performance. " +
      "Optionally set the header row color separately.",
    inputSchema: {
      type: "object",
      required: ["range"],
      properties: {
        ...SHEET_ID_PARAM,
        sheetName:       { type: "string", description: "Sheet tab name (default: Sheet1)", default: "Sheet1" },
        range:           { type: "string", description: "A1 range to apply banding to, e.g. 'A1:F100'" },
        firstColor:      { type: "string", description: "Color for odd data rows as hex (default: '#FFFFFF')",   default: "#FFFFFF" },
        secondColor:     { type: "string", description: "Color for even data rows as hex (default: '#F3F3F3')",  default: "#F3F3F3" },
        headerColor:     { type: "string", description: "Header row background color as hex (default: '#4A90D9')", default: "#4A90D9" },
        headerTextColor: { type: "string", description: "Header text color as hex (default: '#FFFFFF')",          default: "#FFFFFF" },
      },
    },
  },
];

// ─── MCP Server ───────────────────────────────────────────────────────────────
const server = new Server(
  { name: "claude-google-sheets-mcp", version: "2.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const usedSheetId = args.sheetId || DEFAULT_SHEET_ID || "(none)";
  console.error(`[MCP] Tool: ${name} | Sheet: ${usedSheetId}`);

  try {
    let result;
    switch (name) {
      case "authenticate_google":    result = await authenticateGoogle();       break;
      case "logout_google":          result = await logoutGoogle();             break;
      case "read_sheet":   result = await readSheet(args);   break;
      case "write_sheet":  result = await writeSheet(args);  break;
      case "update_sheet": result = await updateSheet(args); break;
      case "search_sheet": result = await searchSheet(args); break;
      case "list_sheets":  result = await listSheets(args);  break;
      case "list_all_spreadsheets": result = await listAllSpreadsheets(); break;
      case "clear_range":        result = await clearRange(args);        break;
      case "format_cells":        result = await formatCells(args);        break;
      case "format_header_row":   result = await formatHeaderRow(args);    break;
      case "auto_resize_columns":  result = await autoResizeColumns(args);  break;
      case "set_number_format":    result = await setNumberFormat(args);    break;
      case "merge_cells":          result = await mergeCells(args);          break;
      case "sort_range":           result = await sortRange(args);           break;
      case "conditional_format":   result = await conditionalFormat(args);   break;
      case "freeze_panes":          result = await freezePanes(args);          break;
      case "set_column_width":       result = await setColumnWidth(args);       break;
      case "set_row_height":         result = await setRowHeight(args);         break;
      case "add_filter":             result = await addFilter(args);             break;
      case "protect_range":          result = await protectRange(args);          break;
      case "set_tab_color":          result = await setTabColor(args);           break;
      case "manage_sheet":           result = await manageSheet(args);           break;
      case "set_text_format":        result = await setTextFormat(args);        break;
      case "apply_theme":            result = await applyTheme(args);            break;
      case "alternate_row_colors":   result = await alternateRowColors(args);   break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return { content: [{ type: "text", text: toText(result) }] };
  } catch (error) {
    console.error(`[MCP] ❌ Error in ${name}:`, error.message);
    return {
      content: [
        {
          type: "text",
          text: toText({
            error: true,
            tool: name,
            message: error.message,
            hint: "Check sheetId, credentials, and that the service account has Editor access to the sheet.",
          }),
        },
      ],
      isError: true,
    };
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────
async function main() {
  console.error("[MCP] 🚀 Claude ⇄ Google Sheets MCP Server v5.0 (Complete Edition)");
  console.error(
    DEFAULT_SHEET_ID
      ? `[MCP] 📊 Default sheet: ${DEFAULT_SHEET_ID}`
      : "[MCP] ⚠️  No default sheet set — users must pass sheetId in every request."
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[MCP] ✅ Ready — waiting for Claude Desktop.");
}

main().catch((err) => {
  console.error("[MCP] Fatal error:", err);
  process.exit(1);
});
