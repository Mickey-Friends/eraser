#!/usr/bin/env python3
"""Run on your own computer. Writes eraser/data/config.json and prints your one-time setup key."""
import hashlib, json, os, secrets, sys

path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "erase", "data", "config.json")
if os.path.exists(path) and "--force" not in sys.argv:
    sys.exit("config.json already exists. Use --force to replace it (this resets the password).")
token = secrets.token_urlsafe(24)
with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
    json.dump({"setup": hashlib.sha256(token.encode()).hexdigest(), "secret": secrets.token_hex(32)}, f)
print("Setup key (keep it private):", token)
print("After uploading the eraser/ folder, open:")
print("  1. https://YOUR-SITE/eraser/install.cgi?t=" + token)
print("  2. https://YOUR-SITE/eraser/?a=setup&t=" + token)
