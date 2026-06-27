"""
Package the "I Don't Want It" extension into a zip file ready for Chrome.

Usage:
    uv run package.py          # creates i-dont-want-it-<version>.zip
    python package.py          # same, if pillow is available
"""

import zipfile
import os
import sys
import json
import glob

# Files and directories to include in the zip
# (order doesn't matter — zip has no notion of directory structure here)
INCLUDE = [
    "manifest.json",
    "popup.html",
    "popup.js",
    "content.js",
    "styles.css",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png",
    "_locales/en/messages.json",
    "_locales/zh_TW/messages.json"
]

EXCLUDE = [
    "docs/",
    "generate_icons.py",
    "package.py",
    ".git/",
    "__pycache__/",
    ".hermes/",
    "*.zip",
]

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

def get_extension_version():
    """Read the version string from manifest.json."""
    manifest_path = os.path.join(BASE_DIR, "manifest.json")
    try:
        with open(manifest_path, "r", encoding="utf-8") as f:
            manifest = json.load(f)
            return manifest.get("version", "unknown")
    except Exception as e:
        print(f"Warning: Could not read version from manifest.json ({e}). Defaulting to 'unknown'.")
        return "unknown"

# Dynamically set output name based on manifest version
VERSION = get_extension_version()
OUT_NAME = f"i-dont-want-it-{VERSION}.zip"
OUT_PATH = os.path.join(BASE_DIR, OUT_NAME)


def get_zip_paths():
    """Walk the project directory, yielding (arcname, filepath) pairs
    for files that should be included in the zip."""
    for root, dirs, files in os.walk(BASE_DIR):
        # Skip excluded directories in-place (modifies dirs so os.walk
        # won't descend into them on the next iteration)
        dirs[:] = [
            d
            for d in dirs
            if not any(d == e.rstrip("/") for e in EXCLUDE if e.endswith("/"))
        ]

        for fname in files:
            fpath = os.path.join(root, fname)

            # Build the relative path for use as the zip arcname
            arcname = os.path.relpath(fpath, BASE_DIR)

            # Explicitly exclude patterns
            if any(arcname == e or arcname.startswith(e.rstrip("/") + os.sep) for e in EXCLUDE):
                continue

            # Also skip the output zip itself
            if os.path.abspath(fpath) == os.path.abspath(OUT_PATH):
                continue

            yield arcname, fpath


def patch_popup_html(version):
    """Replace {{version}} placeholder in popup.html with the actual version.
    Returns the original content so it can be restored later."""
    popup_path = os.path.join(BASE_DIR, "popup.html")
    with open(popup_path, "r", encoding="utf-8") as f:
        original = f.read()

    patched = original.replace("{{version}}", version)

    with open(popup_path, "w", encoding="utf-8") as f:
        f.write(patched)

    return original


def restore_popup_html(original_content):
    """Restore popup.html to its original content."""
    popup_path = os.path.join(BASE_DIR, "popup.html")
    with open(popup_path, "w", encoding="utf-8") as f:
        f.write(original_content)


def cleanup_old_zips():
    """Remove any existing i-dont-want-it-*.zip files in the base directory."""
    pattern = os.path.join(BASE_DIR, "i-dont-want-it-*.zip")
    old_zips = glob.glob(pattern)
    for old_zip in old_zips:
        try:
            os.remove(old_zip)
            print(f"Removed old zip: {os.path.basename(old_zip)}")
        except OSError as e:
            print(f"Warning: Could not remove {os.path.basename(old_zip)}: {e}")
    if old_zips:
        print()


def main():
    # Clean up any old zip files first
    cleanup_old_zips()

    # Verify all required files exist before creating the zip
    missing = [f for f in INCLUDE if not os.path.isfile(os.path.join(BASE_DIR, f))]
    if missing:
        print("ERROR: Required files missing:")
        for m in missing:
            print(f"  - {m}")
        sys.exit(1)

    # Patch popup.html with the current version
    original_popup = patch_popup_html(VERSION)
    print(f"Patched popup.html with version: {VERSION}\n")

    try:
        print(f"Packaging extension into {OUT_NAME} ...\n")

        included_count = 0
        with zipfile.ZipFile(OUT_PATH, "w", zipfile.ZIP_DEFLATED) as zf:
            for arcname, fpath in get_zip_paths():
                zf.write(fpath, arcname)
                size_kb = os.path.getsize(fpath) / 1024
                print(f"  + {arcname} ({size_kb:.1f} KB)")
                included_count += 1

        total_size = os.path.getsize(OUT_PATH) / 1024
        print(f"\nDone: {OUT_NAME} ({total_size:.1f} KB, {included_count} files)")

        print(f"""
To load in Chrome:
  1. Go to chrome://extensions/
  2. Enable "Developer mode" (toggle top-right)
  3. Drag {OUT_NAME} onto the page
""")
    finally:
        # Always restore the original popup.html
        restore_popup_html(original_popup)
        print("Restored popup.html to original state.")


if __name__ == "__main__":
    main()