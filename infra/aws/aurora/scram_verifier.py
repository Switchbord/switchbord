#!/usr/bin/env python3
"""PostgreSQL SCRAM-SHA-256 password verifier, computed locally (BORD-1107). Python 3 stdlib only.

Reads ONE secret from stdin (a Secrets Manager SecretString: either the password itself, or a JSON object
with a "password" key) and never prints it.

  scram_verifier.py --check            validate the secret; print only "secret: ok" (dry run)
  scram_verifier.py --emit-sql ROLE    print psql input that sets ROLE's password to the verifier

The verifier has PostgreSQL's format (src/common/scram-common.c):
  SCRAM-SHA-256$<iterations>:<base64 salt>$<base64 StoredKey>:<base64 ServerKey>
so the server stores it as is and the plaintext never reaches the database, its logs or psql's history.
The password is normalised like PostgreSQL's pg_saslprep(): ASCII is used as is; otherwise SASLprep
(RFC 4013), falling back to the raw UTF-8 bytes when SASLprep rejects the string.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import stringprep
import sys
import unicodedata

ITERATIONS = 4096  # PostgreSQL's default scram_iterations
SALT_BYTES = 16  # PostgreSQL's SCRAM_DEFAULT_SALT_LEN


def _saslprep(text):
    """RFC 4013 SASLprep; returns None when the string is not allowed (PostgreSQL then uses raw bytes)."""
    mapped = []
    for ch in text:
        if stringprep.in_table_b1(ch):
            continue
        mapped.append(" " if stringprep.in_table_c12(ch) else ch)
    out = unicodedata.normalize("NFKC", "".join(mapped))
    if not out:
        return None
    prohibited = (
        stringprep.in_table_c12, stringprep.in_table_c21, stringprep.in_table_c22, stringprep.in_table_c3,
        stringprep.in_table_c4, stringprep.in_table_c5, stringprep.in_table_c6, stringprep.in_table_c7,
        stringprep.in_table_c8, stringprep.in_table_c9, stringprep.in_table_a1,
    )
    for ch in out:
        if any(test(ch) for test in prohibited):
            return None
    if any(stringprep.in_table_d1(ch) for ch in out):
        if any(stringprep.in_table_d2(ch) for ch in out):
            return None
        if not (stringprep.in_table_d1(out[0]) and stringprep.in_table_d1(out[-1])):
            return None
    return out


def normalise(raw):
    """bytes -> bytes fed to PBKDF2, as pg_saslprep() + pg_be_scram_build_secret() do."""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw
    if text.isascii():
        return raw
    prepped = _saslprep(text)
    return raw if prepped is None else prepped.encode("utf-8")


def scram_keys(password, salt, iterations=ITERATIONS):
    salted = hashlib.pbkdf2_hmac("sha256", normalise(password), salt, iterations)
    client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
    stored_key = hashlib.sha256(client_key).digest()
    server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
    return client_key, stored_key, server_key


def verifier(password, salt=None, iterations=ITERATIONS):
    salt = os.urandom(SALT_BYTES) if salt is None else salt
    _, stored_key, server_key = scram_keys(password, salt, iterations)
    b64 = lambda b: base64.b64encode(b).decode("ascii")  # noqa: E731
    return f"SCRAM-SHA-256${iterations}:{b64(salt)}${b64(stored_key)}:{b64(server_key)}"


def read_secret(stream):
    raw = stream.buffer.read() if hasattr(stream, "buffer") else stream.read()
    if raw.endswith(b"\r\n"):
        raw = raw[:-2]
    elif raw.endswith(b"\n"):
        raw = raw[:-1]
    if raw.lstrip().startswith(b"{"):
        try:
            doc = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            doc = None
        if isinstance(doc, dict):
            if not isinstance(doc.get("password"), str):
                raise SystemExit("scram_verifier: JSON secret has no string \"password\" key")
            raw = doc["password"].encode("utf-8")
    if not raw:
        raise SystemExit("scram_verifier: empty secret")
    if len(raw) < 16:
        raise SystemExit("scram_verifier: secret shorter than 16 bytes; refusing")
    return raw


def main(argv):
    if argv == ["--check"]:
        read_secret(sys.stdin)
        print("secret: ok")
        return 0
    if len(argv) == 2 and argv[0] == "--emit-sql":
        role = argv[1]
        if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", role):
            raise SystemExit("scram_verifier: role must be a plain lower-case identifier")
        v = verifier(read_secret(sys.stdin))
        # terse errors: a failing statement is never echoed back with its literal
        sys.stdout.write("\\set ON_ERROR_STOP 1\n\\set VERBOSITY terse\n\\set SHOW_CONTEXT never\n"
                         f"ALTER ROLE {role} PASSWORD '{v}';\n")
        return 0
    sys.stderr.write(__doc__ or "")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
