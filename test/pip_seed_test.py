import hashlib
import importlib.util
import json
import os
from pathlib import Path
import py_compile
import stat
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import zipfile


SCRIPT = Path(__file__).resolve().parents[1] / "system" / "repair_pip_seed.py"
spec = importlib.util.spec_from_file_location("repair_pip_seed", SCRIPT)
seed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seed)


class PipSeedTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="pip seed O'Brien & (test) ")
        self.addCleanup(self.temporary.cleanup)
        self.prefix = Path(self.temporary.name).resolve()
        self.directory = self.prefix / "Lib" / "ensurepip"
        self.bundled = self.directory / "_bundled"
        self.bundled.mkdir(parents=True)
        self.source = self.directory / "__init__.py"
        self.original = b'_PIP_VERSION = "23.0.1"\n_SETUPTOOLS_VERSION = "79.0.1"\n'
        self.source.write_bytes(self.original)
        self.source.chmod(0o640 if os.name != "nt" else 0o666)
        self.source_mode = stat.S_IMODE(self.source.stat().st_mode)
        self.old_wheel = self.bundled / "pip-23.0.1-py3-none-any.whl"
        self.old_wheel.write_bytes(b"old wheel stays")
        self.setuptools = self.bundled / "setuptools-79.0.1.whl"
        self.setuptools.write_bytes(b"keep setuptools")
        self.legacy = self.prefix / "existing-venv" / "pip"
        self.legacy.parent.mkdir()
        self.legacy.write_bytes(b"existing pip stays")
        self.pin = json.loads(SCRIPT.with_name("pip_seed.json").read_text())
        self.wheel = self.prefix / self.pin["filename"]
        self.wheel.write_bytes(b"verified fixture wheel")
        self.pin["sha256"] = hashlib.sha256(self.wheel.read_bytes()).hexdigest()
        self.destination = self.bundled / self.pin["filename"]
        self.module = types.ModuleType("ensurepip")
        self.module.__file__ = str(self.source)
        self.module.version = lambda: self.source.read_text().split('"')[1]
        for mock in [patch.object(sys, "prefix", str(self.prefix)),
                     patch.object(sys, "base_prefix", str(self.prefix)),
                     patch.dict(sys.modules, {"ensurepip": self.module}),
                     patch("json.loads", return_value=self.pin)]:
            mock.start()
            self.addCleanup(mock.stop)

    def repair(self, check=False):
        seed.repair(str(self.wheel), str(self.prefix), check)

    def test_hardlinks_permissions_packages_and_repeat(self):
        alias = self.prefix / "conda-cache-source"
        os.link(self.source, alias)
        wheel_alias = self.prefix / "conda-cache-wheel"
        self.destination.write_bytes(b"corrupt old destination")
        os.link(self.destination, wheel_alias)
        self.repair()
        self.assertEqual(alias.read_bytes(), self.original)
        self.assertEqual(wheel_alias.read_bytes(), b"corrupt old destination")
        self.assertEqual(stat.S_IMODE(self.source.stat().st_mode), self.source_mode)
        self.assertEqual(self.old_wheel.read_bytes(), b"old wheel stays")
        self.assertEqual(self.setuptools.read_bytes(), b"keep setuptools")
        self.assertEqual(self.legacy.read_bytes(), b"existing pip stays")
        inode = self.source.stat().st_ino
        self.repair()
        self.assertEqual(self.source.stat().st_ino, inode)
        self.repair(check=True)

    def test_bad_download_changes_nothing(self):
        self.wheel.write_bytes(b"bad download")
        with self.assertRaisesRegex(RuntimeError, "SHA-256"):
            self.repair()
        self.assertEqual(self.source.read_bytes(), self.original)
        self.assertFalse(self.destination.exists())

    def test_interrupted_source_publish_is_retryable(self):
        replace = os.replace

        def interrupt(source, destination):
            if Path(destination) == self.source:
                raise PermissionError("simulated source replacement failure")
            replace(source, destination)

        with patch("os.replace", side_effect=interrupt):
            with self.assertRaises(PermissionError):
                self.repair()
        self.assertEqual(self.source.read_bytes(), self.original)
        self.assertEqual(self.destination.read_bytes(), self.wheel.read_bytes())
        self.assertEqual(self.old_wheel.read_bytes(), b"old wheel stays")
        self.assertEqual(sorted(p.name for p in self.directory.iterdir()), ["__init__.py", "_bundled"])
        self.repair()
        self.repair(check=True)

    def test_readiness_detects_missing_and_corrupt_seed_and_cache(self):
        self.repair()
        for value in [None, b"corrupt seed"]:
            if value is None:
                self.destination.unlink()
            else:
                self.destination.write_bytes(value)
            with self.assertRaises((RuntimeError, FileNotFoundError)):
                self.repair(check=True)
            self.repair()
            self.repair(check=True)
        self.wheel.unlink()
        with self.assertRaises(FileNotFoundError):
            self.repair(check=True)

    def test_same_size_source_update_invalidates_bytecode(self):
        cache = Path(py_compile.compile(str(self.source), doraise=True))
        before = self.source.stat()
        self.repair()
        self.assertEqual(self.source.stat().st_size, before.st_size)
        self.assertFalse(cache.exists())
        self.assertEqual(self.module.version(), self.pin["version"])
        # A Conda Python reinstall restores the old seed reference.
        self.source.write_bytes(self.original)
        with self.assertRaisesRegex(RuntimeError, "needs repair"):
            self.repair(check=True)
        self.repair()
        self.repair(check=True)

    def test_newer_seed_is_preserved_or_repaired_when_incomplete(self):
        newer_source = self.original.replace(b"23.0.1", b"27.0")
        self.source.write_bytes(newer_source)
        newer = self.bundled / "pip-27.0-py3-none-any.whl"
        with zipfile.ZipFile(newer, "w") as archive:
            archive.writestr("pip/__init__.py", "__version__ = '27.0'")
            archive.writestr("pip-27.0.dist-info/METADATA", "Name: pip\nVersion: 27.0\n")
        before = newer.read_bytes()
        self.repair()
        self.repair(check=True)
        self.assertEqual(self.source.read_bytes(), newer_source)
        self.assertEqual(newer.read_bytes(), before)
        self.assertFalse(self.destination.exists())
        newer.unlink()
        with self.assertRaisesRegex(RuntimeError, "needs repair"):
            self.repair(check=True)
        self.repair()
        self.repair(check=True)

    def test_unsupported_python_and_wrong_prefix_cannot_be_modified(self):
        with patch.object(sys, "version_info", (3, 9, 0)):
            self.repair()
            with self.assertRaisesRegex(RuntimeError, "3.10"):
                self.repair(check=True)
        self.assertEqual(self.source.read_bytes(), self.original)
        with self.assertRaisesRegex(RuntimeError, "selected Python prefix"):
            seed.repair(str(self.wheel), str(self.prefix / "another"))
        with patch.object(sys, "base_prefix", str(self.prefix / "another")):
            with self.assertRaisesRegex(RuntimeError, "selected Python prefix"):
                self.repair()
        self.assertFalse(self.destination.exists())

    def test_unrecognized_layout_is_rejected_without_changes(self):
        self.source.write_bytes(b"# unexpected vendor layout\n")
        with self.assertRaisesRegex(RuntimeError, "Unrecognized"):
            self.repair()
        self.assertFalse(self.destination.exists())

    @unittest.skipIf(os.name == "nt", "directory symlinks may require Windows administrator rights")
    def test_bundled_directory_cannot_redirect_writes_outside_the_prefix(self):
        import shutil
        with tempfile.TemporaryDirectory() as other:
            shutil.rmtree(self.bundled)
            self.bundled.symlink_to(other, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "selected Python prefix"):
                self.repair()
            self.assertEqual(list(Path(other).iterdir()), [])
            self.assertEqual(self.source.read_bytes(), self.original)


if __name__ == "__main__":
    unittest.main()
