#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Regression checks for the standalone landing page."""

from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
import unittest

from scripts import release


class InstallCommandParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.copy_targets = []
        self.command_parts = []
        self.command_depth = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "button" and attrs.get("aria-label") == "Copy install command":
            self.copy_targets.append(attrs.get("data-copy"))
        if self.command_depth:
            self.command_depth += 1
        elif attrs.get("id") == "install-cmd":
            self.command_depth = 1

    def handle_endtag(self, tag):
        if self.command_depth:
            self.command_depth -= 1

    def handle_data(self, data):
        if self.command_depth:
            self.command_parts.append(data)


class PreviewMetadataParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.metadata = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta":
            key = attrs.get("property", attrs.get("name", ""))
            self.metadata[key] = attrs.get("content", "")


class LandingPageTests(unittest.TestCase):
    def test_diagonal_link_arrows_cannot_fall_back_to_emoji(self):
        root = Path(__file__).resolve().parent.parent
        for source in ("landing/index.html", "docs/design-system/index.html"):
            page = (root / source).read_text(encoding="utf-8")
            self.assertNotIn("↗", page, source)
            self.assertIn('class="arrow-up-right"', page, source)

    def test_copy_target_contains_a_runnable_command_without_the_prompt(self):
        page = Path(__file__).resolve().parent.parent / "landing" / "index.html"
        parser = InstallCommandParser()
        parser.feed(page.read_text(encoding="utf-8"))
        self.assertEqual(parser.copy_targets, ["install-cmd"])
        self.assertEqual(
            "".join(parser.command_parts).strip(),
            "git clone https://github.com/athNdev/carbonpanel && cd carbonpanel",
        )

    def test_social_previews_have_no_em_dash_and_share_a_real_image(self):
        root = Path(__file__).resolve().parent.parent
        parser = PreviewMetadataParser()
        parser.feed((root / "landing/index.html").read_text(encoding="utf-8"))
        metadata = parser.metadata
        for key in ("og:title", "og:description", "og:image:alt",
                    "twitter:title", "twitter:description", "twitter:image:alt"):
            self.assertTrue(metadata[key], key)
            self.assertNotIn(chr(0x2014), metadata[key], key)
        self.assertEqual(metadata["og:image"], metadata["twitter:image"])
        self.assertEqual(metadata["og:url"], "https://carbonpanel.dev/")
        self.assertEqual(metadata["og:type"], "website")
        self.assertEqual(metadata["og:site_name"], "Carbon Panel")
        self.assertEqual(metadata["twitter:card"], "summary_large_image")
        image = urlsplit(metadata["og:image"])
        self.assertTrue(image.query, "A replaced preview needs a cache version")
        self.assertTrue((root / "landing" / image.path.removeprefix("/")).is_file())

    def test_homepage_describes_oidc_and_publishes_ai_overview(self):
        root = Path(__file__).resolve().parent.parent
        page = (root / "landing/index.html").read_text(encoding="utf-8")
        self.assertIn("OIDC single sign-on", page)
        self.assertIn("./docs/guides/oidc/keycloak/", page)
        self.assertIn('title="AI-readable overview"', page)
        overview = (root / "landing/llms.txt").read_text(encoding="utf-8")
        self.assertIn("OIDC single sign-on", overview)
        self.assertTrue((root / "landing/carbonpanel-indexnow-7f4c9e2b.txt").is_file())

    def test_indexnow_is_limited_to_homepage_changes_and_has_cooldown(self):
        root = Path(__file__).resolve().parent.parent
        workflow = (root / ".github/workflows/landing.yml").read_text(encoding="utf-8")
        # URL selection lives in the shared release helper used by the workflow.
        self.assertIn("python3 scripts/release.py indexable-urls", workflow)
        before = "a" * 40
        self.assertEqual(release.indexable_urls("push", before, ["landing/index.html"]),
                         ["https://carbonpanel.dev/"])
        self.assertEqual(release.indexable_urls("push", before, ["landing/llms.txt"]),
                         ["https://carbonpanel.dev/llms.txt"])
        self.assertEqual(release.indexable_urls("push", before, ["docs/design-system/index.md"]),
                         ["https://carbonpanel.dev/design-system/"])
        self.assertIn("https://carbonpanel.dev/docs/getting-started/docker-compose/",
                      release.indexable_urls("push", before, [
                          "docs/carbon-panel/src/content/docs/getting-started/docker-compose.mdx"]))
        self.assertEqual(release.indexable_urls("push", before, ["internal/db/schema.sql"]), [])
        self.assertIn("if: needs.indexable-changes.outputs.urls != '[]'", workflow)
        self.assertIn("actions/cache/restore@", workflow)
        self.assertIn("actions/cache/save@", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        self.assertIn('--argjson urlList "$INDEXNOW_URLS"', workflow)

    def test_homepage_assets_do_not_carry_hand_maintained_versions(self):
        root = Path(__file__).resolve().parent.parent
        page = (root / "landing/index.html").read_text(encoding="utf-8")
        self.assertIn('href="./assets/styles.css"', page)
        self.assertIn('src="./assets/script.js"', page)

    def test_homepage_presents_focused_interactive_fragments(self):
        root = Path(__file__).resolve().parent.parent
        page = (root / "landing/index.html").read_text(encoding="utf-8")
        for fragment in ("server", "studio", "staging", "loader"):
            self.assertEqual(page.count(f"<!-- fragment:{fragment} -->"), 1)
        self.assertNotIn("<iframe", page)
        self.assertNotIn("showcase/", page)
        self.assertIn("No server connected", page)


if __name__ == "__main__":
    unittest.main()
