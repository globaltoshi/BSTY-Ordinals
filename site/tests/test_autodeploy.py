"""Website autodeploy script (deploy/autodeploy), run against stand-in docker and curl commands.

Run: python3 -m unittest discover -s site/tests -v
"""

import os
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, "deploy", "autodeploy", "bsty-ordinals-site-deploy")
OLD, NEW = "ghcr.io/x/site@sha256:old", "ghcr.io/x/site@sha256:new"

DOCKER = """#!/usr/bin/env bash
echo "$*" >> "$STATE/calls"
case "$1 $2" in
  "pull -q") [ -z "${PULL_FAILS:-}" ] ;;
  "image inspect") case "$4" in *RepoDigests*) echo "$PUBLISHED" ;; *) echo "$RELEASE" ;; esac ;;
  "compose up") sed -n 's/^SITE_IMAGE=//p' .env > "$STATE/running" ;;
  "compose port") echo 127.0.0.1:8000 ;;
esac
"""
CURL = """#!/usr/bin/env bash
[ "$(cat "$STATE/running")" != "${BROKEN:-none}" ]
"""


class Autodeploy(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.bin = os.path.join(self.dir, "bin")
        os.mkdir(self.bin)
        for name, body in (("docker", DOCKER), ("curl", CURL)):
            path = os.path.join(self.bin, name)
            self.write(path, body)
            os.chmod(path, 0o755)
        self.write(".env", f"RPC_USER=bsty\nSITE_IMAGE={OLD}\nAUTO_UPDATE=1\n")
        self.write("VERSION", "v1.0.0\n")
        self.write("calls", "")

    def write(self, name, text):
        with open(os.path.join(self.dir, name), "w") as f:
            f.write(text)

    def read(self, name):
        with open(os.path.join(self.dir, name)) as f:
            return f.read()

    def deploy(self, published=NEW, release="v1.0.0", **env):
        env = dict(os.environ, PATH=self.bin + os.pathsep + os.environ["PATH"], STATE=self.dir, BSTY_DIR=self.dir,
                   BSTY_LOCK=os.path.join(self.dir, "lock"), BSTY_HEALTH_TRIES="1", PUBLISHED=published, RELEASE=release, **env)
        return subprocess.run(["bash", SCRIPT], env=env, capture_output=True, text=True)

    def test_deploys_only_the_website(self):
        r = self.deploy()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.read(".env"), f"RPC_USER=bsty\nSITE_IMAGE={NEW}\nAUTO_UPDATE=1\n")
        self.assertIn("compose up -d --no-build --no-deps site", self.read("calls"))

    def test_first_deploy_adds_the_setting(self):
        self.write(".env", "RPC_USER=bsty\n")
        self.assertEqual(self.deploy().returncode, 0)
        self.assertEqual(self.read(".env"), f"RPC_USER=bsty\nSITE_IMAGE={NEW}\n")

    def test_nothing_new(self):
        self.assertEqual(self.deploy(published=OLD).returncode, 0)
        self.assertNotIn("compose up", self.read("calls"))

    def test_registry_unreachable(self):
        self.assertEqual(self.deploy(PULL_FAILS="1").returncode, 0)
        self.assertNotIn("compose up", self.read("calls"))

    def test_waits_for_the_matching_release(self):
        r = self.deploy(release="v1.1.0")
        self.assertIn("Waiting for the release update", r.stdout)
        self.assertNotIn("compose up", self.read("calls"))

    def test_broken_build_is_rolled_back_once(self):
        self.assertEqual(self.deploy(BROKEN=NEW).returncode, 1)
        self.assertIn(f"SITE_IMAGE={OLD}\n", self.read(".env"))
        self.assertEqual(self.read("running").strip(), OLD)
        self.write("calls", "")
        self.assertEqual(self.deploy(BROKEN=NEW).returncode, 0)  # the same build isn't tried again
        self.assertNotIn("compose up", self.read("calls"))


if __name__ == "__main__":
    unittest.main()
