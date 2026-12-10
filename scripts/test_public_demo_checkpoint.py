# SPDX-License-Identifier: MPL-2.0
"""Read-only retained checkpoint discovery boundary."""

import unittest

from scripts import public_demo_preflight as preflight


REPO = "org/repo"
FIRST = "a" * 40
NEXT = "b" * 40


def identity(source):
    return {"source_commit": source, "version": f"public-demo-{source}"}


def run(number, **override):
    return {"id": number, "run_attempt": 1, "workflow_id": 93,
            "path": "org/repo/.github/workflows/public-demo-worker-rollout.yml@main",
            "event": "workflow_run", "head_branch": "main", "status": "completed",
            "conclusion": "success", "repository": {"id": 2}, "head_repository": {"id": 2},
            **override}


def bundle(source, identity, number, **override):
    return {"id": identity, "name": f"public-demo-last-good-{source}", "expired": False,
            "workflow_run": {"id": number, "head_branch": "main",
                             "repository_id": 2, "head_repository_id": 2}, **override}


class CheckpointDiscoveryTest(unittest.TestCase):
    def setUp(self):
        self.artifacts = []
        self.runs = {}
        self.approved_runs = set()
        self.seed_result = {"id": "11", "run_id": 40, "source": FIRST}
        self.seed_calls = []
        self.api_calls = []

    def github(self, path, paginate=False):
        self.api_calls.append(path)
        if "/artifacts?" in path:
            self.assertTrue(paginate)
            name = path.split("name=", 1)[1].split("&", 1)[0]
            return [{"artifacts": [item]} for item in self.artifacts if item["name"] == name]
        if path == f"repos/{REPO}/actions/workflows/public-demo-worker-rollout.yml":
            return {"id": 93}
        number = int(path.split("/runs/", 1)[1].split("/", 1)[0])
        if path.endswith("/attempts/1"):
            return self.runs[number]
        if path.endswith("/approvals"):
            return [{"state": "approved", "environments": [{"name": "public-demo"}]}] if number in self.approved_runs else []
        self.fail(f"Unexpected GitHub request: {path}")

    def seed(self, identifier, repository, repository_id):
        self.seed_calls.append((identifier, repository, repository_id))
        return self.seed_result

    def resolve(self, source, after=None):
        observations = iter([identity(source), identity(after or source)])
        return preflight.discover_checkpoint(REPO, "2", "11", lambda: next(observations),
                                             self.github, self.seed)

    def test_bootstrap_requires_the_initial_seed_for_the_current_public_source(self):
        selected = self.resolve(FIRST)
        self.assertEqual(preflight.checkpoint_identity(selected), ("11", 40, FIRST, identity(FIRST)["version"]))
        self.assertEqual(selected["mode"], "bootstrap")
        self.assertIn("no retained approved checkpoint", self.resolve(NEXT)["hold"])

    def test_routine_promotion_advances_without_reading_or_updating_seed(self):
        self.artifacts.extend([bundle(FIRST, 21, 51), bundle(NEXT, 22, 52)])
        self.runs = {51: run(51), 52: run(52)}
        self.approved_runs = {51, 52}
        selected = self.resolve(NEXT)
        self.assertEqual(preflight.checkpoint_identity(selected), ("22", 52, NEXT, identity(NEXT)["version"]))
        self.assertEqual(selected["mode"], "rollout")
        self.assertEqual(self.seed_calls, [])
        self.assertIn(f"repos/{REPO}/actions/runs/52/attempts/1", self.api_calls)

    def test_rollback_uses_last_good_for_served_source_instead_of_newest_run(self):
        self.artifacts.extend([bundle(FIRST, 21, 51), bundle(NEXT, 22, 52)])
        self.runs = {51: run(51), 52: run(52, conclusion="failure")}
        self.approved_runs = {51, 52}
        self.assertEqual(self.resolve(FIRST)["id"], "21")
        self.assertEqual(self.seed_calls, [])
        self.assertIn("no retained approved checkpoint", self.resolve(NEXT)["hold"])

    def test_partial_producer_is_held_until_approved_attempt_finishes(self):
        self.artifacts = [bundle(NEXT, 22, 52)]
        self.runs = {52: run(52, status="in_progress", conclusion=None)}
        self.approved_runs = {52}
        self.assertIn("no retained approved checkpoint", self.resolve(NEXT)["hold"])
        self.runs[52] = run(52)
        self.assertEqual(self.resolve(NEXT)["id"], "22")

    def test_unapproved_wrong_workflow_and_expired_checkpoints_do_not_advance(self):
        self.artifacts = [bundle(NEXT, 21, 51), bundle(NEXT, 22, 52),
                          bundle(NEXT, 23, 53, expired=True), bundle(
                              NEXT, 24, 54, workflow_run={
                                  "id": 54, "head_branch": "main", "repository_id": 2, "head_repository_id": 9})]
        self.runs = {51: run(51), 52: run(52, workflow_id=94)}
        self.approved_runs = {52, 53, 54}
        self.assertIn("no retained approved checkpoint", self.resolve(NEXT)["hold"])
        self.assertNotIn(f"repos/{REPO}/actions/runs/53/attempts/1", self.api_calls)
        self.assertNotIn(f"repos/{REPO}/actions/runs/54/attempts/1", self.api_calls)

    def test_split_public_stamps_hold_without_selecting_a_checkpoint(self):
        outcome = preflight.discover_checkpoint(REPO, "2", "11", lambda: None, self.github, self.seed)
        self.assertIn("stamps disagree", outcome["hold"])
        self.assertEqual(self.api_calls, [])
        self.assertEqual(self.seed_calls, [])

    def test_conflicting_approved_checkpoints_and_public_transition_hold(self):
        self.artifacts = [bundle(NEXT, 21, 51), bundle(NEXT, 22, 52)]
        self.runs = {51: run(51), 52: run(52)}
        self.approved_runs = {51, 52}
        self.assertIn("Multiple approved checkpoints", self.resolve(NEXT)["hold"])
        self.assertEqual(self.seed_calls, [])
        self.artifacts.pop()
        self.assertIn("public demo changed", self.resolve(NEXT, after=FIRST)["hold"])
