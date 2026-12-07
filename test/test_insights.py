import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit

from scripts.export_insights import export, vscode_chat_url, write_chat_history


CURRENT_CHAT = "ahp-chat://default/current"
OLD_CHAT = "ahp-chat://side/old?variant=1&label=%23"
EMPTY_CHAT = "ahp-chat://default/empty"
MARKUP = "<strong>Последняя реплика</strong>"


def make_fixture(db: Path) -> None:
    with closing(sqlite3.connect(db)) as con:
        con.executescript("""
            CREATE TABLE sessions (id TEXT, project TEXT, title TEXT, model_key TEXT, model TEXT,
                started_at TEXT, updated_at TEXT, adds INT, files_count INT, requests INT, in_tok INT, out_tok INT);
            CREATE TABLE chats (id TEXT PRIMARY KEY, session_id TEXT, owner_session_uri TEXT, updated_at TEXT);
            CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, chat_id TEXT,
                idx INT, role TEXT, ts TEXT, text TEXT);
            CREATE TABLE tool_calls (session_id TEXT, tool_name TEXT, ok INT);
            CREATE TABLE approvals (session_id TEXT, kind TEXT, status TEXT, ts TEXT);
            CREATE TABLE requests (id INT, session_id TEXT, model_key TEXT, model TEXT, ts TEXT);
            INSERT INTO sessions VALUES
                ('session-a', 'jarvis', 'Fixture conversation', 'gpt-test', NULL, '2026-01-01', '2026-01-03', 0, 0, 1, 0, 0),
                ('session-b', 'alpha', 'Fixture empty chat', 'claude-test', NULL, '2026-01-01', '2026-01-02', 0, 0, 1, 0, 0),
                ('session-c', 'beta', 'Fixture without chat', 'auto', NULL, '2026-01-01', '2026-01-01', 0, 0, 1, 0, 0);
        """)
        con.executemany("INSERT INTO chats VALUES (?, ?, ?, ?)", [
            (OLD_CHAT, "session-a", "copilotcli:/owner-a", "2026-01-01"),
            (CURRENT_CHAT, "session-a", "copilotcli:/owner-a", "2026-01-03"),
            (EMPTY_CHAT, "session-b", None, "2026-01-02"),
        ])
        con.executemany(
            "INSERT INTO messages (session_id, chat_id, idx, role, ts, text) VALUES (?, ?, ?, ?, ?, ?)",
            [
                ("session-a", CURRENT_CHAT, i, "user" if i % 2 == 0 else "assistant", "2026-01-03T12:00:00Z",
                 MARKUP if i == 23 else "я" * 6012 if i == 22 else f"Fixture reply {i:02d}")
                for i in range(24)
            ] + [
                ("session-a", OLD_CHAT, 30, "user", None, "Another chat"),
                ("session-b", CURRENT_CHAT, 31, "assistant", None, "Another session"),
                ("session-a", CURRENT_CHAT, 32, "tool", None, "Tool output"),
                ("session-a", CURRENT_CHAT, 33, "assistant", None, "  "),
            ],
        )
        con.commit()


class InsightsChatTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = Path(directory.name) / "insights #fixture.db"
        make_fixture(self.db)

    def read_history(self, session_id, chat_id):
        output = BytesIO()
        if not write_chat_history(self.db, session_id, chat_id, output):
            self.assertEqual(output.getvalue(), b"")
            return None
        return json.loads(output.getvalue())

    def test_live_chat_metadata_does_not_enter_snapshot(self):
        snapshot = export(self.db)
        self.assertTrue(all("chat" not in session for session in snapshot["sessions"]))

        live = export(self.db, include_chat_links=True)
        chats = {session["id"]: session["chat"] for session in live["sessions"]}
        self.assertEqual(chats["session-a"]["id"], CURRENT_CHAT)
        self.assertEqual(chats["session-a"]["vscodeUrl"], "vscode://agents/agent-host-session/ahp-session/owner-a")
        self.assertEqual(chats["session-b"], {"id": EMPTY_CHAT, "vscodeUrl": None})
        self.assertIsNone(chats["session-c"])
        self.assertNotIn(MARKUP, str(live))

    def test_side_chat_is_preserved_after_vscode_decodes_the_path(self):
        url = vscode_chat_url("copilotcli:/owner-a", OLD_CHAT)
        assert url is not None
        parts = urlsplit(url)
        root, chat = unquote(parts.path).split("/chat/", 1)
        self.assertEqual(root, "/agent-host-session/ahp-session/owner-a")
        self.assertEqual(unquote(chat), OLD_CHAT)
        self.assertEqual(parts.query, "")

    def test_history_contains_all_unabridged_replies_for_the_selected_chat(self):
        data = self.read_history("session-a", CURRENT_CHAT)
        assert data is not None
        messages = data["messages"]
        self.assertEqual([message["text"] for message in messages],
                         [f"Fixture reply {i:02d}" for i in range(22)] + ["я" * 6012, MARKUP])
        self.assertEqual([message["role"] for message in messages], ["user", "assistant"] * 12)

    def test_missing_chat_is_distinct_from_empty_chat(self):
        self.assertIsNone(self.read_history("session-b", CURRENT_CHAT))
        self.assertIsNone(self.read_history("session-c", "ahp-chat://default/unknown"))
        self.assertEqual(self.read_history("session-b", EMPTY_CHAT), {"messages": []})

    def test_unindexed_agent_host_chat_reads_main_replies_from_the_event_log(self):
        root = self.db.parent
        session_id = "12345678-1234-1234-1234-123456789abc"
        live_chat = "ahp-chat://default/live"
        host = root / "agent-host.db"
        with closing(sqlite3.connect(host)) as con:
            con.execute("CREATE TABLE chats_v2 (chat_uri TEXT, owner_session_uri TEXT, provider_data TEXT)")
            con.execute("INSERT INTO chats_v2 VALUES (?, ?, ?)",
                        (live_chat, "copilotcli:/owner", json.dumps({"sdkSessionId": session_id})))
            con.commit()
        (root / session_id).mkdir()
        events = [
            {"type": "session.start", "timestamp": "t0", "data": {}},
            {"type": "user.message", "timestamp": "t1", "data": {"content": "Вопрос"}},
            {"type": "assistant.message", "timestamp": "t2", "data": {"content": ""}},
            {"type": "assistant.message", "timestamp": "t3", "agentId": "sub", "data": {"content": "Субагент"}},
            {"type": "assistant.message", "timestamp": "t4", "data": {"content": "Ответ"}},
        ]
        (root / session_id / "events.jsonl").write_text(
            "\n".join(json.dumps(event, ensure_ascii=False) for event in events) + "\n", encoding="utf-8")

        def history(chat_id):
            output = BytesIO()
            if not write_chat_history(root / "absent.db", session_id, chat_id, output, host, root):
                return None
            return json.loads(output.getvalue())

        self.assertEqual(history(live_chat), {"messages": [
            {"id": 0, "role": "user", "timestamp": "t1", "text": "Вопрос"},
            {"id": 1, "role": "assistant", "timestamp": "t4", "text": "Ответ"},
        ]})
        self.assertIsNone(history("ahp-chat://default/other"))
