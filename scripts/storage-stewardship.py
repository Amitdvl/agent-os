"""Read-only checkout capacity, receipt reuse and handoff advice with private evidence."""
import argparse
import codecs
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time

AUTHORITY = dict(creationAuthorized=False, retirementAuthorized=False, automaticRetirement=False)
MANUAL = ["current owners and project claims", "freezes, pending consumers and active readers",
          "checkout isolation and byte-complete restoration", "receiver and independent acceptance",
          "external evidence and profile retention", "owner disposition before any separate action"]


class InspectionError(Exception):
    """Represent incomplete inspection without converting it into action authority."""


def require(value, message):
    """Fail closed when an inspection prerequisite cannot be established."""
    if not value:
        raise InspectionError(message)


def now():
    """Timestamp local evidence in UTC."""
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def path_key(value):
    """Compare native lexical paths consistently without following arbitrary descendants."""
    return os.path.normcase(os.path.normpath(str(value)))


def within(path, root):
    """Check a filesystem boundary with components rather than a string prefix."""
    try:
        return os.path.commonpath([path_key(path), path_key(root)]) == path_key(root)
    except ValueError:
        return False


def ordinary(raw, directory=None):
    """Reject traversal, aliases, offline/cloud placeholders and indirect ancestor paths."""
    value = os.fspath(raw)
    require(value and "\x00" not in value and not any(p in {".", ".."} for p in re.split(r"[/\\]", value)),
            "Use a literal absolute path without traversal components")
    path = Path(value)
    require(path.is_absolute(), "An explicit absolute path is required")
    for ancestor in reversed([path, *path.parents]):
        info = ancestor.lstat()
        require(not stat.S_ISLNK(info.st_mode), "Symbolic-link ancestors are not permitted")
        require(not getattr(info, "st_file_attributes", 0) & (1024 | 4096 | 0x40000 | 0x400000),
                "Reparse, offline or cloud-placeholder paths are not permitted")
        require(not getattr(info, "st_flags", 0) & 0x40000000, "Dataless cloud paths are not permitted")
    require(path.resolve(strict=True) == path, "Aliases and indirect paths are not permitted")
    parts = [p.casefold() for p in path.parts]
    require(not any(parts[i:i + 2] in (["library", "cloudstorage"], ["library", "mobile documents"])
                    for i in range(len(parts) - 1)), "Cloud-managed paths are not permitted")
    for name in ("OneDrive", "OneDriveConsumer", "OneDriveCommercial"):
        cloud = os.environ.get(name)
        require(not cloud or not within(path, cloud), "Cloud-managed paths are not permitted")
    info = path.stat()
    if directory is True:
        require(stat.S_ISDIR(info.st_mode), "An existing ordinary directory is required")
    elif directory is False:
        require(stat.S_ISREG(info.st_mode), "An existing ordinary file is required")
    return path


def sid_text(raw):
    """Decode only a bounded binary SID without resolving or disclosing account names."""
    require(len(raw) >= 8 and len(raw) >= 8 + 4 * raw[1], "Malformed evidence SID")
    value = "S-" + str(raw[0]) + "-" + str(int.from_bytes(raw[2:8], "big"))
    return value + "".join("-" + str(struct.unpack_from("<I", raw, 8 + 4 * i)[0]) for i in range(raw[1]))


def current_windows_sid():
    """Identify the actual process user, never infer trust from a principal's display name."""
    import ctypes as c
    from ctypes import wintypes as w
    kernel = c.WinDLL("kernel32", use_last_error=True)
    api = c.WinDLL("advapi32", use_last_error=True)
    token = w.HANDLE()
    require(api.OpenProcessToken(w.HANDLE(-1), 8, c.byref(token)), "Current process token cannot be qualified")
    try:
        size = w.DWORD()
        api.GetTokenInformation(token, 1, None, 0, c.byref(size))
        require(0 < size.value <= 65536, "Unexpected current-user token size")
        buf = c.create_string_buffer(size.value)
        require(api.GetTokenInformation(token, 1, buf, len(buf), c.byref(size)), "Current-user token read failed")
        pointer = c.c_void_p.from_buffer(buf).value
        header = c.string_at(pointer, 8)
        return sid_text(c.string_at(pointer, 8 + 4 * header[1]))
    finally:
        kernel.CloseHandle(token)


def private_directory(path, probes=None):
    """Qualify owner, mode and ACL boundary without changing caller-owned permissions."""
    path = ordinary(path, True)
    require(path not in {Path(path.anchor), Path.home(), Path(tempfile.gettempdir()).resolve()},
            "Select a dedicated private evidence directory, not a root, home or system temp root")
    if os.name != "nt":
        require(path.stat().st_uid == os.getuid(), "Evidence directory is not owned by the current user")
        require(path.stat().st_mode & 0o077 == 0, "Evidence directory must have no group/other permission bits")
        if sys.platform == "darwin":
            record = capture_process(["/bin/ls", "-lde", str(path)], timeout=3, limit=65536,
                                     env={**os.environ, "LC_ALL": "C", "LANG": "C"})
            if probes is not None:
                probes.append(record)
            require(record["nativeExit"] == 0 and not record["timeout"] and not record["limitExceeded"]
                    and not record["drainIncomplete"] and record["containment"]["retirementVerified"]
                    and not record["stderr"], "macOS extended ACL boundary cannot be qualified")
            lines = record["stdout"].decode("utf-8", "strict").splitlines()
            require(len(lines) == 1 and re.fullmatch(r"d[rwxstST-]{9}@?", lines[0].split()[0]),
                    "macOS extended ACLs require a different private evidence directory")
        else:
            require(hasattr(os, "listxattr"), "Extended ACL inspection is unavailable")
            require(not any("acl" in name.casefold() for name in os.listxattr(path)),
                    "Extended ACLs require a different private evidence directory")
    else:
        import ctypes as c
        from ctypes import wintypes as w
        trusted = {current_windows_sid(), "S-1-5-18", "S-1-5-32-544"}
        kernel = c.WinDLL("kernel32", use_last_error=True)
        kernel.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
        kernel.CreateFileW.restype = w.HANDLE
        handle = kernel.CreateFileW(str(path), 0x20000, 7, None, 3, 0x02200000, None)
        require(handle != w.HANDLE(-1).value, "Evidence ACL cannot be inspected")
        try:
            api = c.WinDLL("advapi32", use_last_error=True).GetKernelObjectSecurity
            size = w.DWORD()
            api(w.HANDLE(handle), 7, None, 0, c.byref(size))
            require(0 < size.value <= 65536, "Evidence security descriptor is unavailable")
            buf = c.create_string_buffer(size.value)
            require(api(w.HANDLE(handle), 7, buf, len(buf), c.byref(size)), "Evidence descriptor read failed")
            raw = buf.raw
            owner = struct.unpack_from("<I", raw, 4)[0]
            require(owner and owner + 8 <= len(raw) and sid_text(raw[owner:]) in trusted,
                    "Evidence owner is outside the qualified Windows trust boundary")
            offset = struct.unpack_from("<I", raw, 16)[0]
            require(offset and offset + 8 <= len(raw), "A null evidence DACL is not private")
            count = struct.unpack_from("<H", raw, offset + 4)[0]
            cursor = offset + 8
            for _ in range(count):
                kind, flags, length = struct.unpack_from("<BBH", raw, cursor)
                require(length >= 4 and cursor + length <= len(raw), "Malformed evidence DACL")
                if kind == 0:
                    require(sid_text(raw[cursor + 8:cursor + length]) in trusted,
                            "Evidence allow principal is outside current-user/System/Administrators trust")
                elif kind != 1:
                    raise InspectionError("Unsupported evidence ACL type cannot be qualified")
                cursor += length
        finally:
            kernel.CloseHandle(w.HANDLE(handle))
    return path


CONTAINED_LAUNCHER = r"""import json,os,subprocess,sys,time
if os.name=='nt':
 import msvcrt
 control=msvcrt.open_osfhandle(int(sys.argv[1]),os.O_WRONLY|os.O_BINARY)
else:control=int(sys.argv[1])
line=bytearray()
while True:
 part=os.read(0,1)
 if not part:sys.exit(125)
 if part==b'\n':break
 line.extend(part)
try:
 child=subprocess.Popen(json.loads(line),stdin=sys.stdin.buffer,stdout=sys.stdout.buffer,stderr=sys.stderr.buffer,close_fds=True,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
 os.write(control,(json.dumps({'event':'started','pid':child.pid})+'\n').encode())
 code=child.wait()
 os.write(control,(json.dumps({'event':'finished','nativeExit':code})+'\n').encode())
except BaseException as error:
 os.write(control,(json.dumps({'event':'spawnError','error':str(error)})+'\n').encode())
if os.name=='nt':os._exit(0)
for fd in (0,1,2):
 try:os.close(fd)
 except OSError:pass
while True:time.sleep(3600)
"""


class OwnedScope:
    """Keep an owned launcher alive so scope identity survives native exit and inherited pipes."""
    def __init__(self):
        """Reuse the immutable runtime's qualified native job accounting, never project private adapters."""
        adapter = Path(__file__).resolve().parents[1] / 'templates/workflows/autonomous-delivery/2.0.0/worker_slots.py'
        ordinary(adapter, False)
        spec = importlib.util.spec_from_file_location('_stewardship_containment', adapter)
        self.adapter = importlib.util.module_from_spec(spec)
        # Executing the source directly avoids import machinery creating a bytecode cache.
        exec(compile(adapter.read_bytes(), str(adapter), 'exec'), self.adapter.__dict__)
        self.child, self.job = None, None
        self.evidence = dict(adapter=str(adapter), adapterSha256=hashlib.sha256(adapter.read_bytes()).hexdigest(),
                             type='windows-job' if os.name == 'nt' else 'isolated-process-group',
                             terminationRequested=False, retirementVerified=False, activeAtEnd=None)
        if os.name == 'nt':
            import ctypes as c
            word, ptr = c.c_uint32, c.c_void_p
            self.job = self.adapter.kernel('CreateJobObjectW', ptr, ptr, c.c_wchar_p)(None, None)
            require(self.job, 'Owned Windows job cannot be created')
            class Basic(c.Structure):
                _fields_ = [('processTime', c.c_longlong), ('jobTime', c.c_longlong), ('flags', word),
                            ('minimum', c.c_size_t), ('maximum', c.c_size_t), ('active', word),
                            ('affinity', c.c_size_t), ('priority', word), ('scheduling', word)]
            class Extended(c.Structure):
                _fields_ = [('basic', Basic), ('io', c.c_ulonglong * 6), ('processMemory', c.c_size_t),
                            ('jobMemory', c.c_size_t), ('peakProcess', c.c_size_t), ('peakJob', c.c_size_t)]
            limits = Extended()
            limits.basic.flags = 0x2000  # KILL_ON_JOB_CLOSE; no breakaway grant.
            if not self.adapter.kernel('SetInformationJobObject', word, ptr, word, ptr, word)(self.job, 9, c.byref(limits), c.sizeof(limits)):
                self.close()
                raise InspectionError('Owned Windows kill-on-close containment cannot be configured')

    def launch(self, command, control_write, env):
        """Gate native launch until Windows job assignment; POSIX session creation is atomic."""
        options = dict(stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0, env=env)
        if os.name == 'nt':
            import msvcrt
            handle = msvcrt.get_osfhandle(control_write)
            os.set_handle_inheritable(handle, True)
            startup = subprocess.STARTUPINFO()
            startup.lpAttributeList = {'handle_list': [handle]}
            options.update(startupinfo=startup, close_fds=True, creationflags=subprocess.CREATE_NO_WINDOW)
            control_arg = handle
        else:
            options.update(start_new_session=True, pass_fds=(control_write,))
            control_arg = control_write
        launched = [sys.executable, '-I', '-B', '-S', '-c', CONTAINED_LAUNCHER, str(control_arg)]
        try:
            self.child = subprocess.Popen(launched, **options)
        finally:
            if os.name == 'nt':
                os.set_handle_inheritable(handle, False)
        self.evidence.update(launcherPid=self.child.pid, launcherCommand=launched)
        if os.name == 'nt':
            import ctypes as c
            if not self.adapter.kernel('AssignProcessToJobObject', c.c_uint32, c.c_void_p, c.c_void_p)(self.job, self.child._handle):
                # The isolated launcher has not received its gate; no native command or descendant exists.
                self.child.kill()
                self.child.wait(timeout=2)
                self.evidence.update(assignmentFailed=True, gatedLauncherRetired=True)
                raise InspectionError('Owned Windows job assignment failed before native launch')
        return self.child

    def active(self):
        """Count non-zombie members using the qualified observer-isolation pattern."""
        if os.name == 'nt':
            import ctypes as c
            data = c.create_string_buffer(65536)
            ok = self.adapter.kernel('QueryInformationJobObject', c.c_uint32, c.c_void_p, c.c_uint32, c.c_void_p, c.c_uint32, c.c_void_p)(self.job, 3, data, len(data), None)
            require(ok, 'Owned job process-list accounting is unavailable')
            assigned, listed = struct.unpack_from('<II', data.raw)
            require(listed <= (len(data) - 8) // c.sizeof(c.c_void_p), 'Owned job member-list bound exceeded')
            pointer_code = 'Q' if c.sizeof(c.c_void_p) == 8 else 'I'
            self.evidence['activeProcessIds'] = list(struct.unpack_from('<' + pointer_code * listed, data.raw, 8))
            return self.adapter.active(self.job)
        result = subprocess.run(['ps', '-axo', 'pgid=,stat='], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                timeout=0.5, start_new_session=True)
        require(result.returncode == 0 and not result.stderr and len(result.stdout) <= 8 * 1024 * 1024,
                'Owned process-group accounting is unavailable')
        return sum(1 for line in result.stdout.decode('ascii').splitlines()
                   if len(parts := line.split()) == 2 and parts[0] == str(self.child.pid) and not parts[1].startswith('Z'))

    def terminate(self):
        """Retire only this newly created owned scope, including its pipe-holding descendants."""
        self.evidence['terminationRequested'] = True
        if os.name == 'nt':
            import ctypes as c
            ok = self.adapter.kernel('TerminateJobObject', c.c_uint32, c.c_void_p, c.c_uint32)(self.job, 125)
            self.evidence['terminationNativeStatus'] = 0 if ok else c.get_last_error()
            require(ok, 'Owned Windows job retirement failed')
        else:
            # The live isolated launcher reserves the process-group identity until this call.
            require(self.child.poll() is None, 'Owned group anchor exited before retirement; identity requires reconciliation')
            os.killpg(self.child.pid, signal.SIGKILL)
            self.evidence['terminationNativeStatus'] = 0

    def close(self):
        """Release only the owned native job handle; kill-on-close never applies to the caller's process."""
        if os.name == 'nt' and self.job:
            import ctypes as c
            self.adapter.kernel('CloseHandle', c.c_int, c.c_void_p)(self.job)
            self.job = None


def capture_process(command, stdin=None, timeout=45, limit=8 * 1024 * 1024, env=None):
    """Apply one deadline to native completion, the owned tree and inherited-pipe drains."""
    started = time.monotonic()
    record = dict(command=command, started=now(), nativeExit=None, timeout=False, limitExceeded=False,
                  spawnError=None, drainIncomplete=False, stdout=b'', stderr=b'', control=b'', stdin=stdin or b'',
                  containment=dict(retirementVerified=False), streamErrors=[])
    scope, child, control_read, control_write = None, None, None, None
    workers, outputs, state = [], {name: bytearray() for name in ['stdout', 'stderr', 'control']}, {}
    lock, exceeded = threading.Lock(), threading.Event()
    def drain(name, stream):
        """Drain every native stream concurrently; control bytes come only from the owned launcher."""
        pending = bytearray()
        try:
            while chunk := stream.read(65536):
                cap = 16384 if name == 'control' else limit
                remaining = cap - len(outputs[name])
                outputs[name].extend(chunk[:max(0, remaining)])
                if len(chunk) > remaining:
                    exceeded.set()
                if name == 'control':
                    pending.extend(chunk)
                    while b'\n' in pending:
                        line, _, pending = pending.partition(b'\n')
                        message = json.loads(line)
                        with lock:
                            state.update({message['event']: message})
        except (OSError, ValueError, KeyError) as error:
            record['streamErrors'].append(str(error))
    def feed():
        """Send the private launch gate before native stdin, without mixing control with captured bytes."""
        try:
            view = memoryview(json.dumps(command, ensure_ascii=True).encode() + b'\n' + (stdin or b''))
            while view:
                count = child.stdin.write(view[:65536])
                if not count:
                    break
                view = view[count:]
        except (OSError, ValueError):
            pass
        finally:
            try: child.stdin.close()
            except (OSError, ValueError): pass
    try:
        scope = OwnedScope()
        control_read, control_write = os.pipe()
        child = scope.launch(command, control_write, env)
        os.close(control_write)
        control_write = None
        control_stream = os.fdopen(control_read, 'rb', buffering=0)
        control_read = None
        streams = [('stdout', child.stdout), ('stderr', child.stderr), ('control', control_stream)]
        workers = [threading.Thread(target=drain, args=(name, stream), daemon=True) for name, stream in streams]
        writer = threading.Thread(target=feed, daemon=True)
        for worker in [*workers, writer]: worker.start()
        deadline = started + timeout
        while True:
            with lock: finished, failed = state.get('finished'), state.get('spawnError')
            if finished:
                record['nativeExit'] = finished['nativeExit']
            if failed:
                record['spawnError'] = failed['error']
            data_drained = not any(worker.is_alive() for worker in workers[:2])
            if exceeded.is_set() or record['streamErrors'] or time.monotonic() >= deadline:
                record['timeout'] = time.monotonic() >= deadline and not exceeded.is_set()
                break
            if finished or failed:
                active = scope.active()
                scope.evidence['nativeCompletionObservation'] = dict(active=active, dataDrained=data_drained, processIds=scope.evidence.get('activeProcessIds'))
                if data_drained and active == (0 if os.name == 'nt' else 1):
                    break
            if child.poll() is not None and (os.name != 'nt' or not (finished or failed) and not workers[2].is_alive()):
                raise InspectionError('Owned launcher exited without complete native status/retirement')
            time.sleep(0.01)
        scope.terminate()
        retirement_deadline = time.monotonic() + 2
        while time.monotonic() < retirement_deadline:
            child.poll()
            active = scope.active()
            if active == 0 and not any(worker.is_alive() for worker in [*workers, writer]):
                scope.evidence.update(activeAtEnd=0, retirementVerified=True)
                break
            time.sleep(0.01)
        record['drainIncomplete'] = any(worker.is_alive() for worker in [*workers, writer])
        record['launcherExit'] = child.poll()
        for worker, (_, stream) in zip(workers, streams):
            # Never turn a drain failure into an unbounded synchronous close.
            if not worker.is_alive():
                stream.close()
        with lock:
            if 'finished' in state: record['nativeExit'] = state['finished']['nativeExit']
            if 'spawnError' in state: record['spawnError'] = state['spawnError']['error']
    except (OSError, InspectionError, ValueError, subprocess.SubprocessError) as error:
        record['spawnError'] = str(error)
        if scope and scope.child and scope.child.poll() is None:
            try:
                scope.terminate()
                scope.child.wait(timeout=2)
            except (OSError, InspectionError, subprocess.SubprocessError): pass
    finally:
        for descriptor in [control_read, control_write]:
            if descriptor is not None: os.close(descriptor)
        if scope:
            record['containment'] = scope.evidence
            scope.close()
    record.update(limitExceeded=exceeded.is_set(), finished=now(), wallSeconds=time.monotonic() - started)
    for name, data in outputs.items(): record[name] = bytes(data)
    return record


class Evidence:
    """Write only unique private run artifacts, never caller-owned pre-existing files."""
    def __init__(self, directory):
        """Create one unique run directory only after checkout/privacy validation succeeded."""
        self.root = Path(tempfile.mkdtemp(prefix="stewardship-", dir=directory))
        os.chmod(self.root, 0o700)
        self.commands = []
        self.persistence_failed = False

    def write(self, name, raw):
        """Create each artifact exclusively with private POSIX mode and durable bytes."""
        path = self.root / name
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "wb") as out:
                out.write(raw)
                out.flush()
                os.fsync(out.fileno())
        except OSError:
            self.persistence_failed = True
            raise
        return str(path)

    def command(self, record):
        """Retain exact argv, native outcomes and every captured byte in separate local streams."""
        index = len(self.commands) + 1
        data = {k: v for k, v in record.items() if k not in {"stdout", "stderr", "stdin", "control"}}
        for name in ["stdout", "stderr", "stdin", "control"]:
            raw = record[name]
            data[name] = dict(path=self.write(f"{index:04}-{name}.bin", raw), bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
        self.write(f"{index:04}-command.json", json.dumps(data, ensure_ascii=True, indent=2).encode())
        self.commands.append(data)


class Git:
    """Expose only fixed read-only Git queries through the stewardship report."""
    def __init__(self, timeout=45, limit=8 * 1024 * 1024):
        """Keep bootstrap captures in bounded memory until safe evidence placement is known."""
        self.timeout, self.limit, self.pending, self.evidence = timeout, limit, [], None
        self.last = None

    def attach(self, evidence):
        """Persist bootstrap streams only after the caller's evidence boundary is established."""
        self.evidence = evidence
        for record in self.pending:
            evidence.command(record)
        self.pending.clear()

    def run(self, repo, *args, stdin=None, allowed=(0,)):
        """Capture exact safe Git options without hooks, lazy fetch, replacements or optional locks."""
        fixed = {("--version",), ("rev-parse", "--show-toplevel"), ("rev-parse", "--is-inside-work-tree"),
                 ("worktree", "list", "--porcelain", "-z"), ("ls-files", "--stage", "-v", "-z"),
                 ("ls-files", "-z"), ("check-attr", "-z", "--stdin", "filter"),
                 ("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none")}
        variable = (len(args) == 4 and args[:3] == ("rev-parse", "--verify", "--end-of-options")
                    or len(args) == 4 and args[:2] == ("merge-base", "--is-ancestor"))
        require(args in fixed or variable, "Only the fixed read-only Git queries are permitted")
        command = ["git", "--no-optional-locks", "--no-lazy-fetch", "--no-replace-objects",
                   "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
                   "-c", "core.hooksPath=" + os.devnull, "-C", str(repo), *args]
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1", GIT_OPTIONAL_LOCKS="0")
        env.update(LC_ALL="C", LANG="C")
        record = capture_process(command, stdin, self.timeout, self.limit, env)
        self.last = record
        if self.evidence:
            self.evidence.command(record)
        else:
            self.pending.append(record)
        require(not record["spawnError"] and not record["timeout"] and not record["limitExceeded"]
                and not record["drainIncomplete"] and not record["streamErrors"]
                and record["containment"]["retirementVerified"], "Git capture or owned-tree retirement was incomplete")
        require(record["nativeExit"] in allowed, "Git query failed with native exit " + str(record["nativeExit"]))
        return record["stdout"], record["nativeExit"]


def worktrees(git, project):
    """Decode all known checkouts before selecting evidence placement or reuse candidates."""
    raw, _ = git.run(project, "worktree", "list", "--porcelain", "-z")
    return [dict(os.fsdecode(line).partition(" ")[::2] for line in part.split(b"\0") if line)
            for part in raw.split(b"\0\0") if part]


def revision(git, project, name):
    """Resolve a caller's exact revision as a commit without interpreting it as an option."""
    raw, _ = git.run(project, "rev-parse", "--verify", "--end-of-options", name + "^{commit}")
    return raw.decode("ascii").strip()


def receipt_index(header):
    """Recognize one top-level index in the bounded object prefix without validating its unseen graph."""
    text = codecs.getincrementaldecoder("utf-8-sig")("strict").decode(header, final=False)
    require(text.lstrip().startswith("{"), "Unrecognized bounded receipt object prefix")
    decoder, depth, cursor, found = json.JSONDecoder(), 0, 0, []
    while cursor < len(text):
        char = text[cursor]
        if char == '"':
            try:
                value, end = json.decoder.scanstring(text, cursor + 1, True)
            except ValueError:
                break
            if depth == 1 and value == "sourceIndexSha256":
                rest = end
                while rest < len(text) and text[rest].isspace():
                    rest += 1
                require(rest < len(text) and text[rest] == ":", "Malformed receipt index field")
                rest += 1
                while rest < len(text) and text[rest].isspace():
                    rest += 1
                identity, _ = decoder.raw_decode(text, rest)
                require(isinstance(identity, str) and re.fullmatch(r"[0-9a-f]{64}", identity), "Invalid receipt index identity")
                found.append(identity)
            cursor = end
            continue
        if char in "{[":
            depth += 1
        elif char in "}]":
            depth -= 1
        cursor += 1
    require(len(found) == 1, "Unrecognized or ambiguous bounded fixture receipt header")
    return found[0]


def status_namespace(checkout):
    """Inspect bounded metadata without following untracked or ignored links before Git status."""
    pending, count = [(checkout, 0)], 0
    while pending:
        directory, depth = pending.pop()
        require(depth <= 128, "Checkout metadata depth exceeds the status inspection bound")
        with os.scandir(directory) as entries:
            for entry in entries:
                if directory == checkout and entry.name == '.git':
                    continue
                count += 1
                require(count <= 100000, "Checkout metadata membership exceeds the status inspection bound")
                info = entry.stat(follow_symlinks=False)
                require(not stat.S_ISLNK(info.st_mode)
                        and not getattr(info, 'st_file_attributes', 0) & (1024 | 4096 | 0x40000 | 0x400000)
                        and not getattr(info, 'st_flags', 0) & 0x40000000,
                        "Linked, reparse or cloud checkout state requires separate inspection; status was not run")
                require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode),
                        "Special checkout state requires separate inspection; status was not run")
                if stat.S_ISDIR(info.st_mode):
                    pending.append((Path(entry.path), depth + 1))


def inspect(git, project, args, trees):
    """Produce advisory before/snapshot/handoff results without granting mutation authority."""
    result = dict(schema=1, observed=now(), project=str(project), stage=args.stage, **AUTHORITY,
                  manualChecks=MANUAL.copy(), reasons=[])
    if args.stage == "snapshot":
        require(re.fullmatch(r"[0-9a-f]{64}", args.index_sha256), "Expected a lowercase SHA256 index identity")
        root = ordinary(args.receipt_root, True)
        found, invalid = [], []
        batches = []
        for batch in root.iterdir():
            require(len(batches) < 10000, "Receipt root exceeds bounded membership")
            batches.append(batch)
        batches.sort()
        for batch in batches:
            if not re.fullmatch(r"batch-[0-9]+", batch.name):
                continue
            ordinary(batch, True)
            receipt = batch / "fixture-snapshot-receipt.json"
            if not os.path.lexists(receipt):
                continue
            ordinary(receipt, False)
            with receipt.open("rb") as source:
                header = source.read(4096)
            try:
                identity = receipt_index(header)
            except (InspectionError, ValueError, UnicodeError):
                invalid.append(str(receipt))
                continue
            if identity == args.index_sha256:
                archive = ordinary(batch / "fixture-snapshots.tar", False)
                found.append(dict(path=str(archive), logicalBytes=archive.stat().st_size, receipt=str(receipt),
                                  headerSha256=hashlib.sha256(header).hexdigest()))
        result.update(indexSha256=args.index_sha256, receiptRoot=str(root), matchingHeaders=found, invalidHeaders=invalid,
                      reuseHintOnly=True, wholeInputGraphVerified=False)
        if found:
            result["reasons"].append("Matching bounded receipt header exists; independently verify the full graph, bytes and lease")
        require(not invalid, "Unrecognized or ambiguous bounded fixture receipt header")
    else:
        requested = revision(git, project, args.revision)
        matches = [row for row in trees if row.get("HEAD") == requested]
        result.update(requestedRevision=args.revision, revision=requested, registered=len(trees), sameRevision=matches)
        if args.stage == "before":
            require(args.planned_bytes > 0 and args.reserve_bytes >= 0, "Supply a positive capacity plan and nonnegative reserve")
            parent = ordinary(args.parent, True)
            free = shutil.disk_usage(parent).free
            result.update(parent=str(parent), freeBytes=free, plannedBytes=args.planned_bytes, reserveBytes=args.reserve_bytes)
            if free < args.planned_bytes + args.reserve_bytes:
                result["reasons"].append("Insufficient capacity for the supplied plan and reserve")
            if matches:
                result["reasons"].append("Record reuse or an independent-checkout reason before any separate creation")
        else:
            checkout = ordinary(args.checkout, True)
            selected = [row for row in trees if path_key(row["worktree"]) == path_key(checkout)]
            require(len(selected) == 1 and checkout != project and checkout != Path(trees[0]["worktree"]),
                    "Expected one registered secondary checkout")
            row = selected[0]
            head = revision(git, checkout, "HEAD")
            require(head == row.get("HEAD") == args.expected_head, "Checkout source HEAD changed")
            if any(name in row for name in ("locked", "prunable", "bare", "detached")):
                result["reasons"].append("Registration requires owner reconciliation")
            branch = row.get("branch", "")
            if not branch.startswith("refs/heads/") or revision(git, project, branch) != head:
                result["reasons"].append("Missing exact retained local branch")
            index, _ = git.run(checkout, "ls-files", "--stage", "-v", "-z")
            tracked, _ = git.run(checkout, "ls-files", "-z")
            filters, _ = git.run(checkout, "check-attr", "-z", "--stdin", "filter", stdin=tracked)
            require(all(v in (b"unset", b"unspecified") for v in filters.split(b"\0")[2::3]), "External filters require separate inspection; status was not run")
            require(not os.path.lexists(checkout / ".gitmodules") and not any(b" 160000 " in b" " + row for row in index.split(b"\0")),
                    "Submodules require separate inspection; status was not run")
            for relative in tracked.split(b"\0"):
                if relative:
                    selected_path = checkout / os.fsdecode(relative)
                    # A deleted tracked leaf is a dirty-state advisory; existing aliases/placeholders are not read by status.
                    if os.path.lexists(selected_path):
                        ordinary(selected_path, False)
            status_namespace(checkout)
            status, _ = git.run(checkout, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none")
            hidden = [line for line in index.split(b"\0") if line and line[:1] != b"H"]
            if status:
                result["reasons"].append("Tracked, untracked, ignored or submodule state requires review")
            if hidden:
                result["reasons"].append("Hidden or special index flags require inspection")
            _, ancestor = git.run(project, "merge-base", "--is-ancestor", head, requested, allowed=(0, 1))
            if ancestor:
                result["reasons"].append("Receiving revision needs explicit landed-source evidence")
            final_index, _ = git.run(checkout, "ls-files", "--stage", "-v", "-z")
            require(index == final_index and revision(git, checkout, "HEAD") == head and revision(git, project, args.revision) == requested,
                    "Source/index/receiver state moved during inspection")
            result.update(checkout=str(checkout), head=head, branch=branch, indexSha256=hashlib.sha256(index).hexdigest(),
                          hiddenEntries=len(hidden), statusFields=sum(bool(v) for v in status.split(b"\0")), nativeAncestorExit=ancestor)
    result["action"] = "hold" if result["reasons"] else "owner_review"
    return result


def parser():
    """Require explicit project/evidence boundaries for every advisory stage."""
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--project", required=True)
    cli.add_argument("--evidence-dir", required=True)
    cli.add_argument("--timeout-seconds", type=float, default=45)
    cli.add_argument("--max-output-bytes", type=int, default=8 * 1024 * 1024)
    stages = cli.add_subparsers(dest="stage", required=True)
    before = stages.add_parser("before")
    before.add_argument("revision"); before.add_argument("parent")
    before.add_argument("planned_bytes", type=int); before.add_argument("reserve_bytes", type=int)
    handoff = stages.add_parser("handoff")
    handoff.add_argument("revision"); handoff.add_argument("checkout"); handoff.add_argument("expected_head")
    snapshot = stages.add_parser("snapshot")
    snapshot.add_argument("index_sha256"); snapshot.add_argument("--receipt-root", required=True)
    return cli


def main(argv=None):
    """Establish safe evidence placement before writing, then return compact exact-status advice."""
    evidence = None
    git = None
    result = dict(schema=1, action="incomplete", manualChecks=MANUAL.copy(), **AUTHORITY)
    code = 2
    try:
        args = parser().parse_args(argv)
        require(0 < args.timeout_seconds <= 300 and 1 <= args.max_output_bytes <= 8 * 1024 * 1024, "Capture bounds are invalid")
        project, store = ordinary(args.project, True), ordinary(args.evidence_dir, True)
        if args.stage == "snapshot":
            receipt_root = ordinary(args.receipt_root, True)
            require(not within(store, receipt_root) and not within(receipt_root, store),
                    "Evidence directory overlaps the explicit snapshot receipt namespace")
        privacy_probes = []
        store = private_directory(store, privacy_probes)
        git = Git(args.timeout_seconds, args.max_output_bytes)
        top, _ = git.run(project, "rev-parse", "--show-toplevel")
        require(path_key(os.fsdecode(top).strip()) == path_key(project), "Project must be the exact Git checkout root")
        trees = worktrees(git, project)
        require(trees, "Unable to establish known checkout boundaries")
        for row in trees:
            known = Path(row["worktree"]).resolve(strict=False)
            require(not within(store, known) and not within(known, store), "Evidence directory overlaps a known checkout")
        require(not any(os.path.lexists(parent / ".git") for parent in [store, *store.parents]),
                "Evidence directory has a Git checkout marker in its ancestor chain")
        inside, native = git.run(store, "rev-parse", "--is-inside-work-tree", allowed=(0, 128))
        require(native == 128 and not inside and git.last["stderr"].startswith(b"fatal: not a git repository"),
                "Git could not establish evidence placement outside every checkout")
        evidence = Evidence(store)
        for record in privacy_probes:
            evidence.command(record)
        git.attach(evidence)
        result = inspect(git, project, args, trees)
        result["runtime"] = dict(python=sys.version, executable=sys.executable, platform=sys.platform,
                                 toolSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                                 timeoutSeconds=args.timeout_seconds, maxOutputBytes=args.max_output_bytes)
        code = 3 if result["reasons"] else 0
    except Exception as error:
        result.update(action="incomplete", error=str(error), errorType=type(error).__name__)
    except SystemExit as error:
        if error.code == 0:
            return 0
        result["error"] = "Invalid command arguments"
    result.update(exit=code, evidenceComplete=False)
    if git and not evidence:
        result["bootstrapNativeStatuses"] = [{k: record[k] for k in ["command", "nativeExit", "timeout", "limitExceeded", "spawnError", "drainIncomplete"]}
                                             for record in git.pending]
    if evidence:
        try:
            result["evidenceComplete"] = not evidence.persistence_failed
            result["commandCount"] = len(evidence.commands)
            report = evidence.write("report.json", json.dumps(result, ensure_ascii=True, indent=2).encode())
            compact = {k: result[k] for k in ["schema", "action", *AUTHORITY, "exit", "evidenceComplete"]}
            compact.update(evidenceDirectory=str(evidence.root), report=report)
            for name in ["stage", "reasons", "error"]:
                if name in result:
                    compact[name] = result[name]
            print(json.dumps(compact, ensure_ascii=True))
            return code
        except OSError as error:
            result.update(evidenceComplete=False, error="Private evidence persistence failed: " + str(error))
    print(json.dumps(result, ensure_ascii=True))
    return 2


if __name__ == "__main__":
    sys.exit(main())
