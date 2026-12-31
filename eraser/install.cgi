#!/usr/bin/python3
"""One-time installer for shared hosting with no shell: open it in a browser with your setup key.
It puts the Python libraries in ./lib, downloads the two models, builds the fast-loading copy of
LaMa, then deletes itself. Safe to reload if a step fails: finished steps are skipped."""
import hashlib, hmac, json, os, subprocess, sys, urllib.request
from urllib.parse import parse_qs

H = os.path.dirname(os.environ.get("SCRIPT_FILENAME") or os.path.abspath(__file__))
LIB = os.path.join(H, "lib")
PACKAGES = ["onnxruntime==1.32.0", "numpy==2.5.5", "pillow==13.0.0"]
FILES = [  # (where, url, sha256)
    ("lama_fp32.onnx", "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
     "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6"),
    ("migan.onnx", "https://huggingface.co/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx",
     "6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b"),
    ("static/heic2any.min.js", "https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js",
     "0963cfa50e9e1e7e6af929a40a81e3e898a673f1270eafa6917dd137e4968164"),
]
# Same weights, graph optimised once and saved, so every later request loads it much faster.
OPTIMISE = """
import sys; sys.path.insert(0, sys.argv[1])
import onnxruntime as ort
o = ort.SessionOptions()
o.intra_op_num_threads = 4
o.log_severity_level = 4
o.add_session_config_entry("session.disable_prepacking", "1")
o.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
o.enable_cpu_mem_arena = False
o.optimized_model_filepath = sys.argv[3]
ort.InferenceSession(sys.argv[2], o, providers=["CPUExecutionProvider"])
"""

def say(*a):
    print(*a, flush=True)

def digest(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

def run(cmd):
    env = dict(os.environ, HOME=os.path.join(H, "data"), TMPDIR=os.path.join(H, "data"),
               MALLOC_ARENA_MAX="1", OMP_NUM_THREADS="1")
    r = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if r.returncode:
        say(r.stdout[-3000:])
        sys.exit("That step failed (exit %d)." % r.returncode)

def main():
    with open(os.path.join(H, "data", "config.json")) as f:
        setup = json.load(f).get("setup", "")
    token = parse_qs(os.environ.get("QUERY_STRING", "")).get("t", [""])[0]
    ok = setup and hmac.compare_digest(hashlib.sha256(token.encode()).hexdigest(), setup)
    print("Status: %s\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\n\r" % ("200 OK" if ok else "404 Not Found"))
    sys.stdout.flush()
    if not ok:
        return say("Not found")

    marker = os.path.join(LIB, ".installed")
    if not os.path.exists(marker):
        say("Installing Python libraries...")
        run([sys.executable, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check",
             "--only-binary=:all:", "--upgrade", "-q", "--target", LIB] + PACKAGES)
        open(marker, "w").close()

    for name, url, want in FILES:
        path = os.path.join(H, name)
        if os.path.exists(path) and digest(path) == want:
            continue
        say("Downloading", name, "...")
        urllib.request.urlretrieve(url, path + ".part")
        if digest(path + ".part") != want:
            os.unlink(path + ".part")
            sys.exit("Checksum mismatch for " + name + ". Nothing installed from it.")
        os.replace(path + ".part", path)
        os.chmod(path, 0o644 if name.startswith("static/") else 0o604)

    opt = os.path.join(H, "lama_opt.onnx")
    if not os.path.exists(opt):
        say("Building the fast-loading model...")
        run([sys.executable, "-c", OPTIMISE, LIB, os.path.join(H, "lama_fp32.onnx"), opt + ".part"])
        os.replace(opt + ".part", opt)

    os.unlink(os.path.abspath(__file__))
    say("Done. install.cgi has deleted itself. Now set your password at ./?a=setup&t=YOUR-KEY")

main()
