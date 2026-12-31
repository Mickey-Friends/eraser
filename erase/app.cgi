#!/usr/bin/python3
"""Password-protected object eraser (LaMa, plus MI-GAN for quick edits).
One request per process. Your photo is never written to disk; a finished erased patch waits
(15 minutes at most, deleted once the page has it) so a phone that dozed off can collect it.
Written by Instinct (https://instinct.com/). MIT license."""
import os, sys
from urllib.parse import parse_qs

H = os.path.dirname(os.environ.get("SCRIPT_FILENAME") or os.path.abspath(__file__))
Q = parse_qs(os.environ.get("QUERY_STRING", ""))
ACTION = Q.get("a", [""])[0]
METHOD = os.environ.get("REQUEST_METHOD", "GET")

# Memory limits on this host are tight; these must be set before the process starts.
if ACTION == "erase" and os.environ.get("MALLOC_ARENA_MAX") != "1":
    os.environ.update(MALLOC_ARENA_MAX="1", MALLOC_MMAP_THRESHOLD_="131072", MALLOC_TRIM_THRESHOLD_="131072",
                      OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1",
                      HOME=os.path.join(H, "data"))  # keep library caches inside this folder
    os.execv(sys.executable, [sys.executable, os.path.join(H, "app.cgi")])

import json, time, hmac, hashlib, fcntl, base64, secrets, io, html, re, signal

DATA = os.path.join(H, "data")
COOKIE = "erase_session"
SESSION_DAYS = 30
JOBS = os.path.join(DATA, "jobs")
KEEP = 900   # seconds a finished result waits to be collected
JOB = None   # the erase this process is running

def job_path(j, ext):
    return os.path.join(JOBS, j + "." + ext)

def running(j):
    """The process doing a job holds a lock on its .run file; the lock dies with the process."""
    try:
        with open(job_path(j, "run")) as f:
            fcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except OSError:
        pass
    return False

def drop(j, *exts):
    for ext in exts:
        try:
            os.remove(job_path(j, ext))
        except OSError:
            pass

def sweep():
    try:
        names = os.listdir(JOBS)
    except OSError:
        return
    for n in names:
        j, _, ext = n.partition(".")
        try:
            if time.time() - os.path.getmtime(os.path.join(JOBS, n)) > KEEP and not (ext == "run" and running(j)):
                os.remove(os.path.join(JOBS, n))
        except OSError:
            pass

def put(j, ext, data):
    tmp = job_path(j, ext + ".tmp")
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as f:
        f.write(data)
    os.replace(tmp, job_path(j, ext))

def job_state(j):
    busy = running(j)   # look at the lock first: a result is saved before the lock goes
    if not busy:
        try:
            with open(job_path(j, "png"), "rb") as f:
                out("200 OK", "image/png", f.read())
        except FileNotFoundError:
            pass
        try:
            with open(job_path(j, "err")) as f:
                out("200 OK", "application/json", f.read())
        except FileNotFoundError:
            pass
    state = "running" if busy else "lost" if os.path.exists(job_path(j, "run")) else "unknown"
    out("200 OK", "application/json", json.dumps({"state": state}))

def start_job(j):
    """Returns the lock to keep open while working."""
    os.makedirs(JOBS, 0o700, exist_ok=True)
    f = open(job_path(j, "run"), "a")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        out("202 Accepted", "application/json", json.dumps({"state": "running"}))
    if os.path.exists(job_path(j, "png")):   # a repeat of a finished job
        drop(j, "run")
        job_state(j)
    drop(j, "err")
    for s in (signal.SIGTERM, signal.SIGHUP):   # a dropped phone must not stop the job
        signal.signal(s, signal.SIG_IGN)
    return f

def out(status, ctype, body, extra=()):
    if isinstance(body, str):
        body = body.encode()
    head = ["Status: " + status, "Content-Type: " + ctype, "Content-Length: %d" % len(body),
            "X-Content-Type-Options: nosniff", "X-Frame-Options: DENY", "Referrer-Policy: no-referrer",
            "X-Robots-Tag: noindex, nofollow"]
    if not any(h.startswith("Cache-Control") for h in extra):
        head.append("Cache-Control: no-store")
    head += list(extra)
    sys.stdout.buffer.write(("\r\n".join(head) + "\r\n\r\n").encode() + body)
    sys.stdout.flush()
    sys.exit(0)

def fail(status, msg):
    if JOB:
        put(JOB, "err", json.dumps({"state": "failed", "error": msg, "code": int(status[:3])}).encode())
        drop(JOB, "run")
    out(status, "application/json", json.dumps({"error": msg}))

def load_config():
    with open(os.path.join(DATA, "config.json")) as f:
        return json.load(f)

def save_config(c):
    p = os.path.join(DATA, "config.json")
    with open(os.open(p + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(c, f)
    os.replace(p + ".tmp", p)

def rate(bucket, limit, window, add=True):
    """True if this bucket is still under its limit (and record the hit)."""
    with open(os.open(os.path.join(DATA, "rate.json"), os.O_RDWR | os.O_CREAT, 0o600), "r+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            d = json.load(f)
        except ValueError:
            d = {}
        now = time.time()
        d = {k: [t for t in v if now - t < 3600] for k, v in d.items()}
        d = {k: v for k, v in d.items() if v}
        hits = [t for t in d.get(bucket, []) if now - t < window]
        ok = len(hits) < limit
        if ok and add:
            d.setdefault(bucket, []).append(now)
        f.seek(0); f.truncate(); json.dump(d, f)
        return ok

def forget(bucket):
    with open(os.open(os.path.join(DATA, "rate.json"), os.O_RDWR | os.O_CREAT, 0o600), "r+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        try:
            d = json.load(f)
        except ValueError:
            d = {}
        d.pop(bucket, None)
        f.seek(0); f.truncate(); json.dump(d, f)

def client():
    return os.environ.get("REMOTE_ADDR", "?")

def pw_hash(pw, salt):
    return hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1).hex()

def sign(c, exp):
    # The password hash is part of the key, so a new password signs everyone out.
    return hmac.new(bytes.fromhex(c["secret"]), ("%d|%s" % (exp, c.get("hash", ""))).encode(), hashlib.sha256).hexdigest()

def authed(c):
    if not c.get("hash"):
        return False
    for part in os.environ.get("HTTP_COOKIE", "").split(";"):
        k, _, v = part.strip().partition("=")
        if k == COOKIE:
            exp, _, mac = v.partition(".")
            if exp.isdigit() and int(exp) > time.time() and hmac.compare_digest(mac, sign(c, int(exp))):
                return True
    return False

def body(limit):
    try:
        n = int(os.environ.get("CONTENT_LENGTH") or 0)
    except ValueError:
        n = 0
    if n <= 0 or n > limit:
        fail("413 Payload Too Large", "That request is too large.")
    return sys.stdin.buffer.read(n)

def cookie(value, age):
    path = os.environ.get("SCRIPT_NAME", "/app.cgi").rsplit("/", 1)[0] + "/"
    return "Set-Cookie: %s=%s; Max-Age=%d; Path=%s; Secure; HttpOnly; SameSite=Strict" % (COOKIE, value, age, path)

def page(name, **subs):
    with open(os.path.join(H, "static", name)) as f:
        s = f.read()
    for k, v in subs.items():
        s = s.replace("{{%s}}" % k, v)
    return s

HTML = "text/html; charset=utf-8"

def main():
    c = load_config()
    sweep()

    # Public app files (no secrets): Android needs them to install the app.
    public = {"manifest": ("manifest.json", "application/manifest+json"), "sw": ("sw.js", "application/javascript; charset=utf-8"),
              "icon192": ("icon-192.png", "image/png"), "icon512": ("icon-512.png", "image/png")}
    if ACTION in public and METHOD in ("GET", "HEAD"):
        with open(os.path.join(H, "static", public[ACTION][0]), "rb") as f:
            out("200 OK", public[ACTION][1], f.read(), ["Cache-Control: no-cache"])

    # A shared photo is normally caught on the phone and never gets here. If it does, drop it.
    if ACTION == "share" and METHOD == "POST":
        out("303 See Other", "text/plain", "", ["Location: ./"])

    if ACTION == "setup":  # one-time: sets the password, then this route closes for good
        if not c.get("setup"):
            out("404 Not Found", "text/plain", "Not found")
        if not rate("setup:" + client(), 10, 900):
            out("429 Too Many Requests", "text/plain", "Too many tries. Wait 15 minutes.")
        form = parse_qs(body(4000).decode()) if METHOD == "POST" else Q
        tok = form.get("t", [""])[0]
        if not hmac.compare_digest(hashlib.sha256(tok.encode()).hexdigest(), c["setup"]):
            out("404 Not Found", "text/plain", "Not found")
        pw = form.get("password", [""])[0]
        if METHOD == "POST" and len(pw) >= 14:
            c["salt"] = secrets.token_hex(16)
            c["hash"] = pw_hash(pw, c["salt"])
            del c["setup"]
            save_config(c)
            out("303 See Other", "text/plain", "", ["Location: ./"])
        out("200 OK", HTML, page("setup.html", TOKEN=html.escape(tok, True)))

    if ACTION == "login" and METHOD == "POST":
        ip = client()
        if not (rate("fail:" + ip, 8, 900, add=False) and rate("fail:all", 60, 3600, add=False)):
            out("429 Too Many Requests", HTML, page("login.html", MSG="Too many wrong tries. Wait 15 minutes, then try again."))
        rate("fail:" + ip, 8, 900); rate("fail:all", 60, 3600)  # counted up front, cleared on success
        pw = parse_qs(body(4000).decode()).get("password", [""])[0].strip()
        if c.get("hash") and hmac.compare_digest(pw_hash(pw, c["salt"]), c["hash"]):
            forget("fail:" + ip); forget("fail:all")
            exp = int(time.time()) + SESSION_DAYS * 86400
            out("303 See Other", "text/plain", "", ["Location: ./", cookie("%d.%s" % (exp, sign(c, exp)), SESSION_DAYS * 86400)])
        out("401 Unauthorized", HTML, page("login.html", MSG="That password is not right."))

    ok = authed(c)

    if ACTION == "logout" and METHOD == "POST":
        out("303 See Other", "text/plain", "", ["Location: ./", cookie("", 0)])

    if ACTION == "" and METHOD in ("GET", "HEAD"):
        out("200 OK", HTML, page("app.html") if ok else page("login.html", MSG=""))

    if not ok:
        fail("401 Unauthorized", "Please sign in again.")

    if ACTION in ("js", "heic"):
        with open(os.path.join(H, "static", "app.js" if ACTION == "js" else "heic2any.min.js"), "rb") as f:
            out("200 OK", "application/javascript; charset=utf-8", f.read(),
                ["Cache-Control: private, max-age=%d" % (0 if ACTION == "js" else 86400)])

    if ACTION == "erase" and METHOD == "POST":
        if os.environ.get("HTTP_X_ERASE") != "1" or "application/json" not in os.environ.get("CONTENT_TYPE", ""):
            fail("400 Bad Request", "Bad request.")
        j = Q.get("j", [""])[0]
        if j and not re.fullmatch("[0-9a-f]{32}", j):
            fail("400 Bad Request", "Bad request.")
        if not rate("erase:" + client(), 120, 3600):
            fail("429 Too Many Requests", "Hourly limit reached. Try again later.")
        raw = body(4_000_000)
        global JOB
        lock = start_job(j) if j else None
        JOB = j or None
        erase(raw, Q.get("m", [""])[0] == "quick")

    if ACTION in ("job", "done"):
        j = Q.get("j", [""])[0]
        if not re.fullmatch("[0-9a-f]{32}", j):
            fail("400 Bad Request", "Bad request.")
        if ACTION == "job" and METHOD == "GET":
            job_state(j)
        if ACTION == "done" and METHOD == "POST" and os.environ.get("HTTP_X_ERASE") == "1":
            drop(j, "png", "err")
            out("200 OK", "application/json", "{}")

    out("404 Not Found", "text/plain", "Not found")

def erase(raw, quick=False):
    # Two edits at a time at most; each needs about 650 MB.
    slot, start = None, time.time()
    while slot is None:
        for i in range(2):
            f = open(os.path.join(DATA, "slot%d" % i), "a")
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                slot = f
                break
            except OSError:
                f.close()
        if slot is None:
            if time.time() - start > 30:
                fail("429 Too Many Requests", "Busy with other edits. Try again in a moment.")
            time.sleep(1)
    try:
        d = json.loads(raw)
        img_bytes = base64.b64decode(d["image"]); mask_bytes = base64.b64decode(d["mask"])
        del d, raw
        sys.path.insert(0, os.path.join(H, "lib"))
        import numpy as np
        from PIL import Image
        import onnxruntime as ort

        def read(b, mode):
            im = Image.open(io.BytesIO(b), formats=["PNG"])
            if im.size != (512, 512):
                raise ValueError("size")
            return np.asarray(im.convert(mode), dtype=np.float32)

        img = (read(img_bytes, "RGB") / 255.0).transpose(2, 0, 1)[None]
        mask = (read(mask_bytes, "L") > 127).astype(np.float32)[None, None]
    except Exception:
        fail("400 Bad Request", "Could not read that picture.")
    try:
        ort.set_default_logger_severity(4)

        def session(model, threads, level):
            o = ort.SessionOptions()
            o.intra_op_num_threads = threads
            o.inter_op_num_threads = 1
            o.log_severity_level = 4
            o.add_session_config_entry("session.disable_prepacking", "1")
            o.add_session_config_entry("session.intra_op.allow_spinning", "0")  # idle threads must not burn the CPU allowance
            o.graph_optimization_level = level
            o.enable_cpu_mem_arena = False  # the arena is faster but reaches the memory ceiling
            o.enable_mem_pattern = True
            return ort.InferenceSession(os.path.join(H, model), o,
                                        providers=[("CPUExecutionProvider", {"arena_extend_strategy": "kSameAsRequested"})])

        if quick:  # MI-GAN: small and fast, rougher on large objects
            s = session("migan.onnx", 4, ort.GraphOptimizationLevel.ORT_ENABLE_BASIC)
        else:
          try:  # prebuilt graph (same weights, already optimised) loads much faster
            s = session("lama_opt.onnx", 4, ort.GraphOptimizationLevel.ORT_DISABLE_ALL)
          except Exception:
            s = session("lama_fp32.onnx", 1, ort.GraphOptimizationLevel.ORT_ENABLE_BASIC)
        if quick:  # takes 8-bit pixels; in its mask 0 marks the hole
            r = s.run(None, {"image": np.rint(img * 255).astype(np.uint8),
                             "mask": np.where(mask > 0.5, 0, 255).astype(np.uint8)})[0][0]
        else:
            r = s.run(None, {"image": img, "mask": mask})[0][0]
        buf = io.BytesIO()
        Image.fromarray(np.clip(r.transpose(1, 2, 0), 0, 255).astype(np.uint8)).save(buf, "PNG", compress_level=3)
    except Exception as e:
        print("erase failed: %s" % type(e).__name__, file=sys.stderr)
        fail("503 Service Unavailable", "The server ran short of memory. Try again.")
    if JOB:   # saved before sending, in case nobody is listening any more
        put(JOB, "png", buf.getvalue())
        drop(JOB, "run")
    out("200 OK", "image/png", buf.getvalue())

main()
