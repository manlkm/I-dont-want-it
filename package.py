"""
Package the "I Don't Want It" extension into zip files ready for Chrome and Firefox.

Usage:
    uv run package.py          # creates i-dont-want-it-chrome-<version>.zip & i-dont-want-it-firefox-<version>.zip
    python package.py          # same, if pillow is available
    python package.py --lint   # also run Mozilla's web-ext linter (Firefox)
"""

import zipfile
import os
import sys
import json
import glob
import shutil
import subprocess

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
    # Everything not in INCLUDE is excluded by construction; this list is
    # kept only as documentation of files that deliberately never ship.
    "docs/",
    "generate_icons.py",
    "package.py",
    ".git/",
    ".claude/",
    "icons/cover.png",
    "README.md",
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


def _find_npx():
    """Locate the npx executable. shutil.which() covers the normal case;
    the fallbacks handle shells (e.g. Python launched outside a Node-aware
    profile on Windows) where PATH lacks the Node.js directory."""
    found = shutil.which("npx") or shutil.which("npx.cmd")
    if found:
        return found
    candidates = []
    for var in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA", "APPDATA"):
        base = os.environ.get(var)
        if base:
            candidates.append(os.path.join(base, "nodejs", "npx.cmd"))
            candidates.append(os.path.join(base, "npm", "npx.cmd"))
    candidates.append("/usr/local/bin/npx")
    candidates.append("/usr/bin/npx")
    for c in candidates:
        if os.path.isfile(c):
            return c
    return None


def lint_firefox(zip_path):
    """Run Mozilla's web-ext linter against the built zip to catch
    Firefox-specific manifest/API issues before publishing to AMO.

    Uses `npx web-ext lint`, which fetches web-ext on demand if it isn't
    installed. Returns True if the lint passed (or was skipped), False on
    lint errors so the caller can exit non-zero.
    """
    npx = _find_npx()
    if not npx:
        print("\nSkipping Firefox lint: npx (Node.js) not found on PATH.")
        print("Install Node.js and re-run with --lint to validate for Firefox.")
        return True

    print("\nRunning Firefox lint (npx web-ext lint) ...\n")
    # web-ext lints a source dir, not a zip, so unpack the built zip to a
    # temp dir and lint that — this validates exactly what ships.
    lint_dir = os.path.join(BASE_DIR, ".weblint")
    if os.path.isdir(lint_dir):
        shutil.rmtree(lint_dir)
    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(lint_dir)

    try:
        result = subprocess.run(
            [npx, "--yes", "web-ext", "lint",
             "--source-dir", lint_dir,
             "--warnings-as-errors"],
            cwd=BASE_DIR,
        )
        if result.returncode == 0:
            print("\nFirefox lint passed.")
            return True
        print("\nFirefox lint reported issues (see output above).")
        return False
    except Exception as e:
        print(f"\nWarning: could not run web-ext lint ({e}). Skipping.")
        return True
    finally:
        shutil.rmtree(lint_dir, ignore_errors=True)


def package_for_browser(browser_type, out_path, out_name):
    """Package the extension for a specific browser, modifying manifest.json dynamically."""
    print(f"Packaging {browser_type.capitalize()} extension into {out_name} ...")
    
    # Read the fresh manifest.json
    manifest_path = os.path.join(BASE_DIR, "manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    # Chrome-specific cleanup: Remove Firefox-only keys
    if browser_type == "chrome":
        manifest.pop("browser_specific_settings", None)
        manifest.pop("data_collection_permissions", None)
        
    included_count = 0
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        # Build strictly from the INCLUDE allowlist
        for arcname in INCLUDE:
            if arcname == "manifest.json":
                # Write the dynamically modified manifest.json as a string
                manifest_str = json.dumps(manifest, indent=2, ensure_ascii=False)
                zf.writestr(arcname, manifest_str)
                size_kb = len(manifest_str.encode('utf-8')) / 1024
                print(f"  + {arcname} (dynamically generated) ({size_kb:.1f} KB)")
                included_count += 1
            else:
                fpath = os.path.join(BASE_DIR, arcname)
                zf.write(fpath, arcname)
                size_kb = os.path.getsize(fpath) / 1024
                print(f"  + {arcname} ({size_kb:.1f} KB)")
                included_count += 1

    total_size = os.path.getsize(out_path) / 1024
    print(f"  -> Done: {out_name} ({total_size:.1f} KB, {included_count} files)\n")


def main():
    run_lint = "--lint" in sys.argv[1:]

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
    
    chrome_out_name = f"i-dont-want-it-chrome-{VERSION}.zip"
    firefox_out_name = f"i-dont-want-it-firefox-{VERSION}.zip"
    chrome_out_path = os.path.join(BASE_DIR, chrome_out_name)
    firefox_out_path = os.path.join(BASE_DIR, firefox_out_name)

    try:
        # Package for Chrome
        package_for_browser("chrome", chrome_out_path, chrome_out_name)
        
        # Package for Firefox
        package_for_browser("firefox", firefox_out_path, firefox_out_name)

        print(f"""
To load in Chrome:
  1. Go to chrome://extensions/
  2. Enable "Developer mode" (toggle top-right)
  3. Drag {chrome_out_name} onto the page

To load in Firefox (temporary, for testing):
  1. Go to about:debugging#/runtime/this-firefox
  2. Click "Load Temporary Add-on..."
  3. Select the manifest.json inside {firefox_out_name}
     (or run `npx web-ext run` from the project root)
""")
    finally:
        # Always restore the original popup.html
        restore_popup_html(original_popup)
        print("Restored popup.html to original state.")

    # Validate the built Firefox zip specifically
    if run_lint:
        if not lint_firefox(firefox_out_path):
            sys.exit(1)


if __name__ == "__main__":
    main()