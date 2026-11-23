#!/usr/bin/env node
/**
 * Zero-dependency stdio-to-Streamable-HTTP bridge for HoldingsIntel MCP.
 *
 * Security invariants:
 *   - Hardcoded HTTPS endpoint (https://mcp.holdingsintel.com/mcp); no URL override.
 *   - Redirects disabled (`redirect: "error"`) so Authorization headers never cross hosts.
 *   - Optional API key read ONLY from HOLDINGSINTEL_API_KEY env var; never accepted via
 *     CLI flags and never printed to stdout or stderr.
 *   - stdout is reserved strictly for line-delimited JSON-RPC 2.0 messages.
 */

import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const REMOTE_URL = "https://mcp.holdingsintel.com/mcp";
export const REMOTE_HOST = "mcp.holdingsintel.com";
export const BRIDGE_VERSION = "2.1.0";
export const DEFAULT_TIMEOUT_MS = 60_000;

const USAGE = [
  `holdingsintel-mcp v${BRIDGE_VERSION}`,
  "",
  "Zero-dependency stdio bridge to https://mcp.holdingsintel.com/mcp",
  "",
  "Usage:",
  "  npx -y @holdingsintel/mcp",
  "",
  "Environment:",
  "  HOLDINGSINTEL_API_KEY  Optional API key from https://www.holdingsintel.com/settings",
  "                         (omit for the keyless free preview).",
  "",
  "Docs: https://www.holdingsintel.com/mcp",
].join("\n");

const FORBIDDEN_FLAGS = new Set([
  "--url",
  "--endpoint",
  "--server",
  "--api-key",
  "--key",
  "--token",
  "-k",
]);

/**
 * Sanitize host client name for display-only telemetry forwarding.
 * Strips control characters and caps length at 64 ASCII characters.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function sanitizeClientName(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[^A-Za-z0-9._ /-]+/g, "").trim().slice(0, 64);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Redact any occurrence of the active API key before emitting an error string.
 *
 * @param {string} text
 * @param {string | null} apiKey
 * @returns {string}
 */
export function redactSecret(text, apiKey) {
  if (!apiKey) return text;
  return text.split(apiKey).join("[REDACTED]");
}

/**
 * Assert that a CLI-selected endpoint matches the canonical HTTPS origin.
 *
 * @param {string} rawUrl
 */
export function assertCanonicalEndpoint(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid endpoint URL");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== REMOTE_HOST ||
    parsed.pathname !== "/mcp" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(`Endpoint must be ${REMOTE_URL}`);
  }
}

/**
 * Parse a Streamable HTTP response body (either JSON or SSE `data:` events)
 * into zero or more raw JSON-RPC message objects.
 *
 * @param {string} body
 * @param {string} contentType
 * @returns {unknown[]}
 */
export function parseStreamableBody(body, contentType) {
  const trimmed = body.trim();
  if (!trimmed) return [];

  const ct = (contentType || "").toLowerCase();
  if (ct.includes("text/event-stream") || (!ct.includes("application/json") && trimmed.startsWith("event:")) || trimmed.startsWith("data:")) {
    /** @type {unknown[]} */
    const messages = [];
    const blocks = body.split(/\r?\n\r?\n/);
    for (const block of blocks) {
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("data:")) {
          const value = line.slice(5);
          dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
        }
      }
      if (dataLines.length === 0) continue;
      const joined = dataLines.join("\n").trim();
      if (!joined || joined === "[DONE]") continue;
      const parsed = JSON.parse(joined);
      if (Array.isArray(parsed)) {
        messages.push(...parsed);
      } else {
        messages.push(parsed);
      }
    }
    return messages;
  }

  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Parse CLI arguments strictly: allow only --help/-h and --version/-v.
 * Rejects any URL or API-key flag so credentials never enter argv / shell history.
 *
 * @param {string[]} argv
 */
export function parseCliArgs(argv) {
  for (const arg of argv) {
    const flag = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (arg === "--help" || arg === "-h") return { mode: "help" };
    if (arg === "--version" || arg === "-v") return { mode: "version" };
    if (FORBIDDEN_FLAGS.has(flag)) {
      if (flag === "--api-key" || flag === "--key" || flag === "--token" || flag === "-k") {
        return {
          mode: "error",
          message:
            "Do not pass API keys on the command line. Set HOLDINGSINTEL_API_KEY in the environment instead.",
        };
      }
      return {
        mode: "error",
        message: `Endpoint override is not permitted. This bridge connects only to ${REMOTE_URL}.`,
      };
    }
    return {
      mode: "error",
      message: `Unknown argument: ${flag}. Run with --help for usage.`,
    };
  }
  return { mode: "run" };
}

/**
 * Create a serialized, backpressure-aware stdout writer so JSON-RPC frames
 * larger than the OS pipe buffer (64 KB on macOS/Linux) never interleave or
 * truncate on exit.
 *
 * @param {NodeJS.WritableStream} stream
 */
export function createSerializedWriter(stream) {
  let chain = Promise.resolve();
  return {
    /** @param {string} line */
    writeLine(line) {
      const payload = `${line}\n`;
      chain = chain.then(
        () =>
          new Promise((resolve, reject) => {
            const onError = (err) => {
              cleanup();
              reject(err);
            };
            const onDrain = () => {
              cleanup();
              resolve();
            };
            const cleanup = () => {
              stream.off("error", onError);
              stream.off("drain", onDrain);
            };
            stream.once("error", onError);
            if (stream.write(payload)) {
              cleanup();
              resolve();
            } else {
              stream.once("drain", onDrain);
            }
          }),
      );
      return chain;
    },
    flush() {
      return chain;
    },
  };
}

/**
 * Create a stateful stdio-to-Streamable-HTTP bridge processor.
 *
 * @param {{
 *   endpoint?: string,
 *   allowCustomEndpointForTests?: boolean,
 *   apiKey?: string | null,
 *   fetchImpl?: typeof fetch,
 *   writeLine?: (line: string) => void | Promise<void>,
 *   writeError?: (line: string) => void,
 *   timeoutMs?: number,
 * }} [options]
 */
export function createBridge({
  endpoint = REMOTE_URL,
  allowCustomEndpointForTests = false,
  apiKey = null,
  fetchImpl = fetch,
  writeLine = (line) => {
    process.stdout.write(`${line}\n`);
  },
  writeError = (line) => {
    process.stderr.write(`${line}\n`);
  },
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!allowCustomEndpointForTests) {
    assertCanonicalEndpoint(endpoint);
  }
  const cleanKey = typeof apiKey === "string" && apiKey.trim().length > 0 ? apiKey.trim() : null;

  /** @type {string | null} */
  let sessionId = null;
  /** @type {string | null} */
  let protocolVersion = null;
  /** @type {string | null} */
  let hostClientName = null;

  /**
   * @param {unknown} id
   * @param {number} code
   * @param {string} message
   */
  async function emitError(id, code, message) {
    if (id === undefined || id === null) return;
    await writeLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code, message: redactSecret(message, cleanKey) },
      }),
    );
  }

  /**
   * Process one JSON-RPC line received on stdin.
   *
   * @param {string} rawLine
   */
  async function handleLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed) return;

    /** @type {any} */
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      writeError("[holdingsintel-mcp] Invalid JSON line on stdin");
      await writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      return;
    }

    if (!message || typeof message !== "object" || Array.isArray(message)) {
      writeError("[holdingsintel-mcp] Expected a JSON-RPC object per line");
      return;
    }

    const requestId = Object.prototype.hasOwnProperty.call(message, "id") ? message.id : undefined;
    const method = typeof message.method === "string" ? message.method : null;

    if (method === "initialize" && message.params && typeof message.params === "object") {
      const candidateClient = sanitizeClientName(message.params?.clientInfo?.name);
      if (candidateClient) hostClientName = candidateClient;
      if (typeof message.params.protocolVersion === "string" && message.params.protocolVersion.trim()) {
        protocolVersion = message.params.protocolVersion.trim();
      }
    }

    /** @type {Record<string, string>} */
    const headers = {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "User-Agent": hostClientName
        ? `holdingsintel-mcp-bridge/${BRIDGE_VERSION} (node; client=${hostClientName})`
        : `holdingsintel-mcp-bridge/${BRIDGE_VERSION} (node)`,
    };
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
    if (hostClientName) headers["X-Mcp-Client-Name"] = hostClientName;
    if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (method) headers["Mcp-Method"] = method;
    if (method === "tools/call" && typeof message.params?.name === "string") {
      headers["Mcp-Name"] = message.params.name;
    }

    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const safeDetail = redactSecret(detail, cleanKey);
      writeError(`[holdingsintel-mcp] Request failed: ${safeDetail}`);
      await emitError(requestId, -32000, `Upstream request failed: ${safeDetail}`);
      return;
    }

    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;

    if (response.status === 202 || response.status === 204) {
      return;
    }

    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const parsedErr = JSON.parse(text);
        if (typeof parsedErr?.error?.message === "string") {
          detail = parsedErr.error.message;
        } else if (typeof parsedErr?.error === "string") {
          detail = parsedErr.error;
        }
      } catch {
        // Keep status-only message for non-JSON upstream failures.
      }
      const safeDetail = redactSecret(detail, cleanKey);
      writeError(`[holdingsintel-mcp] Upstream HTTP ${response.status}: ${safeDetail}`);
      await emitError(requestId, -32000, `HoldingsIntel MCP returned HTTP ${response.status}: ${safeDetail}`);
      return;
    }

    let outgoing;
    try {
      outgoing = parseStreamableBody(text, contentType);
    } catch (error) {
      const safeDetail = redactSecret(error instanceof Error ? error.message : String(error), cleanKey);
      writeError(`[holdingsintel-mcp] Failed to parse upstream response: ${safeDetail}`);
      await emitError(requestId, -32000, "Invalid upstream MCP response");
      return;
    }

    for (const item of outgoing) {
      if (
        method === "initialize" &&
        item &&
        typeof item === "object" &&
        typeof /** @type {any} */ (item).result?.protocolVersion === "string"
      ) {
        protocolVersion = /** @type {any} */ (item).result.protocolVersion;
      }
      await writeLine(JSON.stringify(item));
    }
  }

  return {
    handleLine,
    getState: () => ({ sessionId, protocolVersion, hostClientName }),
  };
}

/**
 * CLI entrypoint.
 *
 * @param {string[]} [argv]
 * @param {Record<string, string | undefined>} [env]
 */
export async function runCli(argv = process.argv.slice(2), env = process.env) {
  const parsed = parseCliArgs(argv);
  if (parsed.mode === "help") {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (parsed.mode === "version") {
    process.stdout.write(`${BRIDGE_VERSION}\n`);
    return 0;
  }
  if (parsed.mode === "error") {
    process.stderr.write(`${parsed.message}\n`);
    return 2;
  }

  const writer = createSerializedWriter(process.stdout);
  const bridge = createBridge({
    endpoint: REMOTE_URL,
    apiKey: env.HOLDINGSINTEL_API_KEY ?? null,
    writeLine: (line) => writer.writeLine(line),
  });

  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  let closed = false;
  const shutdown = () => {
    if (closed) return;
    closed = true;
    rl.close();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  for await (const line of rl) {
    const task = bridge.handleLine(line).finally(() => inFlight.delete(task));
    inFlight.add(task);
    // Ensure initialize finishes before pipelined requests so host clientInfo,
    // protocolVersion, and Mcp-Session-Id are always propagated.
    if (line.includes('"initialize"')) {
      await task;
    }
  }
  await Promise.allSettled([...inFlight]);
  await writer.flush();
  return 0;
}

function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`[holdingsintel-mcp] Fatal: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
