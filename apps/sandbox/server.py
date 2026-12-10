"""Network-less DataChat Python skill sandbox daemon.

Listens on a Unix Domain Socket (preferred in Docker Compose with `network_mode: none`)
or HTTP (for K8s / isolated internal networks). Executes one job at a time under a
strict serial lock and wipes the temporary jobs directory before and after every job.
"""

from __future__ import annotations

import base64
import hmac
import http.server
from http.server import BaseHTTPRequestHandler
import importlib.util
import json
import math
import os
import shutil
import signal
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any


JOBS_ROOT = Path(os.environ.get("SANDBOX_JOBS_DIR") or os.path.join(tempfile.gettempdir(), "datachat-sandbox-jobs"))
MAX_REQUEST_BYTES = int(os.environ.get("SANDBOX_MAX_REQUEST_BYTES", str(36 * 1024 * 1024)))
MAX_RAW_FILES_BYTES = int(os.environ.get("SANDBOX_MAX_RAW_FILES_BYTES", str(24 * 1024 * 1024)))
ALLOWED_RAW_FILE_TYPES = {"xlsx", "csv"}
MAX_TIMEOUT_MS = int(os.environ.get("SANDBOX_MAX_TIMEOUT_MS", "60000"))
DEFAULT_TIMEOUT_MS = int(os.environ.get("SANDBOX_DEFAULT_TIMEOUT_MS", "15000"))
SANDBOX_MEM_MB = int(os.environ.get("SANDBOX_MEM_MB", "768"))
MAX_STDIO_BYTES = int(os.environ.get("SANDBOX_MAX_STDIO_BYTES", "16384"))
MAX_SUMMARY_BYTES = int(os.environ.get("SANDBOX_MAX_SUMMARY_BYTES", "16384"))
MAX_COLUMNS_BYTES = int(os.environ.get("SANDBOX_MAX_COLUMNS_BYTES", "65536"))
DEFAULT_MAX_OUTPUT_BYTES = int(os.environ.get("SANDBOX_MAX_OUTPUT_BYTES", str(20 * 1024 * 1024)))
DEFAULT_MAX_OUTPUT_ROWS = int(os.environ.get("SANDBOX_MAX_OUTPUT_ROWS", "50000"))
DEFAULT_MAX_IMAGES = int(os.environ.get("SANDBOX_MAX_IMAGES", "4"))
HARD_MAX_IMAGES = 8
DEFAULT_MAX_IMAGE_BYTES = int(os.environ.get("SANDBOX_MAX_IMAGE_BYTES", str(2 * 1024 * 1024)))
HARD_MAX_IMAGE_BYTES = 5 * 1024 * 1024
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
SANDBOX_TOKEN = os.environ.get("SANDBOX_TOKEN", "")
RUNNER_EXEC_PATH = str(Path(__file__).resolve().with_name("runner_exec.py"))

EXEC_LOCK = threading.Lock()


def _truncate_utf8(raw: bytes, limit: int) -> str:
    if len(raw) <= limit:
        return raw.decode("utf-8", errors="replace")
    return raw[:limit].decode("utf-8", errors="replace") + "\n...[truncated]"


def _wipe_jobs_root(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    for child in root.iterdir():
        try:
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child, ignore_errors=True)
            else:
                child.unlink(missing_ok=True)
        except OSError:
            pass


def _kill_process_tree(proc: subprocess.Popen[bytes]) -> None:
    try:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            proc.kill()
    except OSError:
        try:
            proc.kill()
        except OSError:
            pass


def _client_disconnected(conn: socket.socket | None) -> bool:
    if not isinstance(conn, socket.socket) or not hasattr(socket, "MSG_PEEK") or not hasattr(socket, "MSG_DONTWAIT"):
        return False
    try:
        peek = conn.recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT)
        return peek == b""
    except BlockingIOError:
        return False
    except OSError:
        return True


def _safe_alias(alias: str) -> bool:
    if not alias or len(alias) > 32:
        return False
    return all(c.isalnum() or c in ("-", "_") for c in alias) and alias[0].isalpha()


def _png_dimensions(raw: bytes) -> tuple[int, int] | None:
    if len(raw) < 24 or raw[:8] != PNG_MAGIC:
        return None
    if raw[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", raw[16:24])
    if width <= 0 or height <= 0:
        return None
    return width, height


def _collect_charts(charts_dir: Path, max_images: int, max_image_bytes: int) -> tuple[list[dict[str, Any]], str | None]:
    if max_images <= 0 or not charts_dir.exists() or charts_dir.is_symlink() or not charts_dir.is_dir():
        return [], None

    titles: dict[str, str] = {}
    manifest_path = charts_dir / "manifest.json"
    if manifest_path.is_file() and not manifest_path.is_symlink():
        try:
            raw_manifest = manifest_path.read_bytes()
            if len(raw_manifest) <= MAX_SUMMARY_BYTES:
                parsed_manifest = json.loads(raw_manifest.decode("utf-8"))
                if isinstance(parsed_manifest, dict):
                    for key, value in parsed_manifest.items():
                        if isinstance(key, str) and isinstance(value, str) and value.strip():
                            titles[key] = value.strip()[:120]
                        elif isinstance(key, str) and isinstance(value, dict):
                            t = value.get("title")
                            if isinstance(t, str) and t.strip():
                                titles[key] = t.strip()[:120]
        except Exception:
            pass

    png_files = sorted(
        (
            entry
            for entry in charts_dir.iterdir()
            if not entry.is_symlink() and entry.is_file() and entry.suffix.lower() == ".png"
        ),
        key=lambda p: p.name,
    )

    images: list[dict[str, Any]] = []
    for entry in png_files[:max_images]:
        raw = entry.read_bytes()
        if len(raw) > max_image_bytes:
            return [], f"图表文件 {entry.name} 超过单图大小上限（{max_image_bytes} 字节）"
        if not raw.startswith(PNG_MAGIC):
            return [], f"图表文件 {entry.name} 不是合法的 PNG 图片"
        title = titles.get(entry.name) or titles.get(entry.stem) or entry.stem
        item: dict[str, Any] = {
            "filename": entry.name,
            "title": title,
            "mimeType": "image/png",
            "dataBase64": base64.b64encode(raw).decode("ascii"),
            "sizeBytes": len(raw),
        }
        dims = _png_dimensions(raw)
        if dims is not None:
            item["width"], item["height"] = dims
        images.append(item)

    return images, None


def _execute_job(payload: dict[str, Any], conn: socket.socket | None = None) -> tuple[int, dict[str, Any]]:
    script_code = payload.get("scriptCode")
    if not isinstance(script_code, str) or not script_code.strip():
        return 400, {"error": {"code": "VALIDATION", "message": "scriptCode 不能为空"}}

    raw_inputs = payload.get("inputs") or []
    raw_files = payload.get("rawFiles") or []
    if (
        not isinstance(raw_inputs, list)
        or not isinstance(raw_files, list)
        or len(raw_inputs) + len(raw_files) > 5
    ):
        return 400, {"error": {"code": "VALIDATION", "message": "inputs 与 rawFiles 总数最多支持 5 个"}}

    params = payload.get("params")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        return 400, {"error": {"code": "VALIDATION", "message": "params 必须为 JSON 对象"}}
    params_json = json.dumps(params, ensure_ascii=False)
    if len(params_json.encode("utf-8")) > 16384:
        return 400, {"error": {"code": "VALIDATION", "message": "params 超过 16 KB 上限"}}

    timeout_ms = payload.get("timeoutMs", DEFAULT_TIMEOUT_MS)
    if not isinstance(timeout_ms, int) or timeout_ms < 500 or timeout_ms > MAX_TIMEOUT_MS:
        timeout_ms = min(max(500, int(timeout_ms) if isinstance(timeout_ms, (int, float)) else DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS)

    max_output_bytes = payload.get("maxOutputBytes", DEFAULT_MAX_OUTPUT_BYTES)
    if not isinstance(max_output_bytes, int) or max_output_bytes <= 0:
        max_output_bytes = DEFAULT_MAX_OUTPUT_BYTES
    max_output_bytes = min(max_output_bytes, DEFAULT_MAX_OUTPUT_BYTES)

    max_output_rows = payload.get("maxOutputRows", DEFAULT_MAX_OUTPUT_ROWS)
    if not isinstance(max_output_rows, int) or max_output_rows <= 0:
        max_output_rows = DEFAULT_MAX_OUTPUT_ROWS
    max_output_rows = min(max_output_rows, DEFAULT_MAX_OUTPUT_ROWS)

    max_images = payload.get("maxImages", DEFAULT_MAX_IMAGES)
    if not isinstance(max_images, int) or max_images < 0:
        max_images = DEFAULT_MAX_IMAGES
    max_images = min(max_images, HARD_MAX_IMAGES)

    max_image_bytes = payload.get("maxImageBytes", DEFAULT_MAX_IMAGE_BYTES)
    if not isinstance(max_image_bytes, int) or max_image_bytes <= 0:
        max_image_bytes = DEFAULT_MAX_IMAGE_BYTES
    max_image_bytes = min(max_image_bytes, HARD_MAX_IMAGE_BYTES)

    with EXEC_LOCK:
        _wipe_jobs_root(JOBS_ROOT)
        job_dir = JOBS_ROOT / f"job-{uuid.uuid4().hex}"
        inputs_dir = job_dir / "inputs"
        output_dir = job_dir / "output"
        charts_dir = output_dir / "charts"
        tmp_dir = job_dir / "tmp"
        mpl_dir = tmp_dir / "mplconfig"
        script_file = job_dir / "script.py"

        try:
            inputs_dir.mkdir(parents=True, exist_ok=True)
            output_dir.mkdir(parents=True, exist_ok=True)
            charts_dir.mkdir(parents=True, exist_ok=True)
            tmp_dir.mkdir(parents=True, exist_ok=True)
            mpl_dir.mkdir(parents=True, exist_ok=True)

            manifest_inputs: dict[str, Any] = {}
            seen_aliases: set[str] = set()
            for item in raw_inputs:
                if not isinstance(item, dict):
                    return 400, {"error": {"code": "VALIDATION", "message": "input 条目无效"}}
                alias = item.get("alias")
                jsonl = item.get("jsonl")
                columns = item.get("columns", [])
                row_count = item.get("rowCount", 0)
                if not isinstance(alias, str) or not _safe_alias(alias) or alias in seen_aliases:
                    return 400, {"error": {"code": "VALIDATION", "message": f"非法的输入别名: {alias}"}}
                if not isinstance(jsonl, str):
                    return 400, {"error": {"code": "VALIDATION", "message": f"输入 {alias} 缺少 jsonl"}}
                seen_aliases.add(alias)
                rel = f"{alias}.jsonl"
                data_path = inputs_dir / rel
                data_path.write_text(jsonl, encoding="utf-8")
                if os.name == "posix":
                    os.chmod(data_path, 0o400)
                manifest_inputs[alias] = {
                    "path": f"inputs/{rel}",
                    "columns": columns,
                    "rowCount": row_count,
                    "truncated": bool(item.get("truncated", False)),
                }

            manifest_files: dict[str, Any] = {}
            total_raw_bytes = 0
            for item in raw_files:
                if not isinstance(item, dict):
                    return 400, {"error": {"code": "VALIDATION", "message": "rawFiles 条目无效"}}
                alias = item.get("alias")
                file_type = item.get("fileType")
                data_b64 = item.get("dataBase64")
                if not isinstance(alias, str) or not _safe_alias(alias) or alias in seen_aliases:
                    return 400, {"error": {"code": "VALIDATION", "message": f"非法的原始文件别名: {alias}"}}
                if not isinstance(file_type, str) or file_type not in ALLOWED_RAW_FILE_TYPES:
                    return 400, {"error": {"code": "VALIDATION", "message": f"不支持的原始文件类型: {file_type}"}}
                if not isinstance(data_b64, str) or not data_b64:
                    return 400, {"error": {"code": "VALIDATION", "message": f"原始文件 {alias} 缺少 dataBase64"}}
                try:
                    raw_bytes = base64.b64decode(data_b64, validate=True)
                except Exception:
                    return 400, {"error": {"code": "VALIDATION", "message": f"原始文件 {alias} 的 Base64 数据无效"}}
                total_raw_bytes += len(raw_bytes)
                if total_raw_bytes > MAX_RAW_FILES_BYTES:
                    return 413, {"error": {"code": "PAYLOAD_TOO_LARGE", "message": "原始文件总体积超过沙箱上限"}}
                seen_aliases.add(alias)
                rel = f"{alias}.{file_type}"
                raw_path = inputs_dir / rel
                raw_path.write_bytes(raw_bytes)
                if os.name == "posix":
                    os.chmod(raw_path, 0o400)
                orig_name = item.get("originalFileName")
                manifest_files[alias] = {
                    "path": f"inputs/{rel}",
                    "originalFileName": orig_name if isinstance(orig_name, str) and orig_name else rel,
                    "fileType": file_type,
                    "sizeBytes": len(raw_bytes),
                }

            manifest_path = inputs_dir / "manifest.json"
            manifest_path.write_text(
                json.dumps(
                    {"params": params, "inputs": manifest_inputs, "files": manifest_files},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            script_file.write_text(script_code, encoding="utf-8")
            if os.name == "posix":
                os.chmod(manifest_path, 0o400)
                os.chmod(script_file, 0o400)

            cpu_sec = max(1, math.ceil(timeout_ms / 1000))
            max_fsize = max_output_bytes + 1024 * 1024
            clean_env = {
                "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
                "HOME": str(tmp_dir),
                "TMPDIR": str(tmp_dir),
                "TEMP": str(tmp_dir),
                "TMP": str(tmp_dir),
                "LC_ALL": "C.UTF-8",
                "LANG": "C.UTF-8",
                "PYTHONDONTWRITEBYTECODE": "1",
                "PYTHONNOUSERSITE": "1",
                "PYTHONUNBUFFERED": "1",
                "OPENBLAS_NUM_THREADS": "1",
                "OMP_NUM_THREADS": "1",
                "MKL_NUM_THREADS": "1",
                "NUMEXPR_NUM_THREADS": "1",
                "VECLIB_MAXIMUM_THREADS": "1",
                "LOKY_MAX_CPU_COUNT": "1",
                "DC_INPUT_DIR": str(inputs_dir),
                "DC_OUTPUT_DIR": str(output_dir),
                "DC_CHARTS_DIR": str(charts_dir),
                "DC_PARAMS_JSON": params_json,
                "MPLBACKEND": "Agg",
                "MPLCONFIGDIR": str(mpl_dir),
            }

            started = time.monotonic()
            stdout_path = tmp_dir / "_stdout.log"
            stderr_path = tmp_dir / "_stderr.log"

            with open(stdout_path, "wb") as out_f, open(stderr_path, "wb") as err_f:
                proc = subprocess.Popen(
                    [
                        sys.executable,
                        "-I",
                        RUNNER_EXEC_PATH,
                        str(job_dir),
                        str(script_file),
                        str(cpu_sec),
                        str(SANDBOX_MEM_MB),
                        str(max_fsize),
                    ],
                    cwd=str(job_dir),
                    env=clean_env,
                    stdin=subprocess.DEVNULL,
                    stdout=out_f,
                    stderr=err_f,
                    start_new_session=(os.name == "posix"),
                )

                deadline = started + (timeout_ms / 1000.0)
                status = "ok"
                exit_code: int | None = None

                while True:
                    exit_code = proc.poll()
                    if exit_code is not None:
                        break
                    if _client_disconnected(conn):
                        _kill_process_tree(proc)
                        proc.wait()
                        return 499, {"status": "aborted", "error": "client disconnected"}
                    if time.monotonic() >= deadline:
                        _kill_process_tree(proc)
                        proc.wait()
                        status = "timeout"
                        exit_code = -1
                        break
                    time.sleep(0.05)

            duration_ms = int((time.monotonic() - started) * 1000)
            stdout_raw = stdout_path.read_bytes()[: MAX_STDIO_BYTES + 1]
            stderr_raw = stderr_path.read_bytes()[: MAX_STDIO_BYTES + 1]
            stdout_text = _truncate_utf8(stdout_raw, MAX_STDIO_BYTES)
            stderr_text = _truncate_utf8(stderr_raw, MAX_STDIO_BYTES)

            if status == "timeout":
                return 200, {
                    "status": "timeout",
                    "exitCode": exit_code,
                    "durationMs": duration_ms,
                    "stdout": stdout_text,
                    "stderr": stderr_text,
                    "error": f"脚本执行超时（超过 {timeout_ms} ms 上限）",
                }

            if exit_code != 0:
                return 200, {
                    "status": "error",
                    "exitCode": exit_code,
                    "durationMs": duration_ms,
                    "stdout": stdout_text,
                    "stderr": stderr_text,
                    "error": f"脚本执行失败（退出码 {exit_code}）",
                }

            summary: Any = None
            summary_path = output_dir / "summary.json"
            if summary_path.is_file() and not summary_path.is_symlink():
                raw_sum = summary_path.read_bytes()
                if len(raw_sum) > MAX_SUMMARY_BYTES:
                    return 200, {
                        "status": "error",
                        "exitCode": 0,
                        "durationMs": duration_ms,
                        "stdout": stdout_text,
                        "stderr": stderr_text,
                        "error": "output/summary.json 超过 16 KB 上限",
                    }
                try:
                    summary = json.loads(raw_sum.decode("utf-8"))
                except Exception as exc:
                    return 200, {
                        "status": "error",
                        "exitCode": 0,
                        "durationMs": duration_ms,
                        "stdout": stdout_text,
                        "stderr": stderr_text,
                        "error": f"output/summary.json 不是合法 JSON: {exc}",
                    }

            columns: Any = None
            columns_path = output_dir / "columns.json"
            if columns_path.is_file() and not columns_path.is_symlink():
                raw_cols = columns_path.read_bytes()
                if len(raw_cols) > MAX_COLUMNS_BYTES:
                    return 200, {
                        "status": "error",
                        "exitCode": 0,
                        "durationMs": duration_ms,
                        "stdout": stdout_text,
                        "stderr": stderr_text,
                        "error": "output/columns.json 超过 64 KB 上限",
                    }
                try:
                    columns = json.loads(raw_cols.decode("utf-8"))
                except Exception as exc:
                    return 200, {
                        "status": "error",
                        "exitCode": 0,
                        "durationMs": duration_ms,
                        "stdout": stdout_text,
                        "stderr": stderr_text,
                        "error": f"output/columns.json 不是合法 JSON: {exc}",
                    }

            result_jsonl: str | None = None
            output_truncated = False
            result_path = output_dir / "result.jsonl"
            if result_path.is_file() and not result_path.is_symlink():
                collected: list[str] = []
                total_bytes = 0
                with open(result_path, "r", encoding="utf-8", errors="strict") as f:
                    for line in f:
                        stripped = line.rstrip("\r\n")
                        if not stripped:
                            continue
                        if len(collected) >= max_output_rows:
                            output_truncated = True
                            break
                        line_bytes = len(stripped.encode("utf-8")) + 1
                        if total_bytes + line_bytes > max_output_bytes:
                            output_truncated = True
                            break
                        collected.append(stripped)
                        total_bytes += line_bytes
                result_jsonl = "\n".join(collected)

            images, image_err = _collect_charts(charts_dir, max_images, max_image_bytes)
            if image_err is not None:
                return 200, {
                    "status": "error",
                    "exitCode": 0,
                    "durationMs": duration_ms,
                    "stdout": stdout_text,
                    "stderr": stderr_text,
                    "error": image_err,
                }

            return 200, {
                "status": "ok",
                "exitCode": 0,
                "durationMs": duration_ms,
                "stdout": stdout_text,
                "stderr": stderr_text,
                "summary": summary,
                "columns": columns,
                "resultJsonl": result_jsonl,
                "truncated": output_truncated,
                "images": images,
            }
        finally:
            _wipe_jobs_root(JOBS_ROOT)


class handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _send_json(self, code: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except OSError:
            pass

    def _authorized(self) -> bool:
        if not SANDBOX_TOKEN:
            return True
        auth = self.headers.get("Authorization", "")
        expected = f"Bearer {SANDBOX_TOKEN}"
        return hmac.compare_digest(auth, expected)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path != "/health":
            self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "not found"}})
            return
        if not self._authorized():
            self._send_json(401, {"error": {"code": "UNAUTHORIZED", "message": "unauthorized"}})
            return
        packages = [
            pkg
            for pkg in ("numpy", "pandas", "scipy", "statsmodels", "sklearn", "matplotlib", "openpyxl", "xlrd")
            if importlib.util.find_spec(pkg) is not None
        ]
        self._send_json(200, {"ok": True, "python": sys.version.split()[0], "packages": packages})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path != "/execute":
            self._send_json(404, {"error": {"code": "NOT_FOUND", "message": "not found"}})
            return
        if not self._authorized():
            self._send_json(401, {"error": {"code": "UNAUTHORIZED", "message": "unauthorized"}})
            return

        length_hdr = self.headers.get("Content-Length")
        if not length_hdr or not length_hdr.isdigit():
            self._send_json(400, {"error": {"code": "VALIDATION", "message": "缺少合法 Content-Length"}})
            return
        length = int(length_hdr)
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self._send_json(413, {"error": {"code": "PAYLOAD_TOO_LARGE", "message": "请求体超过上限"}})
            return

        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": {"code": "VALIDATION", "message": "请求体不是合法 JSON"}})
            return
        if not isinstance(payload, dict):
            self._send_json(400, {"error": {"code": "VALIDATION", "message": "请求体必须为 JSON 对象"}})
            return

        code, body = _execute_job(payload, getattr(self, "connection", None))
        self._send_json(code, body)


SandboxHandler = handler


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


if hasattr(socketserver, "UnixStreamServer"):
    class ThreadingUnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
        daemon_threads = True


def serve() -> None:
    _wipe_jobs_root(JOBS_ROOT)
    socket_path = os.environ.get("SANDBOX_SOCKET_PATH", "").strip()
    if socket_path and hasattr(socketserver, "UnixStreamServer"):
        sock = Path(socket_path)
        sock.parent.mkdir(parents=True, exist_ok=True)
        if sock.exists():
            sock.unlink()
        server = ThreadingUnixServer(socket_path, SandboxHandler)
        os.chmod(socket_path, 0o666)
    else:
        host = os.environ.get("SANDBOX_HOST", "127.0.0.1")
        port = int(os.environ.get("SANDBOX_PORT", "8090"))
        server = ThreadingHTTPServer((host, port), SandboxHandler)

    def _shutdown(_signum: int, _frame: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _shutdown)
    signal.signal(signal.SIGINT, _shutdown)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        _wipe_jobs_root(JOBS_ROOT)


if __name__ == "__main__":
    serve()
