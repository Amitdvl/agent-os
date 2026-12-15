"""Read-only, bounded storage survey. Only explicit comparison reads candidate data. No deletion API."""
import argparse
import collections
import datetime
import hashlib
import heapq
import json
import os
from pathlib import Path
import shutil
import stat


def indirect(info):
    # Reparse points include junctions and cloud providers. Avoid recall on access.
    return stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & (
        0x400 | 0x1000 | 0x40000 | 0x400000
    )


def check_chain(path, protected):
    if not path.is_absolute() or ".." in path.parts or path.drive.startswith("\\\\"):
        raise ValueError("Use an absolute local path without traversal")
    for part in (*reversed(path.parents), path):
        if part.name.casefold() in protected or indirect(part.lstat()):
            raise ValueError("Protected or indirect path")
    return path.lstat()


def check_scope(root):
    # Disallow broad and system locations even when an explicit path was supplied.
    blocked = {"system", "library", "applications", "bin", "sbin", "dev", "etc",
               "usr", "var", "volumes", "windows", "program files", "program files (x86)",
               "programdata", "$recycle.bin", "system volume information", "recovery"}
    if len(root.parts) > 1 and root.parts[1].casefold() in blocked:
        raise ValueError("System location")
    if root == Path(root.anchor) / "private" or root == Path(root.anchor) / "private/var":
        raise ValueError("System root")
    if root == Path.home().parent or root.name.casefold() == "users":
        raise ValueError("Account container")
    if os.name == "nt":
        system = Path(os.environ["SystemRoot"])
        if root == system or system in root.parents:
            raise ValueError("System location")
    if root == root.parent or root == Path.home():
        raise ValueError("Choose a bounded subdirectory")


def compare(root, pair, protected):
    # Restrict content reads to two selected local installer files, never arbitrary trees.
    def identity(path):
        info = check_chain(path, protected)
        if (path.parent != root or path.suffix.lower() not in {".msi", ".dmg", ".pkg", ".xip"}
                or any(":" in part for part in path.parts[1:])
                or any(part.casefold() in {".git", ".ssh", "library", "icloud drive", "mobile documents"}
                       or part.casefold().startswith(("onedrive", "dropbox", "google drive"))
                       for part in path.parts)
                or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not info.st_ino
                or not 0 < info.st_size <= 2**30):
            raise ValueError("Expected a direct, unlinked installer up to 1 GiB")
        return signature(info)

    def signature(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_nlink, info.st_ctime_ns

    left, right = pair
    a, b = identity(left), identity(right)
    if a[:2] == b[:2] or a[2] != b[2]:
        raise ValueError("Expected distinct files of the same size")
    sums = hashlib.sha256(), hashlib.sha256()
    equal = True
    with left.open("rb") as first, right.open("rb") as second:
        handles = first, second
        # Windows returns birth time via lstat and change time via fstat. Compare
        # the common fields across APIs, then compare full signatures within each API.
        opened = [signature(os.fstat(f.fileno())) for f in handles]
        if [item[:-1] for item in opened] != [a[:-1], b[:-1]]:
            raise ValueError("File replaced")
        def verify():
            if [signature(os.fstat(f.fileno())) for f in handles] != opened:
                raise ValueError("File changed")
        verify()
        for offset in range(0, a[2], 1024 * 1024):
            length = min(a[2] - offset, 1024 * 1024)
            x, y = (f.read(length) for f in handles)
            if len(x) != length or len(y) != length:
                raise ValueError("Short read")
            sums[0].update(x)
            sums[1].update(y)
            equal &= x == y
        verify()
    if (identity(left), identity(right)) != (a, b):
        raise ValueError("File changed")
    return dict(files=list(map(str, pair)), equal=equal, sha256=[s.hexdigest() for s in sums])


def survey(root, limit, protected, duplicates=False):
    check_scope(root)
    sizes = collections.defaultdict(list)
    initial = check_chain(root, protected)
    if not stat.S_ISDIR(initial.st_mode):
        raise ValueError("Expected a directory")
    usage = shutil.disk_usage(root)
    seen = set()
    largest = []
    groups = collections.Counter()
    skipped = collections.Counter()
    examples = []
    matches = []
    stack = [root]
    visited = total = allocated = 0
    digest = hashlib.sha256()

    def skip(path, why):
        skipped[why] += 1
        if why == "protected":
            matches.append(str(path))
        elif len(examples) < 20:
            examples.append([str(path), why])

    while stack:
        folder = stack.pop()
        try:
            if check_chain(folder, protected).st_dev != initial.st_dev:
                skip(folder, "mount")
                continue
            with os.scandir(folder) as entries:
                for entry in entries:
                    if visited == limit:
                        skip(folder, "limit")
                        stack.clear()
                        break
                    visited += 1
                    path = Path(entry.path)
                    if entry.name.casefold() in protected:
                        skip(path, "protected")
                        continue
                    try:
                        info = path.lstat()
                    except OSError as error:
                        skip(path, type(error).__name__)
                        continue
                    if indirect(info) or info.st_dev != initial.st_dev:
                        skip(path, "indirect or mount")
                        continue
                    relative = path.relative_to(root)
                    identity = info.st_dev, info.st_ino
                    digest.update(json.dumps([str(relative), identity, info.st_mode,
                                              info.st_size, info.st_mtime_ns, info.st_nlink]).encode())
                    if stat.S_ISDIR(info.st_mode):
                        stack.append(path)
                    elif stat.S_ISREG(info.st_mode):
                        if not info.st_ino:
                            skip(path, "unknown identity")
                            continue
                        if info.st_nlink > 1:
                            if identity in seen:
                                skipped["alias"] += 1
                                continue
                            seen.add(identity)
                        if duplicates and info.st_size >= 1024 * 1024 and info.st_nlink == 1:
                            sizes[info.st_size].append(str(path))
                        total += info.st_size
                        allocated += getattr(info, "st_blocks", 0) * 512
                        groups[relative.parts[0] if len(relative.parts) > 1 else "."] += info.st_size
                        heapq.heappush(largest, (info.st_size, str(path), str(info.st_mtime_ns), info.st_nlink))
                        if len(largest) > 30:
                            heapq.heappop(largest)
                    else:
                        skip(path, "special")
        except (OSError, ValueError) as error:
            skip(folder, type(error).__name__)

    return dict(root=str(root), device=str(initial.st_dev), inode=str(initial.st_ino),
                timestamp=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                capacity=usage.total, free=usage.free, visited=visited, logical=total,
                allocated=allocated if hasattr(initial, "st_blocks") else None,
                groups=dict(groups.most_common()), largest=sorted(largest, reverse=True),
                skipped=dict(skipped), examples=examples, protected=matches,
                sameSize=[dict(size=size, files=paths[:10], count=len(paths))
                          for size, paths in sorted(sizes.items(), reverse=True) if len(paths) > 1][:30],
                fingerprint=digest.hexdigest())


def changes(before, after):
    for field in ("root", "device", "inode"):
        if before[field] != after[field]:
            raise ValueError("Root changed")
    if any(set(item["skipped"]) - {"alias"} for item in (before, after)):
        raise ValueError("Partial survey cannot establish growth")
    delta = collections.Counter(after["groups"])
    delta.subtract(before["groups"])
    return dict(since=before["timestamp"], logical=after["logical"] - before["logical"],
                free=after["free"] - before["free"], groups=dict(delta.most_common()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--limit", type=int, default=100000)
    parser.add_argument("--duplicates", action="store_true", help="Group large files by size only")
    parser.add_argument("--compare", type=Path, nargs=2, help="Read two specific installers for exact comparison")
    parser.add_argument("--before", type=Path, help="Previous local survey JSON for the same root")
    args = parser.parse_args()
    if not 1 <= args.limit <= 1000000:
        parser.error("limit must be 1 through 1000000")
    names = Path.home() / ".config/trashness/protected-names"
    try:
        check_chain(names, set())
    except FileNotFoundError:
        lines = []
    else:
        if indirect(names.lstat()) or not stat.S_ISREG(names.lstat().st_mode):
            parser.error("Invalid protection file")
        lines = names.read_text(encoding="utf-8-sig").splitlines()
    protected = {s.strip().casefold() for s in lines if s.strip() and not s.strip().startswith("#")}
    if args.compare:
        check_scope(args.root)
        check_chain(args.root, protected)
        print(json.dumps(compare(args.root, args.compare, protected)))
        return
    report = survey(args.root, args.limit, protected, args.duplicates)
    if args.before:
        info = check_chain(args.before, protected)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 16000000:
            parser.error("Expected a small regular survey file")
        report["delta"] = changes(json.loads(args.before.read_text(encoding="utf-8-sig")), report)
    print(json.dumps(report))


if __name__ == "__main__":
    main()
