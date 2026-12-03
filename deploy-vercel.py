#!/usr/bin/env python3
"""Deploy Tenang (static files) to Vercel via direct file upload — no git repo needed.

Flow (Vercel REST API):
  1. POST /v2/files per file (octet-stream, x-vercel-digest=sha1, x-vercel-size)
  2. POST /v13/deployments with {name, files:[{file, sha, size}], projectSettings:{framework:null}, target:"production"}
  3. Poll GET /v13/deployments/<id> until READY/ERROR.
Auth uses the registered custom.vercel connection via dynamic_credentials
(the token lives in the Secure Vault; this script never prints it).
"""
import hashlib
import json
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

BASE = "https://api.vercel.com"
TEAM_ID = "team_tyAYJqnkNlm1Wn8MES9wYfHU"
SITE_DIR = "/home/hatch/workspace/reactive-arbitrage/frontend"
VIDEO = "/home/hatch/workspace/reactive-arbitrage/docs/demo-video.mp4"
FILES = ["index.html", "style.css", "app.js", "config.js", "demo-video.mp4", "logo.webp"]
PROJECT_NAME = "flasharb"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def req_json(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Accept", "application/json")
    if data is not None:
        r.add_header("Content-Type", "application/json")
    add_surrogate_to_request(r, "custom.vercel", allowed_hosts=["api.vercel.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(r, timeout=120) as resp:
            return resp.status, read_json_response(resp)
    except urllib.error.HTTPError as e:
        print("HTTP", e.code, "on", method, path)
        print(e.read().decode()[:1500])
        raise


def upload_file(rel):
    full = f"{SITE_DIR}/{rel}"
    data = open(full, "rb").read()
    sha1 = hashlib.sha1(data).hexdigest()
    r = urllib.request.Request(
        f"{BASE}/v2/files?teamId={TEAM_ID}", data=data, method="POST"
    )
    r.add_header("Content-Type", "application/octet-stream")
    r.add_header("x-vercel-digest", sha1)
    r.add_header("x-vercel-size", str(len(data)))
    add_surrogate_to_request(r, "custom.vercel", allowed_hosts=["api.vercel.com"])
    try:
        with urllib.request.build_opener(NoRedirect()).open(r, timeout=120) as resp:
            print(f"upload {rel}: HTTP {resp.status} sha1={sha1} size={len(data)}")
    except urllib.error.HTTPError as e:
        print("HTTP", e.code, "uploading", rel)
        print(e.read().decode()[:1500])
        raise
    return {"file": rel, "sha": sha1, "size": len(data)}


def main():
    files = [upload_file(f) for f in FILES]
    body = {
        "name": PROJECT_NAME,
        "files": files,
        "projectSettings": {"framework": None},
        "target": "production",
    }
    status, dep = req_json(
        "POST",
        f"/v13/deployments?teamId={TEAM_ID}&skipAutoDetectionConfirmation=1",
        body,
    )
    print("create deployment: HTTP", status)
    print(json.dumps(dep, indent=2)[:2000])
    dep_id = dep.get("id")
    if not dep_id:
        print("NO DEPLOYMENT ID — aborting")
        sys.exit(1)
    for _ in range(18):
        time.sleep(10)
        _, cur = req_json("GET", f"/v13/deployments/{dep_id}?teamId={TEAM_ID}")
        state = cur.get("readyState")
        print("poll:", state, "url:", cur.get("url"))
        if state in ("READY", "ERROR", "CANCELED"):
            print(json.dumps(cur, indent=2)[:2000])
            break


if __name__ == "__main__":
    main()
