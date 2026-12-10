# SPDX-License-Identifier: MPL-2.0
"""Queue convergence with real package, preflight and checkpoint fixtures."""

from argparse import Namespace
from contextlib import redirect_stdout
from io import StringIO
import unittest
from unittest.mock import Mock, patch

from scripts import public_demo_artifact as artifact
from scripts import public_demo_preflight as preflight
from scripts import public_demo_requalification as refresh
from scripts import test_public_demo_artifact as fixtures
from scripts import test_public_demo_preflight as preflight_tests
from scripts import test_public_demo_worker_rollout as rollout_tests


class DiscoveryTest(unittest.TestCase):
    def test_visibility_gap_is_bounded_and_does_not_retry_an_ambiguous_checkpoint(self):
        wait = Mock()
        pending = {"hold": refresh.PENDING}
        available = {"id": "42"}
        lookup = Mock(side_effect=[pending, available])
        self.assertEqual(refresh.discover("r", "2", "", lookup, wait), available)
        wait.assert_called_once_with(5)
        wait.reset_mock()
        lookup = Mock(return_value=pending)
        self.assertEqual(refresh.discover("r", "2", "", lookup, wait), pending)
        self.assertEqual((lookup.call_count, wait.call_count), (3, 2))
        ambiguous = {"hold": "Ambiguous receipt"}
        self.assertEqual(refresh.discover("r", "2", "", Mock(return_value=ambiguous), Mock()), ambiguous)


class RequalificationTest(unittest.TestCase):
    def setUp(self):
        make_index = fixtures.version_index

        def pinned_index(*args, **kwargs):
            obj = make_index(*args, **kwargs)
            obj["channels"]["nightly"]["artifact_id"] = "23"
            return obj

        self.enterContext(patch.object(fixtures, "version_index", pinned_index))
        self.enterContext(patch.object(artifact, "ancestor_relation", return_value="first_older"))
        self.original = rollout_tests.WorkerRolloutTest()
        self.original.setUp()
        self.addCleanup(self.original.doCleanups)
        self.new = preflight_tests.PreflightTest()
        with patch.object(fixtures, "OTHER_COMMIT", "c" * 40):
            self.new.setUp()
        self.addCleanup(self.new.doCleanups)
        self.args = Namespace(package=self.original.args.candidate, evidence=self.original.approved.parent,
                              selection=self.original.args.checkpoint_selection, retained=self.new.retained,
                              output=self.new.fixture.root / "requalified", source=fixtures.COMMIT,
                              cd_artifact="23", cd_run="37", package_id="42", evidence_id="43")
        self.select(artifact.read_json(self.new.record)["public"])

    def select(self, public):
        artifact.write_json(self.args.selection, {"schema": preflight.CHECKPOINT_SCHEMA, "mode": "rollout",
                            "id": "71", "run_id": 81, "source": public["source_commit"], "public": public})

    def decide(self, live=None):
        with redirect_stdout(StringIO()):
            return refresh.requalify(self.args, live or self.original.index)[0]

    def test_new_checkpoint_is_qualified_once_for_the_same_package_and_cd_receipt(self):
        self.assertEqual(self.decide(), "requalified")
        proof = artifact.read_json(self.args.output / "promotion-verification.json")
        self.assertEqual(proof["candidate"], artifact.read_json(self.original.approved)["candidate"])
        self.assertEqual(proof["last_good"]["source_commit"], "c" * 40)
        evidence = artifact.read_json(self.args.output / "requalification.json")
        self.assertEqual((evidence["cd_artifact_id"], evidence["cd_run_id"]), ("23", "37"))
        self.assertEqual(evidence["original_preflight_artifact_id"], "43")
        self.assertEqual(preflight.checkpoint_identity(artifact.read_json(self.args.output / "checkpoint.json")),
                         ("71", 81, "c" * 40, artifact.read_json(self.new.record)["public"]["version"]))
        # Follow the replacement receipt through the real prepare/activate boundary.
        job = self.original
        job.args.evidence = self.args.output
        job.args.retained = self.new.retained
        job.args.retained_source = "c" * 40
        job.provider = rollout_tests.Worker(proof, artifact.read_json(self.new.record), job.provider.version,
                                            job.provider.public_files)
        self.assertEqual(job.execute([job.index, job.index])["action"], "promote")
        self.assertEqual(job.provider.activations, [rollout_tests.VERSION])
        intent = artifact.read_json(job.args.checkpoint / "activation-intent.json")
        self.assertEqual(intent["previous"]["source_commit"], "c" * 40)
        self.assertEqual(intent["candidate"]["archive_sha256"],
                         artifact.read_json(self.original.approved)["candidate"]["archive_sha256"])

    def test_unchanged_input_reuses_original_evidence_without_requalification(self):
        artifact.write_json(self.args.selection, self.original.selection)
        self.assertEqual(self.decide(), "unchanged")
        self.assertFalse(self.args.output.exists())

    def test_obsolete_nightly_never_requests_approval_or_requalifies(self):
        self.assertEqual(self.decide(fixtures.version_index("f" * 40, fixtures.OTHER_DIGEST)), "obsolete")
        self.assertFalse(self.args.output.exists())

    def test_wire_identical_current_candidate_is_already_served(self):
        # Use the actual rollout output archive and acknowledged checkpoint.
        self.original.args.checkpoint_selection = self.args.selection.with_name("original-selection.json")
        artifact.write_json(self.original.args.checkpoint_selection, self.original.selection)
        self.original.execute([self.original.index, self.original.index])
        self.args.retained = self.original.args.checkpoint
        self.select(artifact.read_json(self.args.retained / "promotion-record.json")["public"])
        self.assertEqual(self.decide(), "already-served")
        self.assertFalse((self.args.output / "promotion-verification.json").exists())

    def test_replaced_original_preflight_or_cd_artifact_fails_closed(self):
        self.args.cd_artifact = "999"
        with self.assertRaisesRegex(artifact.ArtifactError, "pinned CD"):
            self.decide()
        self.args.cd_artifact = "23"
        original = artifact.read_json(self.original.approved)
        original["candidate"]["archive_sha256"] = "sha256:" + "0" * 64
        artifact.write_json(self.original.approved, original)
        with self.assertRaisesRegex(artifact.ArtifactError, "immutable candidate"):
            self.decide()

    def test_operator_selected_ambiguous_checkpoint_requires_separate_disposition(self):
        selection = artifact.read_json(self.args.selection)
        artifact.write_json(self.args.selection, {**selection, "mode": "recovery"})
        self.assertEqual(self.decide(), "hold")
        self.assertFalse(self.args.output.exists())
