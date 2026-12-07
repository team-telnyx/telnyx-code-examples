"""A normal API request that carries no credential of its own.

The sandbox was created with a secret rule for api.telnyx.com: the platform
adds `Authorization: Bearer <EP456_TEST_KEY>` to HTTPS requests to that host
on the way out. This script never sees the value; it only prints the HTTP
status, never the response body.
"""
import urllib.request

URL = "https://api.telnyx.com/v2/balance"

req = urllib.request.Request(URL)  # no Authorization header here
with urllib.request.urlopen(req, timeout=20) as resp:
    print(f"HTTP {resp.status}  (request sent with no key in this script)")
