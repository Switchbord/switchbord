#!/usr/bin/env python3
"""Install the pinned Terraform release after SHA-256 verification.

Pins live in infra/aws/toolchain.json (checksums copied from HashiCorp's
terraform_<version>_SHA256SUMS). The archive is refused unless its digest
matches the pin for this platform, so a compromised mirror or a version bump
without a reviewed checksum fails closed.

Usage:
  python3 infra/aws/scripts/install_terraform.py [--dest DIR]

Default destination: ~/.local/bin/terraform.
"""

import argparse
import hashlib
import io
import json
import os
import platform
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

PINS_PATH = Path(__file__).resolve().parents[1] / "toolchain.json"
ARCH_ALIASES = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}


def platform_key() -> str:
    system = platform.system().lower()
    arch = ARCH_ALIASES.get(platform.machine().lower())
    if system not in ("linux", "darwin") or arch is None:
        sys.exit(f"Unsupported platform {platform.system()}/{platform.machine()}; refusing.")
    return f"{system}_{arch}"


def main() -> None:
    parser = argparse.ArgumentParser(description="Install the pinned, checksum-verified Terraform.")
    parser.add_argument("--dest", default=str(Path.home() / ".local" / "bin"))
    args = parser.parse_args()

    pins = json.loads(PINS_PATH.read_text())
    version = pins["terraform_version"]
    key = platform_key()
    expected = pins["terraform_sha256"].get(key)
    if not expected:
        sys.exit(f"No pinned checksum for {key}; add a reviewed SHA-256 first. Refusing.")

    url = f"https://releases.hashicorp.com/terraform/{version}/terraform_{version}_{key}.zip"
    with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 (fixed https URL)
        archive = response.read()
    actual = hashlib.sha256(archive).hexdigest()
    if actual != expected:
        sys.exit(f"Checksum mismatch for {url}: got {actual}, pinned {expected}. Refusing.")

    binary = zipfile.ZipFile(io.BytesIO(archive)).read("terraform")
    dest_dir = Path(args.dest).expanduser()
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = dest_dir / "terraform"
    tmp = dest_dir / ".terraform.install.tmp"
    tmp.write_bytes(binary)
    tmp.chmod(0o755)
    os.replace(tmp, target)

    reported = json.loads(
        subprocess.run([str(target), "version", "-json"], check=True, capture_output=True, text=True).stdout
    )["terraform_version"]
    if reported != version:
        sys.exit(f"Installed binary reports {reported}, expected {version}.")
    print(f"Installed Terraform {version} ({key}) to {target}; archive SHA-256 {actual} matches pin.")


if __name__ == "__main__":
    main()
