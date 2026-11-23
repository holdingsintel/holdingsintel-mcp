"""Zero-dependency stdio-to-Streamable-HTTP bridge for HoldingsIntel MCP.

Security invariants:
- Hardcoded HTTPS endpoint (https://mcp.holdingsintel.com/mcp); no URL override.
- Redirects disabled so Authorization headers never cross hosts.
- Optional API key read ONLY from HOLDINGSINTEL_API_KEY env var; never accepted via
  CLI flags and never printed to stdout or stderr.
- stdout is reserved strictly for line-delimited JSON-RPC 2.0 messages.
"""

from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
import json
import os
import re
import ssl
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable, Iterable, TextIO

from . import __version__

REMOTE_URL = "https://mcp.holdingsintel.com/mcp"
REMOTE_HOST = "mcp.holdingsintel.com"
DEFAULT_TIMEOUT_SECONDS = 60.0

USAGE = f"""holdingsintel-mcp v{__version__}

Zero-dependency stdio bridge to {REMOTE_URL}

Usage:
  uvx holdingsintel-mcp

Environment:
  HOLDINGSINTEL_API_KEY  Optional API key from https://www.holdingsintel.com/settings
                         (omit for the keyless free preview).

Docs: https://www.holdingsintel.com/mcp"""

_FORBIDDEN_KEY_FLAGS = {"--api-key", "--key", "--token", "-k"}
_FORBIDDEN_URL_FLAGS = {"--url", "--endpoint", "--server"}
_CLIENT_NAME_RE = re.compile(r"[^A-Za-z0-9._ /-]+")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse all HTTP redirects so Authorization headers never leave our origin."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(
            req.full_url,
            code,
            f"Redirects are disabled ({code})",
            headers,
            fp,
        )


def sanitize_client_name(raw: object) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = _CLIENT_NAME_RE.sub("", raw).strip()[:64]
    return cleaned or None


def redact_secret(text: str, api_key: str | None) -> str:
    if not api_key:
        return text
    return text.replace(api_key, "[REDACTED]")


def assert_canonical_endpoint(raw_url: str) -> None:
    parsed = urllib.parse.urlsplit(raw_url)
    if (
        parsed.scheme != "https"
        or parsed.hostname != REMOTE_HOST
        or parsed.path != "/mcp"
        or parsed.query != ""
        or parsed.fragment != ""
    ):
        raise ValueError(f"Endpoint must be {REMOTE_URL}")


def parse_streamable_body(body: str, content_type: str) -> list[object]:
    trimmed = body.strip()
    if not trimmed:
        return []

    ct = (content_type or "").lower()
    is_sse = (
        "text/event-stream" in ct
        or ("application/json" not in ct and trimmed.startswith("event:"))
        or trimmed.startswith("data:")
    )
    if is_sse:
        messages: list[object] = []
        blocks = re.split(r"\r?\n\r?\n", body)
        for block in blocks:
            data_lines: list[str] = []
            for line in re.split(r"\r?\n", block):
                if line.startswith("data:"):
                    value = line[5:]
                    data_lines.append(value[1:] if value.startswith(" ") else value)
            if not data_lines:
                continue
            joined = "\n".join(data_lines).strip()
            if not joined or joined == "[DONE]":
                continue
            parsed = json.loads(joined)
            if isinstance(parsed, list):
                messages.extend(parsed)
            else:
                messages.append(parsed)
        return messages

    parsed = json.loads(trimmed)
    return parsed if isinstance(parsed, list) else [parsed]


def parse_cli_args(argv: list[str]) -> tuple[str, str | None]:
    for arg in argv:
        flag = arg.split("=", 1)[0]
        if arg in {"--help", "-h"}:
            return ("help", None)
        if arg in {"--version", "-v"}:
            return ("version", None)
        if flag in _FORBIDDEN_KEY_FLAGS:
            return (
                "error",
                "Do not pass API keys on the command line. Set HOLDINGSINTEL_API_KEY in the environment instead.",
            )
        if flag in _FORBIDDEN_URL_FLAGS:
            return (
                "error",
                f"Endpoint override is not permitted. This bridge connects only to {REMOTE_URL}.",
            )
        return ("error", f"Unknown argument: {flag}. Run with --help for usage.")
    return ("run", None)


class HoldingsIntelBridge:
    """Stateful stdio-to-Streamable-HTTP bridge processor."""

    def __init__(
        self,
        *,
        endpoint: str = REMOTE_URL,
        allow_custom_endpoint_for_tests: bool = False,
        api_key: str | None = None,
        write_line: Callable[[str], None] | None = None,
        write_error: Callable[[str], None] | None = None,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        opener: urllib.request.OpenerDirector | None = None,
    ) -> None:
        if not allow_custom_endpoint_for_tests:
            assert_canonical_endpoint(endpoint)
        self.endpoint = endpoint
        self.api_key = api_key.strip() if isinstance(api_key, str) and api_key.strip() else None
        self.write_line = write_line or (lambda line: (sys.stdout.write(f"{line}\n"), sys.stdout.flush())[0])
        self.write_error = write_error or (lambda line: (sys.stderr.write(f"{line}\n"), sys.stderr.flush())[0])
        self.timeout_seconds = timeout_seconds

        self.session_id: str | None = None
        self.protocol_version: str | None = None
        self.host_client_name: str | None = None
        self._io_lock = threading.Lock()
        self._state_lock = threading.Lock()

        https_handler = urllib.request.HTTPSHandler(context=ssl.create_default_context())
        self._opener = opener or urllib.request.build_opener(_NoRedirectHandler(), https_handler)

    def _safe_write_line(self, line: str) -> None:
        with self._io_lock:
            self.write_line(line)

    def _safe_write_error(self, line: str) -> None:
        with self._io_lock:
            self.write_error(line)

    def _emit_error(self, request_id: object, code: int, message: str) -> None:
        if request_id is None:
            return
        self._safe_write_line(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {
                        "code": code,
                        "message": redact_secret(message, self.api_key),
                    },
                }
            )
        )

    def handle_line(self, raw_line: str) -> None:
        trimmed = raw_line.strip()
        if not trimmed:
            return

        try:
            message = json.loads(trimmed)
        except json.JSONDecodeError:
            self._safe_write_error("[holdingsintel-mcp] Invalid JSON line on stdin")
            self._safe_write_line(
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": None,
                        "error": {"code": -32700, "message": "Parse error"},
                    }
                )
            )
            return

        if not isinstance(message, dict):
            self._safe_write_error("[holdingsintel-mcp] Expected a JSON-RPC object per line")
            return

        has_id = "id" in message and message["id"] is not None
        request_id = message["id"] if has_id else None
        method = message.get("method") if isinstance(message.get("method"), str) else None
        params = message.get("params") if isinstance(message.get("params"), dict) else None

        with self._state_lock:
            if method == "initialize" and params is not None:
                client_info = params.get("clientInfo")
                if isinstance(client_info, dict):
                    candidate = sanitize_client_name(client_info.get("name"))
                    if candidate:
                        self.host_client_name = candidate
                pv = params.get("protocolVersion")
                if isinstance(pv, str) and pv.strip():
                    self.protocol_version = pv.strip()
            host_client_name = self.host_client_name
            protocol_version = self.protocol_version
            session_id = self.session_id

        ua = (
            f"holdingsintel-mcp-bridge/{__version__} (python; client={host_client_name})"
            if host_client_name
            else f"holdingsintel-mcp-bridge/{__version__} (python)"
        )
        headers: dict[str, str] = {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
            "User-Agent": ua,
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        if host_client_name:
            headers["X-Mcp-Client-Name"] = host_client_name
        if protocol_version:
            headers["MCP-Protocol-Version"] = protocol_version
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        if method:
            headers["Mcp-Method"] = method
        if method == "tools/call" and params is not None and isinstance(params.get("name"), str):
            headers["Mcp-Name"] = params["name"]

        req = urllib.request.Request(
            self.endpoint,
            data=json.dumps(message).encode("utf-8"),
            headers=headers,
            method="POST",
        )

        try:
            with self._opener.open(req, timeout=self.timeout_seconds) as resp:
                status = resp.status
                content_type = resp.headers.get("Content-Type", "")
                next_session = resp.headers.get("Mcp-Session-Id")
                if next_session:
                    with self._state_lock:
                        self.session_id = next_session
                if status in (202, 204):
                    return
                body = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            status = exc.code
            raw_err = ""
            try:
                raw_err = exc.read().decode("utf-8", errors="replace")
            except Exception:
                raw_err = ""
            detail = f"HTTP {status}"
            if raw_err:
                try:
                    parsed_err = json.loads(raw_err)
                    if isinstance(parsed_err, dict):
                        err_val = parsed_err.get("error")
                        if isinstance(err_val, dict) and isinstance(err_val.get("message"), str):
                            detail = err_val["message"]
                        elif isinstance(err_val, str):
                            detail = err_val
                except json.JSONDecodeError:
                    if exc.reason:
                        detail = str(exc.reason)
            elif exc.reason:
                detail = str(exc.reason)
            safe_detail = redact_secret(detail, self.api_key)
            self._safe_write_error(f"[holdingsintel-mcp] Upstream HTTP {status}: {safe_detail}")
            self._emit_error(request_id, -32000, f"HoldingsIntel MCP returned HTTP {status}: {safe_detail}")
            return
        except Exception as exc:
            safe_detail = redact_secret(str(exc), self.api_key)
            self._safe_write_error(f"[holdingsintel-mcp] Request failed: {safe_detail}")
            self._emit_error(request_id, -32000, f"Upstream request failed: {safe_detail}")
            return

        try:
            outgoing = parse_streamable_body(body, content_type)
        except Exception as exc:
            safe_detail = redact_secret(str(exc), self.api_key)
            self._safe_write_error(f"[holdingsintel-mcp] Failed to parse upstream response: {safe_detail}")
            self._emit_error(request_id, -32000, "Invalid upstream MCP response")
            return

        for item in outgoing:
            if (
                method == "initialize"
                and isinstance(item, dict)
                and isinstance(item.get("result"), dict)
                and isinstance(item["result"].get("protocolVersion"), str)
            ):
                with self._state_lock:
                    self.protocol_version = item["result"]["protocolVersion"]
            self._safe_write_line(json.dumps(item))

    def serve(self, lines: Iterable[str], max_workers: int = 8) -> None:
        in_flight: list[Future[None]] = []
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            for line in lines:
                if '"initialize"' in line:
                    self.handle_line(line)
                else:
                    in_flight.append(pool.submit(self.handle_line, line))
            for fut in in_flight:
                fut.result()


def run_cli(
    argv: list[str] | None = None,
    env: dict[str, str] | None = None,
    stdin: TextIO | None = None,
) -> int:
    args = sys.argv[1:] if argv is None else argv
    mode, detail = parse_cli_args(args)
    if mode == "help":
        sys.stdout.write(f"{USAGE}\n")
        return 0
    if mode == "version":
        sys.stdout.write(f"{__version__}\n")
        return 0
    if mode == "error":
        sys.stderr.write(f"{detail}\n")
        return 2

    environment = os.environ if env is None else env
    bridge = HoldingsIntelBridge(
        endpoint=REMOTE_URL,
        api_key=environment.get("HOLDINGSINTEL_API_KEY"),
    )
    try:
        bridge.serve(sys.stdin if stdin is None else stdin)
    except KeyboardInterrupt:
        return 0
    return 0


def main() -> None:
    raise SystemExit(run_cli())


if __name__ == "__main__":
    main()
