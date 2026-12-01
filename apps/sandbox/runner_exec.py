"""Isolated child entry point for executing a single approved skill script."""

import os
import runpy
import sys


def _apply_rlimits(cpu_sec: int, _mem_mb: int, max_fsize: int) -> None:
    try:
        import resource
    except ImportError:
        return

    cpu_limit = max(1, cpu_sec)
    resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
    resource.setrlimit(resource.RLIMIT_FSIZE, (max_fsize, max_fsize))

    # Do not set RLIMIT_NPROC (measured host-wide per UID on Linux, so it collides with
    # other processes/containers sharing a numeric UID and causes EAGAIN on thread start)
    # or RLIMIT_AS (caps virtual address space rather than RSS, breaking OpenBLAS/matplotlib
    # pthread allocations with ENOMEM). Docker cgroups enforce true per-container pids_limit
    # and physical mem_limit.
    soft_nofile, hard_nofile = resource.getrlimit(resource.RLIMIT_NOFILE)
    target_nofile = 256 if hard_nofile < 0 else min(256, hard_nofile)
    if target_nofile > 0:
        try:
            resource.setrlimit(
                resource.RLIMIT_NOFILE,
                (target_nofile, hard_nofile if hard_nofile >= 0 else target_nofile),
            )
        except (ValueError, OSError):
            if soft_nofile > 0:
                pass


def main() -> int:
    if len(sys.argv) != 6:
        sys.stderr.write("usage: runner_exec.py <job_dir> <script_path> <cpu_sec> <mem_mb> <max_fsize>\n")
        return 2

    job_dir = os.path.abspath(sys.argv[1])
    script_path = os.path.abspath(sys.argv[2])
    cpu_sec = int(sys.argv[3])
    mem_mb = int(sys.argv[4])
    max_fsize = int(sys.argv[5])

    sys.dont_write_bytecode = True
    os.chdir(job_dir)
    _apply_rlimits(cpu_sec, mem_mb, max_fsize)

    # Do not expose the runner's own argv or internal directory on sys.path.
    sys.argv = [script_path]
    script_dir = os.path.dirname(script_path)
    sys.path[:] = [p for p in sys.path if p and os.path.abspath(p) != os.path.abspath(os.path.dirname(__file__))]
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)

    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        plt.rcParams["font.sans-serif"] = [
            "WenQuanYi Zen Hei",
            "SimHei",
            "Microsoft YaHei",
            "PingFang SC",
            "DejaVu Sans",
        ]
        plt.rcParams["axes.unicode_minus"] = False
    except Exception:
        pass

    runpy.run_path(script_path, run_name="__main__")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
