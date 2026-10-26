"""Prepare a managed interpreter's local pip seed without changing its venvs."""

import sys


def repair(wheel_path, prefix, check=False):
    if sys.version_info < (3, 10):
        if check:
            raise RuntimeError("pip seed mitigation requires Python 3.10+")
        return

    import ensurepip
    from email.parser import BytesParser
    import hashlib
    import json
    import os
    from pathlib import Path
    import re
    import stat
    import tempfile
    import zipfile

    def resolved(value):
        return os.path.normcase(os.path.realpath(value))

    prefix = resolved(prefix)
    source = Path(ensurepip.__file__).resolve()
    if (resolved(sys.prefix) != prefix or resolved(sys.base_prefix) != prefix
            or os.path.commonpath([prefix, resolved(source)]) != prefix):
        raise RuntimeError("Refusing pip seed repair outside the selected Python prefix")
    if getattr(ensurepip, "_WHEEL_PKG_DIR", None):
        raise RuntimeError("Unsupported external ensurepip wheel directory")

    pin = json.loads(Path(__file__).with_name("pip_seed.json").read_text())
    content = source.read_bytes()
    match = re.search(br'^_PIP_VERSION = ["\']([^"\']+)["\']', content, re.M)
    if not match or not re.fullmatch(br"\d+(?:\.\d+)*", match[1]):
        raise RuntimeError("Unrecognized ensurepip version reference")
    version = match[1].decode("ascii")
    release = lambda value: tuple(map(int, value.split(".")))

    def verified(path):
        return hashlib.sha256(path.read_bytes()).hexdigest() == pin["sha256"]

    wheel_data = Path(wheel_path).read_bytes()
    if hashlib.sha256(wheel_data).hexdigest() != pin["sha256"]:
        raise RuntimeError("Cached pip wheel SHA-256 verification failed")
    bundled = source.parent / "_bundled"
    if os.path.commonpath([prefix, resolved(bundled)]) != prefix:
        raise RuntimeError("Refusing pip seed repair outside the selected Python prefix")
    destination = bundled / pin["filename"]

    def clear_bytecode():
        for cache in (source.parent / "__pycache__").glob("__init__.*.pyc"):
            cache.unlink(missing_ok=True)

    if release(version) > release(pin["version"]):
        newer = bundled / ("pip-" + version + "-py3-none-any.whl")
        try:
            with zipfile.ZipFile(newer) as archive:
                metadata = BytesParser().parsebytes(archive.read("pip-" + version + ".dist-info/METADATA"))
                valid = (metadata["Name"] == "pip" and metadata["Version"] == version
                         and "pip/__init__.py" in archive.namelist() and archive.testzip() is None)
        except (OSError, KeyError, zipfile.BadZipFile):
            valid = False
        if valid:
            if ensurepip.version() != version:
                if check:
                    raise RuntimeError("Managed Python ensurepip bytecode needs repair")
                clear_bytecode()
            return
    if check:
        if version != pin["version"] or ensurepip.version() != version or not verified(destination):
            raise RuntimeError("Managed Python pip seed needs repair")
        return

    def publish(path, data, mode):
        descriptor, temporary = tempfile.mkstemp(dir=str(path.parent))
        try:
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(data)
            os.chmod(temporary, mode)
            os.replace(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    # Publish the wheel first and retain the old one if source replacement fails.
    if not destination.is_file() or not verified(destination):
        mode = stat.S_IMODE(destination.stat().st_mode) if destination.exists() else 0o644
        publish(destination, wheel_data, mode)
    updated = content[:match.start(1)] + pin["version"].encode("ascii") + content[match.end(1):]
    if updated != content:
        publish(source, updated, stat.S_IMODE(source.stat().st_mode))
    if updated != content or ensurepip.version() != pin["version"]:
        clear_bytecode()


if __name__ == "__main__":
    repair(sys.argv[1], sys.argv[2], "--check" in sys.argv[3:])
