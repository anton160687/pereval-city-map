"""Read-only Copilot Insights snapshot and on-demand chat history for the map."""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO
from urllib.parse import quote

JARVIS = "jarvis"
AGENTS_PER_PROJECT = 2


def default_db() -> Path:
    if os.environ.get("INSIGHTS_DB"):
        return Path(os.environ["INSIGHTS_DB"])
    appdata = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    return appdata / "Code" / "User" / "globalStorage" / "local.copilot-insights" / "insights.db"


def default_agent_host_db() -> Path:
    if os.environ.get("INSIGHTS_AGENT_HOST_DB"):
        return Path(os.environ["INSIGHTS_AGENT_HOST_DB"])
    appdata = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    return appdata / "Code" / "User" / "globalStorage" / "agent-host.db"


def default_state_dir() -> Path:
    if os.environ.get("INSIGHTS_SESSION_STATE"):
        return Path(os.environ["INSIGHTS_SESSION_STATE"])
    home = Path(os.environ.get("INSIGHTS_COPILOT_HOME") or Path.home() / ".copilot")
    return home / "session-state"


def project_key(raw: str | None) -> str:
    if not raw:
        return JARVIS
    return raw.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1] or JARVIS


def connect_readonly(db: Path) -> sqlite3.Connection:
    con = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def vscode_chat_url(owner_uri: str | None, chat_id: str) -> str | None:
    owner = re.fullmatch(r"[a-z][a-z0-9+.-]*:/+([A-Za-z0-9._~-]+)", owner_uri or "")
    if not owner or owner[1] in {".", ".."} or not chat_id.startswith("ahp-chat://"):
        return None
    # The Insights owner URI uses the backend scheme; the Agents window resolves the native ID.
    url = f"vscode://agents/agent-host-session/ahp-session/{owner[1]}"
    if chat_id.startswith("ahp-chat://default/"):
        return url
    # VS Code decodes the path as a URI before unescaping the embedded chat URI.
    return f"{url}/chat/{quote(quote(chat_id, safe=''), safe='')}"


def chat_metadata(con: sqlite3.Connection, session_id: str) -> dict | None:
    chat = con.execute(
        "SELECT id, owner_session_uri FROM chats WHERE session_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1",
        (session_id,),
    ).fetchone()
    if not chat:
        return None
    return {"id": chat["id"], "vscodeUrl": vscode_chat_url(chat["owner_session_uri"], chat["id"])}


def owns_live_chat(agent_host_db: Path, session_id: str, chat_id: str) -> bool:
    if not agent_host_db.exists():
        return False
    with closing(connect_readonly(agent_host_db)) as con:
        return con.execute(
            "SELECT 1 FROM chats_v2 WHERE chat_uri = ? AND json_extract(provider_data, '$.sdkSessionId') = ?",
            (chat_id, session_id),
        ).fetchone() is not None


def write_live_history(state_dir: Path, session_id: str, output: BinaryIO) -> bool:
    """Chats started after the last Insights sync exist only in the SDK event log."""
    if not re.fullmatch(r"[A-Fa-f0-9-]{36}", session_id):
        return False
    events = state_dir / session_id / "events.jsonl"
    if not events.is_file():
        return False
    output.write(b'{"messages":[')
    count = 0
    with events.open(encoding="utf-8", errors="replace") as lines:
        for line in lines:
            if '"user.message"' not in line and '"assistant.message"' not in line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            role = {"user.message": "user", "assistant.message": "assistant"}.get(event.get("type"))
            data = event.get("data")
            # Sub-agent turns carry a top-level agentId and belong to their own chats.
            if not role or "agentId" in event or not isinstance(data, dict):
                continue
            text = data.get("content")
            if not isinstance(text, str) or not text.strip():
                continue
            timestamp = event.get("timestamp")
            message = {"id": count, "role": role,
                       "timestamp": timestamp if isinstance(timestamp, str) else None, "text": text}
            output.write((b"," if count else b"") + json.dumps(message, ensure_ascii=False).encode("utf-8"))
            count += 1
    output.write(b"]}")
    return True


def write_chat_history(db: Path, session_id: str, chat_id: str, output: BinaryIO,
                       agent_host_db: Path | None = None, state_dir: Path | None = None) -> bool:
    indexed = False
    if db.exists():
        with closing(connect_readonly(db)) as con:
            indexed = con.execute(
                "SELECT 1 FROM chats WHERE id = ? AND session_id = ?", (chat_id, session_id)
            ).fetchone() is not None
    if not indexed:
        if not owns_live_chat(agent_host_db or default_agent_host_db(), session_id, chat_id):
            return False
        return write_live_history(state_dir or default_state_dir(), session_id, output)
    with closing(connect_readonly(db)) as con:
        messages = con.execute(
            "SELECT id, role, ts AS timestamp, text "
            "FROM messages WHERE session_id = ? AND chat_id = ? AND role IN ('user', 'assistant') "
            "AND trim(text) <> '' ORDER BY idx, id",
            (session_id, chat_id),
        )
        output.write(b'{"messages":[')
        for index, row in enumerate(messages):
            if index:
                output.write(b",")
            output.write(json.dumps(dict(row), ensure_ascii=False).encode("utf-8"))
        output.write(b"]}")
        return True


def export(db: Path, include_chat_links: bool = False) -> dict:
    con = connect_readonly(db)
    projects: dict[str, dict] = {}
    for row in con.execute(
        "SELECT project, COUNT(*) n, SUM(in_tok + out_tok) tokens, MIN(started_at) first, "
        "MAX(updated_at) last, SUM(adds) adds, SUM(files_count) files, SUM(requests) requests "
        "FROM sessions GROUP BY project"
    ):
        key = project_key(row["project"])
        item = projects.setdefault(key, {
            "key": key, "sessions": 0, "tokens": 0, "firstSeen": None, "lastSeen": None,
            "linesAdded": 0, "files": 0, "requests": 0,
        })
        item["sessions"] += row["n"]
        item["tokens"] += row["tokens"] or 0
        item["linesAdded"] += row["adds"] or 0
        item["files"] += row["files"] or 0
        item["requests"] += row["requests"] or 0
        item["firstSeen"] = min(filter(None, [item["firstSeen"], row["first"]]), default=None)
        item["lastSeen"] = max(filter(None, [item["lastSeen"], row["last"]]), default=None)

    by_project: dict[str, list] = {}
    for row in con.execute(
        "SELECT id, project, title, model_key, model, updated_at, requests, in_tok + out_tok tokens "
        "FROM sessions ORDER BY updated_at DESC"
    ):
        bucket = by_project.setdefault(project_key(row["project"]), [])
        if len(bucket) >= AGENTS_PER_PROJECT:
            continue
        tools = con.execute(
            "SELECT tool_name, COUNT(*) n FROM tool_calls WHERE session_id = ? "
            "GROUP BY tool_name ORDER BY n DESC", (row["id"],)
        ).fetchall()
        last = con.execute(
            "SELECT tool_name, ok FROM tool_calls WHERE session_id = ? ORDER BY rowid DESC LIMIT 1", (row["id"],)
        ).fetchone()
        pending = con.execute(
            "SELECT kind FROM approvals WHERE session_id = ? AND status = 'pending' ORDER BY ts DESC LIMIT 1",
            (row["id"],),
        ).fetchone()
        latest_model = con.execute(
            "SELECT resolved FROM ("
            " SELECT COALESCE("
            "   CASE WHEN LOWER(TRIM(model_key)) NOT IN ('', 'auto', 'unknown') THEN TRIM(model_key) END,"
            "   CASE WHEN LOWER(TRIM(model)) NOT IN ('', 'auto', 'unknown') THEN TRIM(model) END"
            " ) resolved, ts, id FROM requests WHERE session_id = ?"
            ") WHERE resolved IS NOT NULL ORDER BY ts DESC, id DESC LIMIT 1",
            (row["id"],),
        ).fetchone()
        item = {
            "id": row["id"], "project": project_key(row["project"]),
            "title": (row["title"] or "").strip()[:90],
            "model": latest_model["resolved"] if latest_model else row["model_key"] or row["model"] or "auto",
            "updatedAt": row["updated_at"], "requests": row["requests"], "tokens": row["tokens"] or 0,
            "toolCalls": sum(tool["n"] for tool in tools), "topTools": [tool["tool_name"] for tool in tools[:3]],
            "lastTool": last["tool_name"] if last else None, "lastToolOk": bool(last["ok"]) if last else None,
            "pending": pending["kind"] if pending else None,
        }
        if include_chat_links:
            item["chat"] = chat_metadata(con, row["id"])
        bucket.append(item)

    count = lambda sql: con.execute(sql).fetchone()[0] or 0
    totals = con.execute("SELECT COUNT(*) n, SUM(in_tok + out_tok) tokens FROM sessions").fetchone()
    data = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "Copilot Insights",
        "totals": {"sessions": totals["n"], "tokens": totals["tokens"] or 0},
        "external": {
            "vscodeSessions": totals["n"],
            "githubCalls": count("SELECT COUNT(*) FROM tool_calls WHERE tool_name LIKE 'github-mcp%'"),
            "fetchCalls": count("SELECT COUNT(*) FROM tool_calls WHERE tool_name = 'web_fetch'"),
        },
        "projects": sorted(projects.values(), key=lambda item: -item["tokens"]),
        "sessions": [session for bucket in by_project.values() for session in bucket],
    }
    con.close()
    return data


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, default=default_db())
    parser.add_argument("--out", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--chat-links", action="store_true")
    mode.add_argument("--history", nargs=2, metavar=("SESSION", "CHAT"))
    args = parser.parse_args()
    if args.out and (args.history or args.chat_links):
        parser.error("--out is only available for the metadata snapshot")
    if args.history:
        if not write_chat_history(args.db, *args.history, sys.stdout.buffer):
            sys.exit(3)
        return
    if not args.db.exists():
        sys.exit(f"Copilot Insights database not found: {args.db}")
    text = json.dumps(export(args.db, include_chat_links=args.chat_links), ensure_ascii=False, indent=1)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    else:
        sys.stdout.buffer.write(text.encode("utf-8"))


if __name__ == "__main__":
    main()
