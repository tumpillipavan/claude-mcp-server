# Claude ⇄ Google Sheets MCP Server

> **A production-ready, low-cost Zapier alternative** that gives Claude AI full read/write access to Google Sheets via the Model Context Protocol.

---

## 📁 Project Structure

```
MCP SERVER/
├── server.js                  ← Main MCP server (all 6 tools)
├── test-tools.js              ← Local connection smoke-tester
├── package.json
├── .env.example               ← Copy this to .env and fill in values
├── .gitignore
├── claude_desktop_config.json ← Paste into Claude Desktop config
├── credentials.json           ← YOUR Google service account key (you create this)
└── README.md
```

---

## ⚡ Quick Start (5 Steps)

### Step 1 — Install Dependencies

```bash
cd "C:\Users\HP\OneDrive\Desktop\MCP SERVER"
npm install
```

### Step 2 — Set Up Google Service Account

1. Go to **[Google Cloud Console](https://console.cloud.google.com/)**
2. Create a new project (or select existing)
3. Enable these two APIs:
   - **Google Sheets API**
   - **Google Drive API**
4. Go to **IAM & Admin → Service Accounts → Create Service Account**
5. Give it a name like `mcp-sheets-bot`
6. Click **"Create and Continue"** → skip role → **Done**
7. Click the service account → **Keys tab** → **Add Key → Create new key → JSON**
8. Download the JSON file — **rename it `credentials.json`** and place it in this folder
9. **Copy the `client_email`** from the JSON (looks like `xxx@project.iam.gserviceaccount.com`)

### Step 3 — Share Your Google Sheet

1. Open your Google Spreadsheet
2. Click **Share** (top-right)
3. Paste the service account `client_email` and give it **Editor** access
4. **Copy the Spreadsheet ID** from the URL:
   ```
   https://docs.google.com/spreadsheets/d/THIS_IS_THE_ID/edit
   ```

### Step 4 — Configure Environment

```bash
# Copy the example file
copy .env.example .env
```

Edit `.env`:
```
GOOGLE_SHEET_ID=paste_your_spreadsheet_id_here
GOOGLE_CREDENTIALS_PATH=./credentials.json
```

### Step 5 — Test the Connection

```bash
npm test
```

You should see all 4 tests pass ✅

---

## 🖥️ Claude Desktop Configuration

### Find Your Config File Location

| OS | Path |
|----|------|
| **Windows** | `%APPDATA%\Claude\claude_desktop_config.json` |
| **macOS** | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **Linux** | `~/.config/Claude/claude_desktop_config.json` |

### On Windows — Open with one command

```powershell
notepad "$env:APPDATA\Claude\claude_desktop_config.json"
```

### Paste This Configuration

```json
{
  "mcpServers": {
    "google-sheets": {
      "command": "node",
      "args": ["C:/Users/HP/OneDrive/Desktop/MCP SERVER/server.js"],
      "env": {
        "GOOGLE_SHEET_ID": "YOUR_SPREADSHEET_ID_HERE",
        "GOOGLE_CREDENTIALS_PATH": "C:/Users/HP/OneDrive/Desktop/MCP SERVER/credentials.json"
      }
    }
  }
}
```

> ⚠️ **Important:** Use forward slashes `/` in the path, even on Windows.

After saving, **restart Claude Desktop completely**.

---

## 🛠️ Available Tools

Once connected, Claude can use these tools automatically:

| Tool | Description |
|------|-------------|
| `read_sheet` | Read rows from any sheet tab |
| `write_sheet` | Append new rows (objects or arrays) |
| `update_sheet` | Update specific cells by A1 range |
| `search_sheet` | Search rows by keyword |
| `list_sheets` | List all sheet tabs |
| `clear_range` | Clear a cell range |

### Example Prompts to Try with Claude

```
"Read my Sheet1 and summarize the data"
"Add a new row with Name: Alice, Age: 30, City: London"
"Search for all rows where Email contains 'gmail.com'"
"Update cell B5 to 'Completed'"
"What sheet tabs exist in my spreadsheet?"
```

---

## 🚀 Deployment Guide

### Option A — Railway (Recommended)

```bash
# 1. Install Railway CLI
npm install -g @railway/cli

# 2. Login and init
railway login
railway init

# 3. Set environment variables in Railway dashboard
#    GOOGLE_SHEET_ID = your sheet id
#    GOOGLE_SERVICE_ACCOUNT_JSON = paste the full JSON contents

# 4. Deploy
railway up
```

> For cloud deployment, use `GOOGLE_SERVICE_ACCOUNT_JSON` (inline JSON) instead of a file path.

### Option B — Render

1. Push your code to GitHub (exclude `credentials.json` and `.env`)
2. Create a new **Web Service** on [render.com](https://render.com)
3. Set **Build Command**: `npm install`
4. Set **Start Command**: `node server.js`
5. Add environment variables in the Render dashboard:
   - `GOOGLE_SHEET_ID`
   - `GOOGLE_SERVICE_ACCOUNT_JSON`

### Option C — VPS (Ubuntu/Debian)

```bash
# Install Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# Clone/upload your project
cd /opt/mcp-server

# Install dependencies
npm install

# Create .env with your values
nano .env

# Run with PM2 for auto-restart
npm install -g pm2
pm2 start server.js --name "google-sheets-mcp"
pm2 startup
pm2 save
```

---

## 🔐 Security Best Practices

- ✅ `credentials.json` is in `.gitignore` — never committed
- ✅ `.env` is in `.gitignore` — never committed
- ✅ Service account only has access to sheets you explicitly share
- ✅ Use `GOOGLE_SERVICE_ACCOUNT_JSON` env var for cloud deployments (no file needed)
- ✅ Principle of least privilege — service account has no org-wide access
- ⚠️ Rotate your service account key periodically via Google Cloud Console

---

## 🔮 Future Integrations (Bonus)

This MCP server is designed to be extensible. Here's how to add more tools:

### Slack Integration

```javascript
// In server.js, add to TOOLS array:
{
  name: "send_slack_message",
  description: "Send a message to a Slack channel",
  inputSchema: {
    type: "object",
    required: ["channel", "message"],
    properties: {
      channel: { type: "string" },
      message: { type: "string" }
    }
  }
}
// Then add handler: npm install @slack/web-api
```

### Gmail Integration

```javascript
// Enable Gmail API in Google Cloud Console
// Add gmail scope to auth client:
// "https://www.googleapis.com/auth/gmail.send"
// Use: google.gmail({ version: "v1", auth })
```

### Scheduled Automation (Cron)

```bash
npm install node-cron
```

```javascript
import cron from "node-cron";
// Run every day at 9am: sync data, generate reports, etc.
cron.schedule("0 9 * * *", () => {
  // Call readSheet(), analyze, writeSheet() with results
});
```

### SEO Workflows

```
Claude prompt: "Read my keywords sheet, search Google for rankings,
and write the results back to column D"
```

---

## 🐛 Troubleshooting

| Problem | Solution |
|---------|---------|
| `Missing GOOGLE_SHEET_ID` | Set it in `.env` file |
| `No Google credentials found` | Put `credentials.json` in project root or set `GOOGLE_SERVICE_ACCOUNT_JSON` |
| `403 Forbidden` | Share the spreadsheet with the service account email |
| `404 Not Found` | Check your `GOOGLE_SHEET_ID` is correct |
| Claude doesn't see the tools | Restart Claude Desktop after saving config |
| `Cannot find module` | Run `npm install` again |

---

## 📞 Support

Built for: **Claude ⇄ MCP Server ⇄ Google Sheets**  
Protocol: [Model Context Protocol](https://modelcontextprotocol.io)  
Google API docs: [developers.google.com/sheets](https://developers.google.com/sheets/api)
