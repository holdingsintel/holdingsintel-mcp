# holdingsintel-mcp

<!-- mcp-name: com.holdingsintel/mcp -->

Zero-dependency Python stdio bridge to the hosted HoldingsIntel MCP server (`https://mcp.holdingsintel.com/mcp`).

Use this package with `uvx` or `pip` in MCP clients that only launch local stdio servers. Clients that speak remote Streamable HTTP directly (Claude, ChatGPT, Claude Code, Cursor, VS Code) can connect to `https://mcp.holdingsintel.com/mcp` directly with no local install.

## Quickstart

Free preview (no account needed):

```json
{
  "mcpServers": {
    "holdingsintel": {
      "command": "uvx",
      "args": ["holdingsintel-mcp"]
    }
  }
}
```

With your HoldingsIntel API key (from **Settings > API Keys**):

```json
{
  "mcpServers": {
    "holdingsintel": {
      "command": "uvx",
      "args": ["holdingsintel-mcp"],
      "env": {
        "HOLDINGSINTEL_API_KEY": "hi_live_YOUR_KEY_HERE"
      }
    }
  }
}
```

## Security design

- **Zero third-party dependencies**: built on the Python 3.10+ standard library only.
- **Hardcoded HTTPS endpoint**: connects exclusively to `https://mcp.holdingsintel.com/mcp` with HTTP redirects disabled. No arbitrary URL override flag or environment variable is accepted.
- **Environment-only credentials**: reads `HOLDINGSINTEL_API_KEY` solely from the environment, rejects key flags on the command line, and redacts the key from diagnostics.

## Links

- Setup & live examples: https://www.holdingsintel.com/mcp
- Tool & API reference: https://www.holdingsintel.com/developers#mcp-reference
- Repository: https://github.com/holdingsintel/holdingsintel-mcp
