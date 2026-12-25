"""Safety boundary & rules parity regression tests for cleanup (空间清理).

Run from repo root:
    python3 -m unittest -v cleanup/tests/test_safety.py
"""

import importlib.util
import json
import os
import re
import tempfile
import unittest


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CLEANUP_DIR = os.path.join(REPO_ROOT, "cleanup")
RULES_PATH = os.path.join(CLEANUP_DIR, "server", "src", "rules.json")
PRIVILEGED_PATH = os.path.join(CLEANUP_DIR, "server", "src", "privileged.ts")
SHARED_PATH = os.path.join(CLEANUP_DIR, "server", "src", "shared.ts")
TOOL_PATH = os.path.join(CLEANUP_DIR, "tools", "cleanup_tool.py")
ACTIONS_PATH = os.path.join(CLEANUP_DIR, "server", "src", "actions.ts")


def load_cleanup_tool():
    spec = importlib.util.spec_from_file_location("cleanup_tool_under_test", TOOL_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestRulesParity(unittest.TestCase):
    def test_rules_json_valid_and_referenced_by_both_engines(self):
        with open(RULES_PATH, "r", encoding="utf-8") as f:
            rules = json.load(f)

        required_keys = [
            "maxDepth",
            "maxItemsPerTier",
            "inuseCategory",
            "protectedHomeDirs",
            "protectedWsDirs",
            "pinnedYourFilesSubs",
            "blockedHomePaths",
            "blockedWsPaths",
            "protectedSegments",
            "spaceBuildSegPattern",
            "spaceAllowedUnits",
            "credentialNamePattern",
            "deepExemptPattern",
            "deepCredentialPattern",
            "greenCacheDirs",
            "imageExt",
            "videoExt",
            "audioExt",
            "installerExt",
            "archiveExt",
            "tempExt",
            "safeCacheChildren",
            "sensitiveCacheChildPattern",
            "projectMarkers",
            "contentTypes",
            "textExt",
            "protectedProjects",
            "cautionToolDirs",
        ]
        for k in required_keys:
            self.assertIn(k, rules, f"Missing key in rules.json: {k}")

        # Verify every regex compiles in Python
        for rk in (
            "spaceBuildSegPattern",
            "credentialNamePattern",
            "deepExemptPattern",
            "deepCredentialPattern",
            "sensitiveCacheChildPattern",
        ):
            re.compile(rules[rk], re.IGNORECASE)

        with open(PRIVILEGED_PATH, "r", encoding="utf-8") as f:
            priv_src = f.read()
        self.assertIn('import rules from "./rules.json"', priv_src)
        self.assertIn('import { keeperScore } from "./shared"', priv_src)

        with open(TOOL_PATH, "r", encoding="utf-8") as f:
            py_src = f.read()
        self.assertIn('"rules.json"', py_src)

        # Third consumer: the stored-row guard in actions.ts must read the
        # same rules.json instead of keeping its own hard-coded copy.
        with open(ACTIONS_PATH, "r", encoding="utf-8") as f:
            actions_src = f.read()
        self.assertIn('import rules from "./rules.json"', actions_src)
        self.assertIn("rules.protectedSegments", actions_src)
        self.assertIn("rules.credentialNamePattern", actions_src)
        self.assertIn("rules.protectedWsDirs", actions_src)
        self.assertIn("rules.pinnedYourFilesSubs", actions_src)
        self.assertIn("rules.spaceAllowedUnits", actions_src)
        self.assertIn("rules.protectedProjects", actions_src)

        # Protected project / caution tool names live only in rules.json:
        # no engine may hard-code them again.
        for src, label in ((priv_src, "privileged.ts"), (py_src, "cleanup_tool.py"), (actions_src, "actions.ts")):
            for name in rules["protectedProjects"] + [t["dir"] for t in rules["cautionToolDirs"]]:
                self.assertNotIn(name, src, f"{label} hard-codes {name}")
        self.assertIn("rules.protectedProjects", priv_src)
        self.assertIn("rules.cautionToolDirs", priv_src)
        self.assertIn('RULES["protectedProjects"]', py_src)
        self.assertIn('RULES["cautionToolDirs"]', py_src)

    def test_keeper_score_matches_shared_ts(self):
        tool = load_cleanup_tool()
        with open(SHARED_PATH, "r", encoding="utf-8") as f:
            shared_src = f.read()
        self.assertIn("your_files", shared_src)
        self.assertIn("feed", shared_src)
        self.assertIn("data/media/", shared_src)

        s_your = tool.keeper_score("~/workspace/your_files/report.pdf", "report.pdf")
        s_other = tool.keeper_score("~/workspace/tmp/report.pdf", "report.pdf")
        s_feed = tool.keeper_score("~/workspace/feed/report.pdf", "report.pdf")
        self.assertLess(s_your, s_other)
        self.assertLess(s_other, s_feed)

        s_human = tool.keeper_score("~/workspace/tmp/photo.png", "photo.png")
        s_hash = tool.keeper_score("~/workspace/tmp/1234567_abcdef01.png", "1234567_abcdef01.png")
        self.assertLess(s_human, s_hash)


class TestSafetyBoundaries(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="cleanup_safety_")
        self.fake_home = os.path.realpath(self.tmp.name)
        self.ws = os.path.join(self.fake_home, "workspace")
        self.trash = os.path.join(self.fake_home, ".local", "share", "kong-jian-qing-li", "trash")
        os.makedirs(self.ws, exist_ok=True)
        os.makedirs(self.trash, exist_ok=True)

        self.orig_home = os.environ.get("HOME")
        os.environ["HOME"] = self.fake_home
        self.tool = load_cleanup_tool()
        self.ref = (set(), set(), set())

    def tearDown(self):
        if self.orig_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = self.orig_home
        self.tmp.cleanup()

    def test_blocks_protected_dirs_and_pinned_subtrees(self):
        targets = [
            os.path.join(self.ws, "memory", "notes.md"),
            os.path.join(self.ws, "archive", "old.zip"),
            os.path.join(self.ws, "your_files", "keep", "contract.pdf"),
            os.path.join(self.ws, "your_files", "ARCHIVE", "receipt.png"),
            os.path.join(self.fake_home, ".ssh", "id_ed25519"),
            os.path.join(self.ws, "project", ".git", "HEAD"),
            os.path.join(self.ws, "ts-spaces", "other-space", "src", "App.tsx"),
            os.path.join(self.ws, "ts-spaces", "kong-jian-qing-li", "node_modules"),
        ]
        for p in targets:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8") as f:
                f.write("data")
            with self.assertRaises(ValueError, msg=f"Expected protection error for {p}"):
                self.tool.validate_operable(p, from_trash=False, ref=self.ref)

    def test_blocks_credentials_and_db_files(self):
        creds = [
            os.path.join(self.ws, "tmp", ".env"),
            os.path.join(self.ws, "tmp", ".env.production"),
            os.path.join(self.ws, "tmp", "session.json"),
            os.path.join(self.ws, "tmp", "my_api_key.txt"),
            os.path.join(self.ws, "tmp", "app.sqlite"),
            os.path.join(self.ws, "tmp", "private.pem"),
        ]
        for p in creds:
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8") as f:
                f.write("secret")
            with self.assertRaises(ValueError, msg=f"Expected credential block for {p}"):
                self.tool.validate_operable(p, from_trash=False, ref=self.ref)

    def test_blocks_path_traversal_and_symlink_escape(self):
        outside = os.path.join(self.fake_home, "outside.txt")
        with open(outside, "w", encoding="utf-8") as f:
            f.write("outside")
        traversal = os.path.join(self.ws, "..", "outside.txt")
        with self.assertRaises(ValueError):
            self.tool.validate_operable(traversal, from_trash=False, ref=self.ref)

        mem_file = os.path.join(self.ws, "memory", "secret.txt")
        os.makedirs(os.path.dirname(mem_file), exist_ok=True)
        with open(mem_file, "w", encoding="utf-8") as f:
            f.write("remember")
        link_path = os.path.join(self.ws, "tmp", "innocent.tmp")
        os.makedirs(os.path.dirname(link_path), exist_ok=True)
        os.symlink(mem_file, link_path)
        with self.assertRaises(ValueError):
            self.tool.validate_operable(link_path, from_trash=False, ref=self.ref)

        real_dir = os.path.join(self.ws, "memory", "sub")
        os.makedirs(real_dir, exist_ok=True)
        inner = os.path.join(real_dir, "a.tmp")
        with open(inner, "w", encoding="utf-8") as f:
            f.write("x")
        sym_dir = os.path.join(self.ws, "tmp", "symdir")
        os.symlink(real_dir, sym_dir)
        with self.assertRaises(ValueError):
            self.tool.validate_operable(os.path.join(sym_dir, "a.tmp"), from_trash=False, ref=self.ref)

    def test_allows_normal_cache_and_verifies_logical_copy(self):
        src_dir = os.path.join(self.ws, "tmp", "__pycache__")
        os.makedirs(src_dir, exist_ok=True)
        with open(os.path.join(src_dir, "a.pyc"), "wb") as f:
            f.write(b"1234567890")
        with open(os.path.join(src_dir, "b.pyc"), "wb") as f:
            f.write(b"abcdef")

        normalized, _ = self.tool.validate_operable(src_dir, from_trash=False, ref=self.ref)
        self.assertEqual(normalized, src_dir)

        dest_dir = os.path.join(self.trash, "copy_check")
        os.makedirs(dest_dir, exist_ok=True)
        with open(os.path.join(dest_dir, "a.pyc"), "wb") as f:
            f.write(b"1234567890")
        with open(os.path.join(dest_dir, "b.pyc"), "wb") as f:
            f.write(b"abcdef")
        self.tool._verify_copy(src_dir, dest_dir)

        with open(os.path.join(dest_dir, "b.pyc"), "wb") as f:
            f.write(b"short")
        with self.assertRaises(ValueError):
            self.tool._verify_copy(src_dir, dest_dir)

    def test_move_restore_no_overwrite_and_purge_missing(self):
        target = os.path.join(self.ws, "tmp", "old.tmp")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "w", encoding="utf-8") as f:
            f.write("hello world")

        # Move to trash
        mv = self.tool.op_move([{"path": target}])["results"]
        self.assertEqual(len(mv), 1)
        self.assertTrue(mv[0]["ok"], mv[0]["error"])
        trash_path = mv[0]["trashPath"]
        self.assertTrue(os.path.exists(trash_path))
        self.assertFalse(os.path.exists(target))

        # Restore never overwrites: conflict goes to workspace/restored/
        with open(target, "w", encoding="utf-8") as f:
            f.write("new file occupying path")
        rs_conflict = self.tool.op_restore([{"trashPath": trash_path, "originalPath": target}])["results"]
        self.assertTrue(rs_conflict[0]["ok"], rs_conflict[0]["error"])
        restored_path = rs_conflict[0]["restoredPath"]
        self.assertIn(os.path.join("workspace", "restored"), restored_path)
        with open(target, encoding="utf-8") as f:
            self.assertEqual(f.read(), "new file occupying path")
        with open(restored_path, encoding="utf-8") as f:
            self.assertEqual(f.read(), "hello world")
        self.assertFalse(os.path.exists(trash_path))

        # Reconcile listing sees physical trash entries
        mv2 = self.tool.op_move([{"path": restored_path}])["results"]
        self.assertTrue(mv2[0]["ok"], mv2[0]["error"])
        listing = self.tool.op_list_trash()
        self.assertFalse(listing["restricted"])
        self.assertIn(mv2[0]["trashPath"], [e["trashPath"] for e in listing["entries"]])
        trash_path = mv2[0]["trashPath"]

        # Orphan reconcile row (originalPath == trashPath) restores to restored/
        orphan_src = os.path.join(self.ws, "orphan-note.txt")
        with open(orphan_src, "w", encoding="utf-8") as f:
            f.write("orphan")
        mv3 = self.tool.op_move([{"path": orphan_src}])["results"]
        self.assertTrue(mv3[0]["ok"], mv3[0]["error"])
        orphan_trash = mv3[0]["trashPath"]
        rs_orphan = self.tool.op_restore(
            [{"trashPath": orphan_trash, "originalPath": orphan_trash}]
        )["results"]
        self.assertTrue(rs_orphan[0]["ok"], rs_orphan[0]["error"])
        self.assertEqual(
            rs_orphan[0]["restoredPath"],
            os.path.join(self.ws, "restored", "orphan-note.txt"),
        )
        self.assertTrue(os.path.exists(rs_orphan[0]["restoredPath"]))

        # Purge works, then purging again reports 文件已不存在
        pg_ok = self.tool.op_purge([{"trashPath": trash_path}])["results"]
        self.assertTrue(pg_ok[0]["ok"], pg_ok[0]["error"])
        pg = self.tool.op_purge([{"trashPath": trash_path}])["results"]
        self.assertFalse(pg[0]["ok"])
        self.assertIn("文件已不存在", pg[0]["error"])


if __name__ == "__main__":
    unittest.main()
