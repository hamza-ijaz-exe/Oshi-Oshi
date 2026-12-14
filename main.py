#!/usr/bin/env python3
"""
Oshi Oshi — Wispbyte entry point.

The game itself is a Node.js 24 service (it uses the built-in node:sqlite).
Wispbyte Python containers do not ship Node, so this wrapper:

  1. makes sure a Node >= 24 runtime exists, downloading the official build
     into .runtime/ on first boot if it does not;
  2. makes sure the app dependencies are installed (npm install --omit=dev);
  3. starts `node server/index.js` and keeps it alive (restart on crash,
     graceful stop on SIGTERM/SIGINT).

Only the Python standard library is used, so requirements.txt stays empty.
"""

import os
import shutil
import signal
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
GAME_DIR = ROOT / "game"
RUNTIME_DIR = ROOT / ".runtime"
NODE_VERSION = os.environ.get("OSHI_NODE_VERSION", "v24.14.1")
MIN_MAJOR = 24
MAX_RESTART_BACKOFF = 60  # seconds
FIRST_BOOT_TIMEOUT = 15 * 60  # downloading node + npm install can be slow


def log(message: str) -> None:
    print(f"[oshi] {message}", flush=True)


def load_dotenv(path: Path = ROOT / ".env") -> int:
    """Merge KEY=VALUE lines from a local .env into os.environ.

    Hosts (Wispbyte included) may also inject variables directly; real
    environment variables always win over the file. .env is gitignored, so
    secrets never reach the public repository.
    """
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return 0
    loaded = 0
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        key, _, value = line.partition("=")
        key = key.strip()
        if not key or key in os.environ:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ[key] = value
        loaded += 1
    return loaded


_DOTENV_LOADED = load_dotenv()
if _DOTENV_LOADED:
    log(f"loaded {_DOTENV_LOADED} variable(s) from .env")


def node_candidates():
    """The node we would use if it is already installed."""
    found = shutil.which("node")
    if found:
        yield found
    if RUNTIME_DIR.exists():
        # Extracted layout is .runtime/node-v24.x.x-<platform>-<arch>/bin/node
        # (and node.exe on Windows), so match by filename rather than by the
        # exact directory name.
        for candidate in sorted(RUNTIME_DIR.rglob("node*")):
            if candidate.is_file() and candidate.name in ("node", "node.exe"):
                yield str(candidate)
    for candidate in (
        Path("/usr/local/bin/node"),
        Path("/usr/bin/node"),
    ):
        if candidate.exists():
            yield str(candidate)


def node_bin_dir(node: str) -> str:
    return str(Path(node).resolve().parent)


def node_major(path: str) -> int:
    try:
        out = subprocess.run(
            [path, "--version"], capture_output=True, text=True, timeout=20
        )
        version = (out.stdout or out.stderr or "").strip().lstrip("vV")
        return int(version.split(".")[0])
    except Exception:
        return 0


def ensure_node() -> str:
    for candidate in node_candidates():
        major = node_major(candidate)
        if major >= MIN_MAJOR:
            log(f"using node {candidate} (major {major})")
            return candidate

    log(f"node >= {MIN_MAJOR} not found — downloading {NODE_VERSION}")
    return str(download_node())


def download_node() -> Path:
    import platform as _platform

    system = sys.platform
    machine = _platform.machine().lower()
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(machine, "x64")

    if system.startswith("linux"):
        platform_tag = f"linux-{arch}"
        archive_name = f"node-{NODE_VERSION}-{platform_tag}.tar.xz"
    elif system == "darwin":
        platform_tag = f"darwin-{arch}"
        archive_name = f"node-{NODE_VERSION}-{platform_tag}.tar.xz"
    elif system == "win32":
        platform_tag = f"win-{arch}"
        archive_name = f"node-{NODE_VERSION}-{platform_tag}.zip"
    else:
        raise RuntimeError(f"Unsupported platform: {system}/{machine}")

    url = f"https://nodejs.org/dist/{NODE_VERSION}/{archive_name}"
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    archive_path = RUNTIME_DIR / archive_name
    log(f"downloading {url}")

    request = urllib.request.Request(url, headers={"User-Agent": "oshi-oshi-deploy"})
    with urllib.request.urlopen(request, timeout=300) as response, open(archive_path, "wb") as handle:
        shutil.copyfileobj(response, handle, length=1024 * 1024)

    log("extracting runtime")
    if archive_path.suffix == ".zip":
        with zipfile.ZipFile(archive_path) as bundle:
            bundle.extractall(RUNTIME_DIR)
    else:
        with tarfile.open(archive_path) as bundle:
            bundle.extractall(RUNTIME_DIR, filter="data")
    archive_path.unlink(missing_ok=True)

    # Node tarballs unpack to <name>/bin/node (or <name>/node.exe on Windows).
    for candidate in RUNTIME_DIR.rglob("node*"):
        if candidate.is_file() and candidate.name in ("node", "node.exe"):
            candidate.chmod(candidate.stat().st_mode | 0o111)
            major = node_major(str(candidate))
            if major >= MIN_MAJOR:
                log(f"runtime ready: {candidate}")
                return candidate
    raise RuntimeError("Node download succeeded but no node binary was found.")


def find_npm_cli(node: str) -> Path | None:
    """Locate npm's JS entry point next to the node we are using.

    Layouts differ: Linux/macOS tarballs keep it at <root>/lib/node_modules/…,
    Windows zips at <root>/node_modules/…, and a system node may sit in <root>/bin.
    """
    node_dir = Path(node).resolve().parent
    for base in (node_dir, node_dir.parent, node_dir.parent.parent):
        for candidate in (
            base / "lib" / "node_modules" / "npm" / "bin" / "npm-cli.js",
            base / "node_modules" / "npm" / "bin" / "npm-cli.js",
        ):
            if candidate.exists():
                return candidate
    return None


def ensure_dependencies(node: str) -> None:
    marker = GAME_DIR / "node_modules" / "express" / "package.json"
    if marker.exists():
        log("dependencies already installed")
        return

    node_path = Path(node).resolve()
    # npm's launcher is a `#!/usr/bin/env node` script, so node's bin dir must
    # be on PATH — otherwise the container reports "env: node: No such file".
    env = {
        **os.environ,
        "PATH": f"{node_bin_dir(node)}{os.pathsep}{os.environ.get('PATH', '')}",
        "npm_config_update_notifier": "false",
    }

    # Prefer invoking npm's JS entry point directly with our own node: that
    # sidesteps shebang resolution entirely.
    npm_cli = find_npm_cli(node)
    if npm_cli:
        command = [str(node_path), str(npm_cli)]
    else:
        npm = shutil.which("npm", path=env["PATH"]) or "npm"
        command = [npm]

    log(f"installing app dependencies ({' '.join(command[-2:])})")
    result = subprocess.run(
        [*command, "install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"],
        cwd=str(GAME_DIR),
        env=env,
        timeout=FIRST_BOOT_TIMEOUT,
    )
    if result.returncode != 0:
        raise RuntimeError(f"npm install failed with exit code {result.returncode}")
    log("dependencies installed")


def server_env(node: str) -> dict:
    env = dict(os.environ)
    env.setdefault("HOST", "0.0.0.0")
    # MODERATION_KEY is intentionally NOT defaulted here: this repo is public,
    # so the moderation password must live only in the host environment
    # (Wispbyte). Without it the game runs normally but moderation login is locked.
    env.setdefault("TRUST_PROXY", "1")
    env.setdefault("NODE_ENV", "production")
    # Wispbyte exposes SERVER_PORT; fall back to PORT / 3000.
    port = env.get("SERVER_PORT") or env.get("PORT") or "3000"
    env["PORT"] = str(port)
    # The native shells are the only clients allowed through the gate.
    env.setdefault("APP_LOCK", "1")
    # Keep the runtime inside the workspace (Wiskbyte disks are usually read-only
    # outside the project directory).
    env.setdefault("TMPDIR", str(ROOT / ".tmp"))
    (ROOT / ".tmp").mkdir(parents=True, exist_ok=True)
    env["PATH"] = f"{node_bin_dir(node)}{os.pathsep}{env.get('PATH', '')}"
    return env


def run_server(node: str) -> int:
    env = server_env(node)
    log(f"starting game server on port {env['PORT']}")
    process = subprocess.Popen([node, "server/index.js"], cwd=str(GAME_DIR), env=env)

    stopping = {"flag": False}

    def forward(signum, _frame):
        stopping["flag"] = True
        log(f"received signal {signum}, stopping server")
        try:
            process.send_signal(signal.SIGTERM)
        except Exception:
            process.terminate()

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, forward)
        except Exception:
            pass

    while not stopping["flag"]:
        code = process.wait()
        if stopping["flag"]:
            break
        log(f"server exited with code {code}; restarting in 3s")
        time.sleep(3)
        process = subprocess.Popen([node, "server/index.js"], cwd=str(GAME_DIR), env=env)

    return process.returncode or 0


def main() -> int:
    log(f"workspace: {ROOT}")
    attempts = 0
    while True:
        attempts += 1
        started = time.time()
        try:
            node = ensure_node()
            ensure_dependencies(node)
        except Exception as error:  # noqa: BLE001 - surface the reason and retry
            log(f"bootstrap failed: {error}")
            if attempts >= 5:
                log("giving up after 5 bootstrap attempts")
                return 1
            delay = min(60, 15 * attempts)
            log(f"retrying bootstrap in {delay}s")
            time.sleep(delay)
            continue

        log(f"bootstrap finished in {time.time() - started:.1f}s")
        return run_server(node)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
