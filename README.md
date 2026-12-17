# HoldingsIntel MCP Server

Ask your AI assistant what hedge funds, company insiders, activist investors and members of Congress are trading, and get answers built from their SEC filings and official disclosures, with filing dates and links back to the source.

[www.holdingsintel.com](https://www.holdingsintel.com) · [AI Assistants Setup](https://www.holdingsintel.com/mcp) · [Developers](https://www.holdingsintel.com/developers)

## Connect

One URL works in every client. The server speaks Streamable HTTP:

```
https://mcp.holdingsintel.com/mcp
```

No account needed to start: the free preview gives you 25 calls per day across 15 research tools, including exact Smart Money Verdicts on 12 flagship stocks alongside SEC 13F hedge fund holdings, Form 4 insider trades, Schedule 13D/13G activist stakes, and House/Senate STOCK Act congressional disclosures. A free HoldingsIntel account raises your allowance to 100 calls per day, adds 5 custom Verdicts every 30 days beyond the 12 flagship stocks, and unlocks Watchlist and saved research lists. Pro (5,000 calls/day) unlocks unlimited Verdicts, 2 years of 13F history, and `compare_funds`; Pro Plus unlocks 10,000 calls/day and full history back to 2014. Sign in at [holdingsintel.com](https://www.holdingsintel.com), open **Settings > MCP & API**, create your personal key, and copy the ready-to-paste setup for your client.

| Client | Steps |
|---|---|
| Claude | **Customize > Connectors > Add > Add custom connector**. Name it HoldingsIntel, paste the URL, click **Continue**, and choose **No sign-in** (preview) or **API key** (`Send as: Authorization: Bearer`) with your key. Upgrading an existing preview connection? Remove it under **Connectors > Yours** and add it again. |
| ChatGPT | On ChatGPT Business, Enterprise, or Edu on the web, open **Plugins > + > Add custom MCP server** (no Developer Mode required). Name it HoldingsIntel, paste the URL, leave authentication set to **No authentication**, and choose **Create as a plugin**. |
| Gemini | On desktop (personal US account, 18+, English, Keep Activity on), open **Settings > Connected Apps > Custom apps > Add a custom app**, enter the URL, select **Next**, then type `@` in any chat. |
| Grok | Open **Grok Connectors > New Connector > Custom**, enter the URL, and complete the connection. |
| Perplexity | On Pro, Max, or Enterprise, open **Plugins > Add custom > Connector > Add MCP connector > Remote** (or **Customize > Connectors**). Name it HoldingsIntel, paste the URL, and choose **Streamable HTTP**. |
| Cursor | Use the 1-click installer at [holdingsintel.com/mcp](https://www.holdingsintel.com/mcp), open **Settings > MCP > Add new MCP server**, or add [`examples/cursor-mcp.json`](./examples/cursor-mcp.json) to `~/.cursor/mcp.json`. |
| Claude Code | `claude mcp add --transport http --scope user holdingsintel https://mcp.holdingsintel.com/mcp` |

With a personal key, send it via `Authorization: Bearer hi_live_...` or `x-api-key: hi_live_...`. In Claude Code:

```
claude mcp add --transport http --scope user holdingsintel https://mcp.holdingsintel.com/mcp --header "Authorization: Bearer hi_live_YOUR_KEY_HERE"
```

In Cursor (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "holdingsintel": {
      "url": "https://mcp.holdingsintel.com/mcp",
      "headers": { "Authorization": "Bearer hi_live_YOUR_KEY_HERE" }
    }
  }
}
```

### Stdio bridges (for stdio-only MCP clients)

Most clients connect directly to `https://mcp.holdingsintel.com/mcp` over Streamable HTTP with zero local install. For clients that only spawn local stdio commands, this repository includes zero-dependency thin bridges with a hardcoded HTTPS endpoint, redirects disabled, and environment-only `HOLDINGSINTEL_API_KEY` handling:

- Node.js 20+ package source: [`packages/npm`](./packages/npm) (`@holdingsintel/mcp`)
- Python 3.10+ package source: [`packages/pypi`](./packages/pypi) (`holdingsintel-mcp`)

## Tools (24)

Research (15):

| Tool | What it answers |
|---|---|
| `analyze_stock` | The Smart Money Verdict for one stock: funds, insiders, activists and Congress in one read |
| `analyze_fund` | A fund's profile: rating, Fund DNA and how its holdings are doing |
| `find_signals` | Lists of stocks and fund moves by signal: sources agreeing, conviction buys, funds buying weakness, new positions, first movers |
| `compare_funds` | Two or three funds side by side on the same quarter: overlap, style, ratings and shared holdings |
| `clone_fund` | A backtest of copying a fund's disclosed portfolio, using only what was public at each filing date |
| `get_fund_holdings` | A fund's full 13F portfolio for a quarter |
| `get_stock_holders` | Every 13F holder of a stock for a quarter |
| `get_13f_activity` | What a fund bought, added to, trimmed or exited in a quarter, or which funds changed a stock |
| `get_insider_trades` | Company insider buys and sells from Form 4 |
| `get_activist_stakes` | Activist and large-holder stakes above 5% from Schedules 13D and 13G |
| `get_congress_trades` | Trades disclosed by members of Congress and executive-branch officials |
| `analyze_politician` | One politician's trading record and performance |
| `search_filers` | Find a fund by name |
| `search_securities` | Find a stock by ticker or company name |
| `list_quarters` | The quarters on file and which ones your access covers |

Saved lists (8, with an API key):

| Tool | What it does |
|---|---|
| `list_saved_lists` | Your Watchlist and named lists |
| `get_saved_list` | One list with its stocks, funds, politicians or insiders |
| `create_saved_list` | Start a named list |
| `rename_saved_list` | Rename a list |
| `delete_saved_list` | Delete a list |
| `add_saved_list_item` | Add a stock, fund, politician or insider to a list |
| `update_saved_list_item_notes` | Edit the note on a list item |
| `remove_saved_list_item` | Remove an item from a list |

Account (1):

| Tool | What it answers |
|---|---|
| `get_my_mcp_status` | Your plan, daily quota and usage so far today |

Every tool carries a title and a read-only or destructive annotation.

## Prompts (5)

| Prompt | What it runs |
|---|---|
| `verdict-quick` | One-shot Smart Money Verdict and source links for any ticker |
| `watchlist-brief` | Smart-money briefing across your Watchlist or a comma-separated ticker list |
| `13f-season-movers` | Quarterly 13F filing-season briefing on conviction buys, double-downs, and new positions |
| `stock-conviction-check` | Deep audit combining the Verdict, institutional holders, 13F activity, insiders, activists, and Congress |
| `fund-vs-fund` | Side-by-side comparison of two hedge funds covering overlap, style DNA, top holdings, and recent moves |

More ideas to try: [`examples/prompts.md`](./examples/prompts.md).

## Prefer plain HTTP?

The free public signals API needs no key: [`api/`](./api/) has curl, Python and JavaScript examples.

## About the data

The funds that hold 89% of US 13F-disclosed capital ($70.7T, Q2 2026), with filings back to 2014. Form 4 insider trades, Schedule 13D and 13G activist stakes, and STOCK Act disclosures from the House and Senate. Funds file 13F holdings up to 45 days after each quarter ends; insider, activist and Congress filings are checked continuously through the day. Not investment advice.

## License

MIT for this repository: docs, manifest, bridges and example configs. The HoldingsIntel platform and its analytics are proprietary.
