"""Exercise the native CLI with public mechanical and optical records, no CAD downloads."""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[2]
RECIPE = Path(__file__).with_name("folded-fiber.json")


def call(*args, payload=None, expected=0):
    command = [sys.executable, "-B", str(ROOT / "hksop.py"), *args]
    raw = subprocess.run(command, input=json.dumps(payload) if payload is not None else None,
                         capture_output=True, text=True, timeout=60)
    if raw.returncode != expected:
        raise AssertionError((command, raw.returncode, raw.stdout, raw.stderr))
    return raw.stdout or raw.stderr


class DesignTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.summary = json.loads(call("catalog", "build", "--design-only"))
        cls.project = json.loads(call("design", "compose", RECIPE))

    def test_public_index(self):
        folder = ROOT / "library"
        catalog = (folder / "catalog.json").read_bytes()
        slim = json.loads((folder / "catalog-ai-slim.json").read_bytes())
        self.assertEqual(hashlib.sha256(catalog).hexdigest(), slim["catalogSha256"])
        self.assertEqual(self.summary["catalogVersion"], slim["catalogVersion"])
        ids = {row["id"] for row in json.loads(catalog)["kits"]}
        rows = {r["kitId"] for r in slim["kits"]}
        self.assertLessEqual(rows, ids)
        self.assertEqual(rows | set(json.loads((folder / "curation.json").read_bytes())["tier3KitIds"]), ids)
        self.assertIn("periscope-straight-h100-to62p5-r3", rows)
        self.assertIn("fixed-1-45", rows)

    def test_geometry_and_export(self):
        report = json.loads(call("design", "verify", "-", payload=self.project))
        self.assertIs(report["valid"], True)
        self.assertIs(report["manufacturing_released"], False)
        self.assertEqual(report["pendingCAD"], [])
        self.assertEqual(report["observedConnections"], [["in", "turn"], ["turn", "out"]])
        self.assertEqual(report["trace"]["endpoints"][0]["reason"], "coupled")
        self.assertEqual(report["trace"]["segments"][1]["axisHeightMm"], 62.5)
        self.assertIn("ideal_coupling", {w["code"] for w in report["warnings"]})
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            call("design", "preview", "-", "-o", folder / "fold.svg", payload=self.project)
            ET.parse(folder / "fold.svg")
            call("design", "export", "-", "-o", folder / "bundle", payload=self.project)
            with zipfile.ZipFile(folder / "bundle/design.zip") as bundle:
                self.assertIsNone(bundle.testzip())
                self.assertEqual(json.loads(bundle.read("verification.json")), report)
                self.assertEqual(bundle.read("preview.svg"), (folder / "fold.svg").read_bytes())
                bom = json.loads(bundle.read("bom.json"))
                self.assertEqual(next(r["quantity"] for r in bom["components"] if r["componentId"] == "mft"), 2)

    def test_negative_controls(self):
        cases = [
            ("mounting_holes", 1, {"xMm": 226}),
            ("board_edge", 1, {"xMm": 350}),
            ("collision", 2, {"xMm": 225, "yMm": 125}),
            ("hole_conflict", 2, {"xMm": 225, "yMm": 125}),
            ("mirror_backface_hit", 1, {"rotationDeg": 0}),
        ]
        for code, idx, fields in cases:
            with self.subTest(issue=code):
                project = copy.deepcopy(self.project)
                project["layout"]["instances"][idx].update(fields)
                self.assertIssue(project, code)
        project = copy.deepcopy(self.project)
        project["layout"]["instances"][1]["optics"]["clearApertureMm"] = 0.3
        self.assertIssue(project, "aperture_clipping")
        project = copy.deepcopy(self.project)
        project["layout"]["planningConnections"][0] = {"from": "turn", "to": "in"}
        self.assertIssue(project, "missing_optical_connection")
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "invalid"
            call("design", "export", "-", "-o", target, payload=project, expected=1)
            self.assertFalse(target.exists())

    def assertIssue(self, project, code):
        report = json.loads(call("design", "verify", "-", payload=project, expected=1))
        self.assertIs(report["valid"], False)
        self.assertIn(code, {i["code"] for i in report["issues"]})

    def test_unregistered_requested_hardware(self):
        node = json.loads(RECIPE.read_bytes())["nodes"][1]
        reply = json.loads(call("design", "resolve", "-", payload=dict(node, kitId="unregistered-kit")))
        self.assertIs(reply["instance"]["placeholder"], True)
        self.assertEqual(reply["wishSpec"]["trigger"], "unregistered_hardware")
        self.assertNotIn("kitId", reply["instance"])

    def test_invalid_input(self):
        data = json.loads(RECIPE.read_bytes())
        data["nodes"][1]["id"] = data["nodes"][0]["id"]
        self.assertIn("Duplicate", call("design", "compose", "-", payload=data, expected=2))


if __name__ == "__main__":
    unittest.main()
