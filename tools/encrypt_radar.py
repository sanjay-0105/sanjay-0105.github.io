"""Encrypt your Research Radar list for the website.

Usage (from the website folder):
    python tools/encrypt_radar.py

It reads private/radar.json (which never leaves your PC), asks for your passkey
twice (nothing is shown as you type), and writes radar.enc.json, the only file
that goes to GitHub. Without the passkey that file cannot be read.

Encryption: PBKDF2-HMAC-SHA256 (600,000 rounds) to derive a key, then AES-256-GCM.
The radar.html page uses the same settings to decrypt in the browser.
"""
import base64
import getpass
import json
import os
import sys

try:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
    from cryptography.hazmat.primitives import hashes
except ImportError:
    sys.exit("Missing library. Run:  python -m pip install --user cryptography")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "private", "radar.json")
OUT = os.path.join(ROOT, "radar.enc.json")
ITERATIONS = 600_000
MIN_LENGTH = 12


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def main() -> None:
    try:
        with open(SRC, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        sys.exit(f"Can't find {SRC}")
    except json.JSONDecodeError as e:
        sys.exit(f"private/radar.json has a formatting mistake (line {e.lineno}, column {e.colno}): {e.msg}")

    projects = data.get("projects", [])
    print(f"Encrypting {len(projects)} project(s) from private/radar.json")

    passkey = getpass.getpass("Passkey: ")
    if len(passkey) < MIN_LENGTH:
        sys.exit(f"Please use a passkey of at least {MIN_LENGTH} characters.")
    if getpass.getpass("Repeat passkey: ") != passkey:
        sys.exit("The two passkeys don't match. Nothing was changed.")

    salt = os.urandom(16)
    iv = os.urandom(12)
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITERATIONS).derive(passkey.encode("utf-8"))
    plaintext = json.dumps({"projects": projects}, ensure_ascii=False).encode("utf-8")
    ciphertext = AESGCM(key).encrypt(iv, plaintext, None)

    payload = {"v": 1, "kdf": "PBKDF2-SHA256", "iter": ITERATIONS,
               "salt": b64(salt), "iv": b64(iv), "ct": b64(ciphertext)}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f)
        f.write("\n")
    print("Done. radar.enc.json is ready. Commit and push it with GitHub Desktop.")


if __name__ == "__main__":
    main()
