#!/usr/bin/env python3
"""Rebuild the site's art from the station's own music library.

For every audio file in the library, the cover is taken from, in order:
  1. the art embedded in the file (front cover first), then
  2. an image in the album's folder (cover.*, folder.*, front.*, albumart*,
     album.*; otherwise the largest image in that folder).

Each distinct cover is saved once as a 600x600 WebP in art/library/, and
art-manifest.json gets one entry per track, keyed by the same artist and
title tags the stream sends. The website and the art Worker both read that
manifest first, so these covers always beat any online lookup.

Hand-picked entries already in the manifest (anything not marked
"library") are kept. A hand-picked entry that points at an online image is
placed after the library entries, so a track's own art wins.

Usage (from D:\\Projects\\mind4metal-site):
  python tools\\publish-library-art.py --library "D:\\Music" [--library "E:\\More"] [--dry-run]

Needs: pip install mutagen pillow
"""
import argparse
import datetime as dt
import hashlib
import io
import json
import os
import re
import sys
import unicodedata

try:
    import mutagen
    from mutagen.id3 import ID3
    from mutagen.flac import FLAC, Picture
    from mutagen.mp4 import MP4
except ImportError:
    sys.exit("Missing mutagen. Run: python -m pip install mutagen pillow")
try:
    from PIL import Image, ImageOps
except ImportError:
    sys.exit("Missing Pillow. Run: python -m pip install mutagen pillow")

AUDIO_EXT = {".mp3", ".flac", ".m4a", ".mp4", ".aac", ".ogg", ".oga", ".opus", ".wma", ".wav", ".aiff", ".aif"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}
PREFERRED_NAMES = ("cover", "folder", "front", "albumart", "album")
SIZE = 600
ART_DIR = os.path.join("art", "library")
MANIFEST = "art-manifest.json"


def slug(text, limit=48):
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text.lower()).strip("-")
    return (text[:limit].rstrip("-")) or "unknown"


def first_tag(tags, *names):
    if not tags:
        return ""
    for name in names:
        try:
            val = tags.get(name)
        except Exception:
            val = None
        if val:
            if isinstance(val, (list, tuple)):
                val = val[0]
            val = str(val).strip()
            if val:
                return val
    return ""


def read_tags(path):
    try:
        audio = mutagen.File(path, easy=True)
    except Exception:
        return None
    if audio is None:
        return None
    tags = audio.tags or {}
    artist = first_tag(tags, "artist", "albumartist", "Author", "WM/AlbumArtist")
    title = first_tag(tags, "title", "Title")
    album = first_tag(tags, "album", "WM/AlbumTitle")
    if not artist or not title:
        # Fall back to "Artist - Title" in the file name, like most playout software.
        stem = os.path.splitext(os.path.basename(path))[0]
        stem = re.sub(r"^\d+[\s.\-_]+", "", stem)
        if " - " in stem:
            a, t = stem.split(" - ", 1)
            artist = artist or a.strip()
            title = title or t.strip()
    if not artist or not title:
        return None
    return artist, title, album


def embedded_art(path):
    """Return the bytes of the embedded front cover, or None."""
    ext = os.path.splitext(path)[1].lower()
    try:
        if ext == ".mp3":
            tags = ID3(path)
            pics = tags.getall("APIC")
            if pics:
                pics.sort(key=lambda p: (p.type != 3, -len(p.data)))
                return pics[0].data
        elif ext == ".flac":
            pics = FLAC(path).pictures
            if pics:
                pics = sorted(pics, key=lambda p: (p.type != 3, -len(p.data)))
                return pics[0].data
        elif ext in (".m4a", ".mp4", ".aac"):
            covr = (MP4(path).tags or {}).get("covr")
            if covr:
                return bytes(covr[0])
        else:
            audio = mutagen.File(path)
            if audio is None or audio.tags is None:
                return None
            # Ogg/Opus: base64 METADATA_BLOCK_PICTURE
            blocks = audio.tags.get("metadata_block_picture") if hasattr(audio.tags, "get") else None
            if blocks:
                import base64
                pics = [Picture(base64.b64decode(b)) for b in blocks]
                pics.sort(key=lambda p: (p.type != 3, -len(p.data)))
                return pics[0].data
            # WMA
            wm = audio.tags.get("WM/Picture") if hasattr(audio.tags, "get") else None
            if wm:
                raw = bytes(wm[0].value)
                # WM/Picture: type(1) + size(4) + mime(utf16z) + desc(utf16z) + data
                i = 5
                for _ in range(2):
                    while i + 1 < len(raw) and raw[i:i + 2] != b"\x00\x00":
                        i += 2
                    i += 2
                return raw[i:] or None
    except Exception:
        return None
    return None


_folder_cache = {}


def folder_art(folder):
    """Return the path of the album folder's cover image, or None."""
    if folder in _folder_cache:
        return _folder_cache[folder]
    found = None
    try:
        images = [f for f in os.listdir(folder) if os.path.splitext(f)[1].lower() in IMAGE_EXT]
    except OSError:
        images = []
    if images:
        def rank(name):
            stem = os.path.splitext(name)[0].lower()
            for i, pref in enumerate(PREFERRED_NAMES):
                if stem == pref or stem.startswith(pref):
                    return i
            return len(PREFERRED_NAMES)
        best_rank = min(rank(f) for f in images)
        pool = [f for f in images if rank(f) == best_rank]
        pool.sort(key=lambda f: -os.path.getsize(os.path.join(folder, f)))
        found = os.path.join(folder, pool[0])
    _folder_cache[folder] = found
    return found


def to_webp(data):
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img)
    if img.mode not in ("RGB", "RGBA"):
        img = img.convert("RGB")
    if img.mode == "RGBA":
        bg = Image.new("RGB", img.size, (0, 0, 0))
        bg.paste(img, mask=img.split()[3])
        img = bg
    img = ImageOps.fit(img, (SIZE, SIZE), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "WEBP", quality=82, method=6)
    return out.getvalue()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--library", action="append", required=True, help="Music library folder (repeatable)")
    ap.add_argument("--site", default=".", help="mind4metal-site folder (default: current folder)")
    ap.add_argument("--dry-run", action="store_true", help="Report only, write nothing")
    ap.add_argument("--force", action="store_true",
                    help="Write even if far fewer tracks were found than last time")
    args = ap.parse_args()

    site = os.path.abspath(args.site)
    manifest_path = os.path.join(site, MANIFEST)
    art_dir = os.path.join(site, ART_DIR)
    if not os.path.isfile(manifest_path):
        sys.exit(f"Can't find {MANIFEST} in {site}. Run this from the mind4metal-site folder.")
    for lib in args.library:
        if not os.path.isdir(lib):
            sys.exit(f"Library folder not found: {lib}")

    with open(manifest_path, encoding="utf-8") as fh:
        old = json.load(fh)

    stats = {"files": 0, "tagged": 0, "embedded": 0, "folder": 0, "no_art": 0, "unreadable_art": 0}
    no_art_albums = set()
    hash_to_name = {}
    images = {}  # name -> webp bytes
    entries = {}  # (artist, title) -> entry
    src_cache = {}  # folder image path -> name

    for lib in args.library:
        for root, _dirs, files in os.walk(lib):
            for f in files:
                if os.path.splitext(f)[1].lower() not in AUDIO_EXT:
                    continue
                path = os.path.join(root, f)
                stats["files"] += 1
                tags = read_tags(path)
                if not tags:
                    continue
                stats["tagged"] += 1
                artist, title, album = tags
                key = (artist, title)
                if key in entries:
                    continue

                name = None
                data = embedded_art(path)
                kind = "embedded"
                if not data:
                    fimg = folder_art(root)
                    if fimg:
                        kind = "folder"
                        if fimg in src_cache:
                            name = src_cache[fimg]
                        else:
                            try:
                                with open(fimg, "rb") as fh:
                                    data = fh.read()
                            except OSError:
                                data = None
                if not data and not name:
                    stats["no_art"] += 1
                    no_art_albums.add(f"{artist} - {album or os.path.basename(root)}")
                    continue
                if not name:
                    digest = hashlib.sha1(data).hexdigest()
                    name = hash_to_name.get(digest)
                    if not name:
                        try:
                            webp = to_webp(data)
                        except Exception:
                            stats["unreadable_art"] += 1
                            continue
                        name = f"{slug(artist + '-' + (album or 'single'))}-{digest[:8]}.webp"
                        hash_to_name[digest] = name
                        images[name] = webp
                    if kind == "folder":
                        src_cache[fimg] = name
                stats[kind] += 1
                entries[key] = {
                    "artist": artist,
                    "artistAliases": [],
                    "title": title,
                    "titleAliases": [],
                    "art": f"/art/library/{name}",
                    "notes": "library",
                }

    curated = [e for e in old.get("tracks", []) if e.get("notes") != "library"]
    curated_local = [e for e in curated if not re.match(r"^(https?:)?//", str(e.get("art", "")), re.I)]
    curated_remote = [e for e in curated if e not in curated_local]

    manifest = {
        "version": old.get("version", 1),
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "notes": "Hand-picked local entries first, then one entry per library track pointing at art "
                 "taken from the audio file or its album folder, then hand-picked online images. "
                 "Regenerate with tools/publish-library-art.py.",
        "imageBasePath": old.get("imageBasePath", "./"),
        "tracks": curated_local + list(entries.values()) + curated_remote,
        "albums": old.get("albums", []),
        "artists": old.get("artists", []),
    }

    old_lib = {e["artist"] + "|||" + e["title"] for e in old.get("tracks", []) if e.get("notes") == "library"}
    new_lib = {a + "|||" + t for (a, t) in entries}
    print(f"Audio files scanned:      {stats['files']}")
    print(f"With artist and title:    {stats['tagged']}")
    print(f"Art from the file itself: {stats['embedded']}")
    print(f"Art from album folder:    {stats['folder']}")
    print(f"No art found:             {stats['no_art']} tracks ({len(no_art_albums)} albums)")
    if stats["unreadable_art"]:
        print(f"Art that couldn't be read: {stats['unreadable_art']}")
    print(f"Distinct covers:          {len(set(hash_to_name.values()))}")
    print(f"Tracks new since last run: {len(new_lib - old_lib)}")
    if no_art_albums:
        print("\nAlbums with no art (these still fall back to the online lookup):")
        for a in sorted(no_art_albums)[:40]:
            print("  " + a)
        if len(no_art_albums) > 40:
            print(f"  ...and {len(no_art_albums) - 40} more")

    if args.dry_run:
        print("\nDry run: nothing written.")
        return

    # Guard against pointing at the wrong or a partial folder, which would
    # drop art for every track outside it.
    if old_lib and len(new_lib) < 0.8 * len(old_lib) and not args.force:
        sys.exit(f"\nStopped: found {len(new_lib)} library tracks, but the current manifest has "
                 f"{len(old_lib)}. Check the --library folder(s), or add --force. Nothing written.")

    os.makedirs(art_dir, exist_ok=True)
    keep = set(hash_to_name.values())
    for name, webp in images.items():
        dest = os.path.join(art_dir, name)
        if not os.path.exists(dest):
            with open(dest, "wb") as fh:
                fh.write(webp)
    removed = 0
    for f in os.listdir(art_dir):
        if f.endswith(".webp") and f not in keep:
            os.remove(os.path.join(art_dir, f))
            removed += 1
    tmp = manifest_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, manifest_path)
    print(f"\nWrote {MANIFEST} with {len(manifest['tracks'])} entries; "
          f"{len(keep)} covers in {ART_DIR} ({removed} unused removed).")


if __name__ == "__main__":
    main()
