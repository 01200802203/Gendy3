import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "dist-export"
OUT_ZIP = OUT_DIR / "gendy-platform.zip"

EXCLUDE_DIRS = {
    "node_modules",
    ".git",
    "dist",
    "dist-export",
    "data",
    ".wrangler",
    ".vite",
    "__pycache__",
}

EXCLUDE_FILES = {
    ".env",
    ".env.local",
    ".env.production",
    "gendy-platform.zip",
}

EXCLUDE_EXTS = {".sqlite", ".sqlite-wal", ".sqlite-shm", ".db", ".log", ".pyc"}


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    added = 0
    with zipfile.ZipFile(OUT_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for dirpath, dirnames, filenames in os.walk(ROOT):
            rel_dir = Path(dirpath).relative_to(ROOT)
            dirnames[:] = sorted(d for d in dirnames if d not in EXCLUDE_DIRS)
            for fname in sorted(filenames):
                if fname in EXCLUDE_FILES:
                    continue
                if Path(fname).suffix.lower() in EXCLUDE_EXTS:
                    continue
                full_path = Path(dirpath) / fname
                arcname = str(rel_dir / fname) if str(rel_dir) != "." else fname
                zf.write(full_path, arcname=arcname)
                added += 1
    print(f"Created {OUT_ZIP} ({added} files, {OUT_ZIP.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
