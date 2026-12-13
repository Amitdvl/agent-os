"""Independent public-CLI handoff contracts; only disposable local Git state."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sqlite3
import sys
import tempfile
import unittest

CLI = Path(os.environ.get("WORKER_HANDOFF_CLI", Path(__file__).resolve().with_name("worker.py"))).resolve()
LEGACY = Path(os.environ["WORKER_HANDOFF_LEGACY_CLI"]).resolve() if os.environ.get("WORKER_HANDOFF_LEGACY_CLI") else None
INPUTS = (CLI, CLI.with_name("worker_slots.py"), Path(__file__).resolve()) + (
    (LEGACY, LEGACY.with_name("worker_slots.py")) if LEGACY else ())


class HandoffContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source_before = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in INPUTS}

    @classmethod
    def tearDownClass(cls):
        after = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in INPUTS}
        if after != cls.source_before:
            raise AssertionError("Workflow source changed during the suite; results are not reusable")

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="workflow-handoff-qa-")
        self.sandbox = Path(self.temp.name).resolve()
        self.repo = self.sandbox / "repo"
        self.repo.mkdir()
        self.evidence_dir = self.sandbox / "evidence"
        self.evidence_dir.mkdir()
        self.environment = os.environ.copy()
        for key in ("PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONINSPECT"):
            self.environment.pop(key, None)
        config = self.sandbox / "empty-global.gitconfig"
        config.write_text("", encoding="utf-8")
        self.environment.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=str(config),
                                GIT_TERMINAL_PROMPT="0", PYTHONUTF8="1")
        self.git("init", "-q", "--initial-branch=main")
        (self.repo / "src").mkdir()
        (self.repo / "src/owned.txt").write_text("baseline\n", encoding="utf-8", newline="\n")
        (self.repo / "src/other.txt").write_text("other\n", encoding="utf-8", newline="\n")
        self.git("add", ".")
        self.commit("baseline")
        self.base = self.git("rev-parse", "HEAD")
        self.sequence = 0

    def tearDown(self):
        # TemporaryDirectory owns this exact target. Never delete a computed repo parent.
        self.assertEqual(self.sandbox.parent, Path(tempfile.gettempdir()).resolve())
        self.assertTrue(self.sandbox.name.startswith("workflow-handoff-qa-"))
        self.assertFalse(self.sandbox.is_symlink())
        self.temp.cleanup()

    def git(self, *args, cwd=None):
        result = subprocess.run(["git", *args], cwd=cwd or self.repo, env=self.environment,
                                capture_output=True, text=True, encoding="utf-8", timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        return result.stdout.strip()

    def commit(self, message, cwd=None):
        return self.git("-c", "user.name=Independent QA",
                        "-c", "user.email=qa@invalid.example", "commit", "-qm", message, cwd=cwd)

    def cli(self, *args, expected=0, cwd=None):
        result = subprocess.run([sys.executable, "-B", str(CLI), *map(str, args)],
                                cwd=cwd or self.repo, env=self.environment, capture_output=True,
                                text=True, encoding="utf-8", timeout=25)
        self.assertEqual(result.returncode, expected, result.stderr + result.stdout)
        if result.stdout.strip():
            try:
                return json.loads(result.stdout)
            except json.JSONDecodeError:
                return result.stderr + result.stdout
        return result.stderr

    def action(self, action, key="sample", *args, actor="author", expected=0, cwd=None):
        return self.cli(action, key, "--by", actor, "--note", "Independent contract check",
                        *args, expected=expected, cwd=cwd)

    def proof(self, text="independent successful evidence"):
        self.sequence += 1
        path = self.evidence_dir / ("proof-" + str(self.sequence) + ".txt")
        path.write_text(text, encoding="utf-8")
        return path

    def edit(self, relative="src/owned.txt", text="changed\n"):
        (self.repo / relative).write_text(text, encoding="utf-8", newline="\n")
        self.git("add", relative)
        self.commit("independent changed source")

    def frozen(self, kind="code", extra=None):
        args = ["--kind", kind, "--paths", "src/owned.txt"]
        if extra:
            args += ["--extra", extra]
        self.action("open", "sample", *args)
        self.edit()
        return self.action("freeze")

    def record(self, gate, *, exit_code=0, file=None, expected=None):
        return self.action("record", "sample", "--gate", gate, "--file", file or self.proof(),
                           "--exit", str(exit_code),
                           expected=exit_code if expected is None else expected)

    def checked(self):
        self.frozen()
        self.record("focused")
        self.record("consumer")

    def reviewed(self):
        self.checked()
        self.action("request", "sample", "--peer", "peer")
        note = self.proof("Independent peer inspected the actual source and evidence")
        self.cli("review", "sample", "pass", "--by", "peer", "--note", "Independent approval",
                 "--file", note)
        return note

    def peer_checkout(self):
        peer = self.sandbox / "peer"
        self.git("worktree", "add", "-q", "-b", "qa-peer", str(peer), self.base)
        return peer

    def pending_verification(self, key="verification", *, owner="author", ref=None):
        return self.action("carry", key, "--owner", owner, "--ref", ref or self.git("rev-parse", "HEAD"),
                           actor=owner)

    def release(self, *, other="verification", actor="author", expected=0, cwd=None):
        return self.action("release-claim", "sample", "--other", other, actor=actor,
                           expected=expected, cwd=cwd)

    def assert_refused_without_mutation(self, call, key="sample"):
        before = self.cli("show", key)
        history = self.cli("history", key)
        result = call()
        self.assertEqual(self.cli("show", key), before)
        self.assertEqual(self.cli("history", key), history)
        return result

    def corrupt_disposable_record(self, key, mutate):
        # Deliberately malformed persisted data in this test's disposable repo.
        # Every production operation still goes through the public CLI.
        path = (self.repo / ".git/worker-flow/work.sqlite").resolve()
        self.assertTrue(path.is_relative_to(self.sandbox))
        self.assertEqual(path.parent.parent, self.repo / ".git")
        row = self.cli("show", key)
        mutate(row)
        db = sqlite3.connect(path)
        try:
            with db:
                db.execute("UPDATE work SET body=? WHERE id=?", (json.dumps(row), key))
        finally:
            db.close()

    def directory_frozen(self):
        directory = self.repo / "owned"
        directory.mkdir()
        (directory / "before.txt").write_bytes(b"initial\n")
        self.git("add", ".")
        self.commit("directory baseline")
        self.action("open", "sample", "--kind", "input", "--paths", "owned/")
        (directory / "before.txt").write_bytes(b"frozen\n")
        self.git("add", ".")
        self.commit("directory change")
        self.action("freeze")
        self.pending_verification()
        return directory

    def simultaneous(self, commands):
        processes = []
        try:
            for cwd, args in commands:
                processes.append(subprocess.Popen([sys.executable, "-B", str(CLI), *args],
                    cwd=cwd, env=self.environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    text=True, encoding="utf-8"))
            outputs = [p.communicate(timeout=25) for p in processes]
            return [(p.returncode, out, err) for p, (out, err) in zip(processes, outputs)]
        finally:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)

    def test_release_allows_unrelated_head_advance_and_preserves_open_verification(self):
        self.frozen(kind="input")
        self.record("focused")
        before = self.cli("show", "sample")
        self.pending_verification(ref=before["head"])
        self.edit("src/other.txt", "later unrelated source\n")
        self.assertNotEqual(self.git("rev-parse", "HEAD"), before["head"])
        released = self.release()
        self.assertEqual((released["status"], released["next"]), ("verification", "author"))
        after = self.cli("show", "sample")
        for field in ("owner", "root", "base", "head", "paths", "kinds", "required", "proofs"):
            self.assertEqual(after[field], before[field])
        self.assertEqual(set(released["missing"]), set(before["required"]) - before["proofs"].keys())
        self.assertNotIn("accepted", {row["status"] for row in self.cli("list", "--all")})
        pending = self.cli("show", "verification")
        self.assertEqual((pending["status"], pending["reference"], pending["paths"], pending["proofs"]),
                         ("verification-reminder", before["head"], [], {}))
        self.assertEqual(set(pending["verification_missing"]), set(released["missing"]))
        self.assertEqual(self.cli("history", "sample")[-1]["action"], "release-claim")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))
        self.assert_refused_without_mutation(lambda: self.record("consumer", expected=2))
        self.assert_refused_without_mutation(lambda: self.action("submit", expected=2))

    def test_lead_owned_frozen_item_releases_without_terminal_self_acceptance(self):
        self.action("open", "sample", "--kind", "input", "--paths", "src/owned.txt", actor="lead")
        self.edit()
        self.action("freeze", actor="lead")
        self.pending_verification(owner="lead")
        self.assert_refused_without_mutation(
            lambda: self.action("supersede", "sample", "--other", "verification", actor="lead", expected=2))
        result = self.release(actor="lead")
        self.assertEqual((result["status"], result["missing"]), ("verification", ["browser", "consumer", "fault", "focused"]))
        self.assertEqual(self.cli("show", "verification")["proofs"], {})
        self.assert_refused_without_mutation(
            lambda: self.action("accept", "sample", "--file", self.proof(), actor="lead", expected=2))

    def test_ordinary_frozen_claim_blocks_successor_until_explicit_release(self):
        self.frozen()
        self.pending_verification()
        peer = self.peer_checkout()
        args = ("open", "successor", "--kind", "code", "--paths", "src/owned.txt")
        self.action(*args, actor="other", cwd=peer, expected=2)
        self.release()
        self.action(*args, actor="other", cwd=peer)
        self.assertEqual(self.cli("show", "sample")["status"], "verification")
        self.assertEqual(self.cli("show", "successor")["status"], "working")

    def test_release_refuses_wrong_owner_and_invalid_successor_identity(self):
        self.frozen()
        head = self.cli("show", "sample")["head"]
        self.pending_verification()
        self.pending_verification("wrong-owner", owner="other")
        self.pending_verification("wrong-ref", ref=self.base)
        for other, actor in (("verification", "stranger"), ("missing", "author"),
                             ("sample", "author"), ("wrong-owner", "author"), ("wrong-ref", "author")):
            with self.subTest(other=other, actor=actor):
                self.assert_refused_without_mutation(
                    lambda: self.release(other=other, actor=actor, expected=2))
        self.assertEqual(self.cli("show", "verification")["reference"], head)

    def test_release_requires_frozen_state(self):
        self.action("open", "sample", "--kind", "code", "--paths", "src/owned.txt")
        self.pending_verification()
        for transition in (None, "block"):
            if transition:
                self.action(transition)
            self.assert_refused_without_mutation(lambda: self.release(expected=2))

    def test_release_refuses_dirty_untracked_or_changed_frozen_scope(self):
        self.frozen()
        self.pending_verification()
        (self.repo / "src/owned.txt").write_bytes(b"dirty\n")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))
        self.git("restore", "src/owned.txt")
        stray = self.repo / "stray.txt"
        stray.write_bytes(b"untracked\n")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))
        stray.unlink()
        self.edit(text="changed after frozen source\n")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))

    def test_release_refuses_directory_addition_after_snapshot(self):
        folder = self.directory_frozen()
        (folder / "later.txt").write_bytes(b"later member\n")
        self.git("add", "."); self.commit("later addition")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))

    def test_release_refuses_directory_deletion_after_snapshot(self):
        folder = self.directory_frozen()
        (folder / "before.txt").unlink()
        self.git("add", "-u"); self.commit("later deletion")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))

    def test_release_refuses_file_created_at_claimed_directory_root(self):
        self.action("open", "sample", "--kind", "code", "--paths", "src/owned.txt", "future/")
        self.edit()
        self.action("freeze")
        self.pending_verification()
        (self.repo / "future").write_bytes(b"file at the directory boundary\n")
        self.git("add", "future"); self.commit("directory boundary changed")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))

    def test_release_refuses_changed_existing_evidence(self):
        self.frozen()
        proof = self.proof()
        self.record("focused", file=proof)
        self.pending_verification()
        proof.write_text("changed after recording", encoding="utf-8")
        self.assert_refused_without_mutation(lambda: self.release(expected=2))

    def test_release_preserves_existing_review_metadata_without_acceptance(self):
        self.frozen()
        self.record("focused")
        proof = self.proof("Independent review retained at this frozen snapshot")
        review = {"by": "peer", "file": str(proof),
                  "sha256": hashlib.sha256(proof.read_bytes()).hexdigest(),
                  "head": self.cli("show", "sample")["head"]}
        # A retained historical review is deliberately populated in this fixture.
        self.corrupt_disposable_record("sample", lambda row: row.update(review=review))
        self.pending_verification()
        before = self.cli("show", "sample")
        history = self.cli("history", "sample")
        self.release()
        after = self.cli("show", "sample")
        self.assertEqual(after["review"], before["review"])
        self.assertEqual(after["proofs"], before["proofs"])
        self.assertEqual(after["required"], before["required"])
        self.assertEqual(self.cli("history", "sample")[:-1], history)
        self.assertEqual(after["status"], "verification")

    def test_release_refuses_claimed_or_proof_bearing_pending_successor(self):
        self.frozen()
        self.pending_verification()
        original = self.cli("show", "verification")
        for field, value in (("paths", ["src/other.txt"]), ("proofs", {"focused": {"exit": 0}})):
            self.corrupt_disposable_record("verification", lambda row: row.update({field: value}))
            self.assert_refused_without_mutation(lambda: self.release(expected=2))
            self.corrupt_disposable_record("verification", lambda row: row.update(original))
        peer = self.peer_checkout()
        self.action("open", "claimed", "--kind", "code", "--paths", "src/other.txt", cwd=peer)
        self.assert_refused_without_mutation(lambda: self.release(other="claimed", expected=2))

    def test_one_verification_successor_cannot_be_reused_for_another_frozen_item(self):
        self.frozen()
        self.pending_verification()
        self.release()
        self.action("open", "second", "--kind", "code", "--base", self.base, "--paths", "src/owned.txt")
        self.action("freeze", "second")
        self.assertEqual(self.cli("show", "sample")["head"], self.cli("show", "second")["head"])
        self.assert_refused_without_mutation(
            lambda: self.action("release-claim", "second", "--other", "verification", expected=2), key="second")

    def test_malformed_release_proof_keeps_original_claim_conservative(self):
        self.frozen()
        self.pending_verification()
        peer = self.peer_checkout()
        self.corrupt_disposable_record("sample",
            lambda row: row.update(status="verification", claim_release={}))
        self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt",
                    actor="other", cwd=peer, expected=2)
        self.assert_refused_without_mutation(lambda: self.action("reopen", expected=2))

    def test_corrupted_successor_link_restores_conservative_claim_without_mutation(self):
        self.frozen()
        self.pending_verification()
        self.release()
        peer = self.peer_checkout()
        self.corrupt_disposable_record("verification", lambda row: row.update(verification_for="different-source"))
        self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt",
                    actor="other", cwd=peer, expected=2)
        self.assert_refused_without_mutation(lambda: self.action("reopen", expected=2))

    def test_linked_pending_verification_cannot_be_adopted_as_a_source_writer(self):
        self.frozen()
        self.pending_verification()
        self.release()
        self.assert_refused_without_mutation(
            lambda: self.action("open", "verification", "--kind", "code", "--paths", "src/other.txt", expected=2),
            key="verification")

    def test_verification_reminder_annotation_preserves_link_without_gate_credit(self):
        self.frozen()
        self.pending_verification()
        self.release()
        before = self.cli("show", "verification")
        proof = self.proof("Actual receiving still open")
        result = self.action("annotate", "verification", "--file", proof, "--next", "peer")
        self.assertEqual((result["status"], result["next"]), ("verification-reminder", "peer"))
        after = self.cli("show", "verification")
        for field in ("owner", "reference", "paths", "proofs", "required", "verification_for", "verification_missing"):
            self.assertEqual(after[field], before[field])
        self.assertEqual(after["updates"][-1]["files"][0]["sha256"], hashlib.sha256(proof.read_bytes()).hexdigest())
        peer = self.peer_checkout()
        self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt", actor="other", cwd=peer)

    @unittest.skipUnless(LEGACY, "Set WORKER_HANDOFF_LEGACY_CLI to the immutable predecessor controller")
    def test_legacy_controller_refuses_linked_reminder_open_and_annotation(self):
        self.frozen()
        self.pending_verification()
        self.release()
        proof = self.proof("Legacy annotation must refuse")
        for args in [
            ["open", "verification", "--by", "author", "--kind", "code", "--paths", "src/other.txt", "--note", "Old controller"],
            ["annotate", "verification", "--by", "author", "--file", str(proof), "--note", "Old controller"],
        ]:
            before = self.cli("show", "verification")
            history = self.cli("history", "verification")
            result = subprocess.run([sys.executable, "-B", str(LEGACY), *args], cwd=self.repo,
                env=self.environment, capture_output=True, text=True, encoding="utf-8", timeout=25)
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertEqual(self.cli("show", "verification"), before)
            self.assertEqual(self.cli("history", "verification"), history)
        peer = self.peer_checkout()
        self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt", actor="other", cwd=peer)

    def test_verification_state_has_no_edit_or_gate_credit_bypass(self):
        self.frozen()
        self.record("focused")
        self.pending_verification()
        self.release()
        proof = self.proof()
        operations = [
            lambda: self.action("block", expected=2),
            lambda: self.action("resume", expected=2),
            lambda: self.action("claim", "sample", "--paths", "src/other.txt", expected=2),
            lambda: self.action("freeze", expected=2),
            lambda: self.record("consumer", expected=2),
            lambda: self.action("request", "sample", "--peer", "peer", expected=2),
            lambda: self.cli("review", "sample", "return", "--by", "peer", "--note", "Old peer request", expected=2),
            lambda: self.action("open", "sample", "--kind", "code", "--paths", "src/owned.txt", expected=2),
            lambda: self.action("submit", expected=2),
            lambda: self.action("integrate", "sample", "--commit", self.git("rev-parse", "HEAD"), actor="lead", expected=2),
            lambda: self.action("accept", "sample", "--file", proof, actor="author", expected=2),
        ]
        for operation in operations:
            self.assert_refused_without_mutation(operation)

    def test_failed_reopen_preserves_release_then_success_reacquires_and_invalidates_proofs(self):
        self.frozen()
        self.record("focused")
        self.pending_verification()
        self.release()
        peer = self.peer_checkout()
        self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt", actor="other", cwd=peer)
        self.assert_refused_without_mutation(lambda: self.action("reopen", expected=2))
        self.action("reject", "successor", actor="lead", cwd=peer)
        self.assertEqual(self.action("reopen")["status"], "working")
        reopened = self.cli("show", "sample")
        self.assertEqual(reopened["proofs"], {})
        self.assertNotIn("review", reopened)
        self.action("open", "blocked-next", "--kind", "code", "--paths", "src/owned.txt",
                    actor="other", cwd=peer, expected=2)
        history = self.cli("history", "sample")
        self.assertEqual([row["action"] for row in history].count("release-claim"), 1)
        self.assertEqual(history[-1]["action"], "reopen")

    def test_later_shared_source_changes_do_not_resurrect_released_claim(self):
        self.frozen()
        self.pending_verification()
        self.release()
        self.action("open", "successor", "--kind", "code", "--base", "HEAD", "--paths", "src/owned.txt", actor="other")
        self.edit(text="legitimate successor implementation\n")
        self.action("freeze", "successor", actor="other")
        self.action("reject", "successor", actor="lead")
        self.action("open", "third", "--kind", "code", "--paths", "src/owned.txt", actor="third")
        self.assert_refused_without_mutation(lambda: self.action("reopen", expected=2))
        self.assertEqual(self.cli("show", "sample")["status"], "verification")

    def test_release_from_other_checkout_is_refused(self):
        self.frozen()
        self.pending_verification()
        peer = self.peer_checkout()
        self.assert_refused_without_mutation(lambda: self.release(cwd=peer, expected=2))

    def test_concurrent_duplicate_release_has_one_effect(self):
        self.frozen(); self.pending_verification()
        args = ["release-claim", "sample", "--other", "verification", "--by", "author", "--note", "Concurrent release"]
        results = self.simultaneous([(self.repo, args), (self.repo, args)])
        self.assertEqual(sorted(result[0] for result in results), [0, 2], results)
        self.assertEqual(self.cli("show", "sample")["status"], "verification")
        self.assertEqual([row["action"] for row in self.cli("history", "sample")].count("release-claim"), 1)

    def test_concurrent_release_and_successor_claim_are_transactional(self):
        self.frozen(); self.pending_verification()
        peer = self.peer_checkout()
        release = ["release-claim", "sample", "--other", "verification", "--by", "author", "--note", "Concurrent release"]
        claim = ["open", "successor", "--by", "other", "--kind", "code", "--paths", "src/owned.txt", "--note", "Concurrent claim"]
        results = self.simultaneous([(self.repo, release), (peer, claim)])
        self.assertEqual(results[0][0], 0, results)
        self.assertIn(results[1][0], (0, 2), results)
        if results[1][0] == 2:
            self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt", actor="other", cwd=peer)
        self.assert_refused_without_mutation(lambda: self.action("reopen", expected=2))
        self.assertEqual(self.cli("show", "successor")["status"], "working")

    def test_concurrent_reopen_and_successor_claim_have_exactly_one_owner(self):
        self.frozen(); self.pending_verification(); self.release()
        peer = self.peer_checkout()
        reopen = ["reopen", "sample", "--by", "author", "--note", "Concurrent reacquisition"]
        claim = ["open", "successor", "--by", "other", "--kind", "code", "--paths", "src/owned.txt", "--note", "Concurrent claim"]
        results = self.simultaneous([(self.repo, reopen), (peer, claim)])
        self.assertEqual(sorted(result[0] for result in results), [0, 2], results)
        self.assertEqual(self.cli("show", "sample")["status"], "working" if results[0][0] == 0 else "verification")
        self.action("open", "third", "--kind", "code", "--paths", "src/owned.txt", actor="third", cwd=peer, expected=2)

    def test_required_gates_are_the_complete_kind_union(self):
        rules = self.cli("rules")
        self.assertEqual(set(rules["economy"]), {"browser", "restart", "replay", "rollback"})
        row = self.action("open", "sample", "--kind", "render,persistence,economy",
                          "--extra", "syntax", "--paths", "src/owned.txt")
        self.assertEqual(set(row["missing"]), {
            "focused", "consumer", "browser", "reference", "restart", "replay", "rollback", "syntax"})

    def test_cross_worktree_directory_and_case_claim_collision(self):
        peer = self.peer_checkout()
        self.action("open", "first", "--kind", "code", "--paths", "src/")
        denied = self.action("open", "second", "--kind", "code", "--paths", "SRC/owned.txt",
                             actor="other", cwd=peer, expected=2)
        self.assertIn("Ownership conflict", denied)
        self.action("open", "other", "--kind", "code", "--paths", "assets/",
                    actor="other", cwd=peer)
        self.assertEqual({x["id"] for x in self.cli("list")}, {"first", "other"})

    def test_concurrent_claim_has_exactly_one_success(self):
        peer = self.peer_checkout()
        commands = [(self.repo, "alpha"), (peer, "beta")]
        processes = []
        try:
            for cwd, actor in commands:
                args = ["open", actor, "--by", actor, "--kind", "code", "--paths",
                        "src/owned.txt", "--note", "Concurrent independent claim"]
                processes.append(subprocess.Popen([sys.executable, "-B", str(CLI), *args],
                    cwd=cwd, env=self.environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    text=True, encoding="utf-8"))
            outputs = [p.communicate(timeout=25) for p in processes]
            self.assertEqual(sorted(p.returncode for p in processes), [0, 2])
            loser = next(output for p, output in zip(processes, outputs) if p.returncode == 2)
            self.assertIn("Ownership conflict", loser[1])
            self.assertEqual(len(self.cli("list")), 1)
        finally:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)

    def test_dirty_and_untracked_source_cannot_freeze(self):
        self.action("open", "sample", "--kind", "code", "--paths", "src/owned.txt")
        (self.repo / "src/owned.txt").write_text("dirty", encoding="utf-8")
        self.assertIn("clean", self.action("freeze", expected=2))
        self.git("add", "src/owned.txt")
        self.commit("source")
        stray = self.repo / "untracked.txt"
        stray.write_text("untracked", encoding="utf-8")
        self.assertIn("clean", self.action("freeze", expected=2))
        stray.unlink()
        self.assertEqual(self.action("freeze")["status"], "frozen")

    def test_unclaimed_change_requires_explicit_ownership(self):
        self.action("open", "sample", "--kind", "code", "--paths", "src/owned.txt")
        self.edit("src/other.txt")
        self.assertIn("Unclaimed", self.action("freeze", expected=2))
        self.action("claim", "sample", "--paths", "src/other.txt")
        self.assertEqual(self.action("freeze")["status"], "frozen")

    def test_real_trailing_whitespace_is_refused_without_gate_credit(self):
        self.action("open", "sample", "--kind", "code", "--paths", "src/owned.txt")
        self.edit(text="actual trailing space \n")
        self.assertIn("trailing whitespace", self.action("freeze", expected=2))
        row = self.cli("show", "sample")
        self.assertEqual((row["status"], row["proofs"]), ("working", {}))

    def test_failed_result_preserves_exit_and_removes_prior_credit(self):
        self.checked()
        self.record("focused", exit_code=17)
        row = self.cli("show", "sample")
        self.assertEqual(row["last_result"]["exit"], 17)
        self.assertNotIn("focused", row["proofs"])
        self.assertIn("consumer", row["proofs"])
        self.assertIn("outstanding", self.action("request", "sample", "--peer", "peer", expected=2))

    def test_changed_head_requires_refreeze_and_clears_credit(self):
        self.checked()
        self.edit(text="new revision\n")
        self.assertIn("freeze", self.record("focused", expected=2))
        row = self.action("freeze")
        self.assertEqual(set(row["missing"]), {"focused", "consumer"})
        self.assertEqual(self.cli("show", "sample")["proofs"], {})

    def test_review_is_independent_assigned_and_return_invalidates_checks(self):
        self.checked()
        self.assertIn("different", self.action("request", "sample", "--peer", "author", expected=2))
        self.action("request", "sample", "--peer", "peer")
        for actor in ("author", "stranger"):
            self.assertIn("reviewer", self.cli("review", "sample", "pass", "--by", actor,
                "--note", "Cannot self approve", "--file", self.proof(), expected=2))
        result = self.cli("review", "sample", "return", "--by", "peer",
                          "--note", "Concrete source correction required")
        self.assertEqual((result["status"], result["next"]), ("working", "author"))
        self.assertEqual(self.cli("show", "sample")["proofs"], {})
        self.action("freeze")
        self.assertIn("outstanding", self.action("request", "sample", "--peer", "peer", expected=2))

    def test_reopen_withdraws_review_and_old_peer_cannot_approve(self):
        self.reviewed()
        self.assertEqual(self.action("reopen")["status"], "working")
        row = self.cli("show", "sample")
        self.assertNotIn("review", row)
        self.assertEqual(row["proofs"], {})
        self.assertIn("reviewer", self.cli("review", "sample", "pass", "--by", "peer",
            "--note", "Old request", "--file", self.proof(), expected=2))

    def test_changed_check_evidence_blocks_submission(self):
        self.reviewed()
        row = self.cli("show", "sample")
        Path(row["proofs"]["focused"]["file"]).write_text("changed after review", encoding="utf-8")
        self.assertIn("Evidence changed", self.action("submit", expected=2))
        self.assertEqual(self.cli("show", "sample")["status"], "reviewed")

    def test_changed_peer_evidence_blocks_submission(self):
        note = self.reviewed()
        note.write_text("changed approval", encoding="utf-8")
        self.assertIn("Review changed", self.action("submit", expected=2))

    def test_lifecycle_outstanding_visibility_and_terminal_refusal(self):
        self.reviewed()
        result = self.action("submit")
        self.assertEqual((result["status"], result["next"]), ("submitted", "lead"))
        self.assertEqual([r["id"] for r in self.cli("list", "--next", "lead")], ["sample"])
        peer = self.peer_checkout()
        self.action("open", "successor", "--kind", "code", "--paths", "src/owned.txt",
                    actor="other", cwd=peer)
        head = self.git("rev-parse", "HEAD")
        self.action("integrate", "sample", "--commit", head, expected=2)
        self.action("integrate", "sample", "--commit", head, actor="lead")
        self.action("accept", "sample", "--file", self.proof("Independent combined acceptance"),
                    actor="lead")
        self.assertNotIn("sample", {r["id"] for r in self.cli("list")})
        self.assertIn("sample", {r["id"] for r in self.cli("list", "--all")})
        self.assertIn("Closed", self.action("resume", expected=2))
        self.assertEqual(self.cli("history", "sample")[-1]["action"], "accept")

    def test_pending_backlog_is_visible_but_grants_no_gate_or_write_credit(self):
        self.action("carry", "legacy", "--owner", "author", "--ref", self.base, actor="rollout")
        row = self.cli("show", "legacy")
        self.assertEqual((row["status"], row["paths"], row["proofs"]), ("pending", [], {}))
        self.assertEqual([r["id"] for r in self.cli("list", "--next", "author")], ["legacy"])
        self.assertIn("Duplicate", self.action("open", "legacy", "--kind", "code",
                    "--paths", "src/owned.txt", actor="stranger", expected=2))
        self.action("open", "legacy", "--kind", "code", "--paths", "src/owned.txt")
        self.assertEqual(self.cli("show", "legacy")["status"], "working")

    def test_unsafe_paths_and_blank_notes_do_not_create_claims(self):
        for index, path in enumerate(("../escape", ".git/config", "src/*", "C:/outside")):
            self.action("open", "invalid-" + str(index), "--kind", "code", "--paths",
                        path, expected=2)
        self.cli("open", "blank", "--by", "author", "--kind", "code", "--paths",
                 "src/owned.txt", "--note", " ", expected=2)
        self.assertEqual(self.cli("list"), [])

    def test_reject_and_supersede_remain_visible_in_history(self):
        self.action("open", "old", "--kind", "code", "--paths", "src/owned.txt")
        self.action("open", "replacement", "--kind", "code", "--paths", "src/other.txt")
        self.action("supersede", "old", "--other", "replacement", actor="lead")
        self.assertEqual(self.cli("show", "old")["replacement"], "replacement")
        self.action("reject", "replacement", actor="lead")
        self.assertEqual(self.cli("list"), [])
        self.assertEqual(len(self.cli("list", "--all")), 2)
        self.assertEqual(self.cli("history", "old")[-1]["action"], "supersede")


if __name__ == "__main__":
    unittest.main(verbosity=2)
