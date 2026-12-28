"""Cooperative, configurable admission for a project's reviewed runners."""
import ctypes as ct
import hashlib
import json
import os
import re
import argparse
import subprocess
import sys
import time
import uuid
from pathlib import Path

GIB = 1024**3
SETTINGS = Path(__file__).resolve().with_name('runtime.json')


def settings():
    value = json.loads(SETTINGS.read_bytes())
    if value.get('schemaVersion') != 1 or not isinstance(value.get('profiles'), dict):
        raise ValueError('Invalid project runtime configuration')
    return value


def profile(mode):
    value = settings()['profiles'].get(mode)
    if not isinstance(value, dict) or value.get('enabled') is not True:
        raise ValueError('Configure and qualify the project runtime profile before execution')
    for key in ('physicalGiB', 'commitGiB', 'slots', 'timeoutSeconds'):
        if not isinstance(value.get(key), int) or isinstance(value[key], bool) or value[key] < 1:
            raise ValueError('Invalid runtime bound: ' + key)
    if value['slots'] > 2 or mode == 'guard' and value['slots'] != 1:
        raise ValueError('Guard is exclusive; syntax permits at most two qualified slots')
    if not re.fullmatch('[0-9a-f]{64}', value.get('runtimeHash', '')):
        raise ValueError('Configure the independently reviewed runtime SHA-256')
    if not isinstance(value.get('qualification'), dict) or not all(
            isinstance(value['qualification'].get(k), str) and value['qualification'][k].strip()
            for k in ('by', 'reference', 'scope')):
        raise ValueError('Runtime policy needs an attributed qualification reference and scope')
    return value


def configure_slots(commands):
    commands.add_parser('slots')
    for name in ('activate', 'pause', 'recover'):
        p = commands.add_parser(name)
        p.add_argument('--by', required=True)
        p.add_argument('--note', required=True)
        if name == 'recover':
            p.add_argument('token')
            p.add_argument('--evidence', required=True)
    p = commands.add_parser('run', help='Reserve capacity for a pinned syntax check or existing guarded script')
    p.add_argument('mode', choices=['syntax', 'guard'])
    p.add_argument('file', type=Path)
    p.add_argument('--by', required=True)
    p.add_argument('--sha256', required=True)
    p.add_argument('--head', required=True)
    p.add_argument('--node', type=Path)
    p.add_argument('--pwsh', type=Path)
    p.add_argument('--shell', type=Path, help='Exact approved POSIX shell for a guarded caller')
    p.add_argument('--caller-cwd', type=Path, help='Reviewed outer shell directory, in this repository')
    p.add_argument('--args', nargs=argparse.REMAINDER, default=[],
                   help='Last option. Reviewed caller switches and simple non-secret values only')
    p.add_argument('--wait', type=int, default=0, help='Maximum seconds to wait for admission')
    p.add_argument('--physical-gib', type=int)
    p.add_argument('--commit-gib', type=int)


def memory():
    if os.name != 'nt':
        if sys.platform == 'darwin':
            vm = subprocess.check_output(['vm_stat'], text=True)
            page = int(re.search(r'page size of (\d+)', vm)[1])
            counters = dict((key, int(n)) for key, n in re.findall(r'([^:\n]+):\s+(\d+)', vm))
            physical = page * sum(counters.get(key, 0) for key in ('Pages free', 'Pages inactive', 'Pages speculative'))
            swap = subprocess.check_output(['sysctl', '-n', 'vm.swapusage'], text=True)
            free = re.search(r'free\s*=\s*([\d.]+)([MG])', swap)
            if not free:
                raise ValueError('Cannot establish available swap')
            return physical, physical + int(float(free[1]) * (1024**2 if free[2] == 'M' else GIB))
        if sys.platform.startswith('linux'):
            counters = dict((key, int(n) * 1024) for key, n in
                            re.findall(r'^(\w+):\s+(\d+)\s+kB', Path('/proc/meminfo').read_text(), re.M))
            return counters['MemAvailable'], max(0, counters['CommitLimit'] - counters['Committed_AS'])
        raise ValueError('No qualified memory adapter on this platform')
    # GlobalMemoryStatusEx reports available physical bytes and commit headroom.
    data = (ct.c_ulonglong * 8)()
    data[0] = ct.sizeof(data)
    if not ct.windll.kernel32.GlobalMemoryStatusEx(ct.byref(data)):
        raise ct.WinError()
    return data[2], data[4]


def kernel(name, restype, *args):
    func = getattr(ct.WinDLL('kernel32', use_last_error=True), name)
    func.restype, func.argtypes = restype, args
    return func


def process_group(token, create):
    if os.name != 'nt':
        common = subprocess.check_output(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], text=True).strip()
        directory = Path(common) / 'worker-flow' / token
        path = directory / 'group.json'
        if create:
            report(path, {'pgid': os.getpid()})
        return json.loads(path.read_bytes())['pgid'] if path.exists() else None
    # A non-limiting outer job tracks the wrapper and inherited children even
    # across a controller crash. Existing guarded runners retain their own limits.
    ptr, word, string = ct.c_void_p, ct.c_uint32, ct.c_wchar_p
    name = 'Global\\ProjectWorker-' + token
    if create:
        job = kernel('CreateJobObjectW', ptr, ptr, string)(None, name)
        if not job or ct.get_last_error() == 183:
            raise ct.WinError(ct.get_last_error())
    else:
        job = kernel('OpenJobObjectW', ptr, word, word, string)(4, 0, name)
        if not job:
            if ct.get_last_error() == 2:
                return None
            raise ct.WinError(ct.get_last_error())
    return job


def witness(directory):
    # Start outside the controller's job. Keeping a query handle open preserves
    # Windows name lookup after an interrupted controller loses its last handle.
    job = process_group(directory.name, False)
    if not job:
        return 2
    report(directory / 'watching.json', {'pid': os.getpid()})
    deadline = time.monotonic() + 15
    while not active(job):
        if time.monotonic() >= deadline:
            return 2
        time.sleep(.03)
    report(directory / 'joined.json', {'token': directory.name})
    while active(job):
        time.sleep(.2)
    if directory.is_dir():
        report(directory / 'drained.json', {'token': directory.name, 'finished': time.time()})
    return 0


def watch_and_join(directory):
    job = process_group(directory.name, True)
    observer = subprocess.Popen([sys.executable, '-I', '-B', '-S', str(Path(__file__).resolve()), str(directory)],
                                cwd=Path(__file__).resolve().parent,
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
                                start_new_session=os.name != 'nt')
    deadline = time.monotonic() + 10
    while not (directory / 'watching.json').exists():
        if observer.poll() is not None or time.monotonic() >= deadline:
            raise ValueError('Reservation witness unavailable')
        time.sleep(.03)
    if os.name == 'nt':
        if not kernel('AssignProcessToJobObject', ct.c_uint32, ct.c_void_p, ct.c_void_p)(job, -1):
            raise ct.WinError(ct.get_last_error())
    else:
        # Job-control shells can already make the CLI a process-group leader.
        # The observer has its own session, so reuse this isolated group.
        if os.getpgrp() != os.getpid():
            os.setsid()
    while not (directory / 'joined.json').exists():
        if observer.poll() is not None or time.monotonic() >= deadline:
            raise ValueError('Reservation witness did not confirm membership')
        time.sleep(.03)
    return job, observer


def active(job):
    if os.name != 'nt':
        rows = subprocess.check_output(['ps', '-axo', 'pgid=,stat='], text=True, start_new_session=True).splitlines()
        return sum(1 for row in rows if len(fields := row.split()) == 2
                   and fields[0] == str(job) and not fields[1].startswith('Z'))
    # JOBOBJECT_BASIC_ACCOUNTING_INFORMATION has four LARGE_INTEGERs,
    # TotalPageFaultCount, TotalProcesses, ActiveProcesses, TerminatedProcesses.
    data = (ct.c_uint32 * 12)()
    ptr, word = ct.c_void_p, ct.c_uint32
    if not kernel('QueryInformationJobObject', word, ptr, word, ptr, word, ptr)(
            job, 1, ct.byref(data), ct.sizeof(data), None):
        raise ct.WinError(ct.get_last_error())
    return data[10]


def still_live(token):
    handle = process_group(token, False)
    if not handle:
        return False
    try:
        return active(handle) > 0
    finally:
        if os.name == 'nt':
            kernel('CloseHandle', ct.c_int, ct.c_void_p)(handle)


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def controller_identity():
    # The scheduler lives in the deployed checkout, independently of target HEAD.
    module = Path(__file__).resolve()
    inputs = [module, module.with_name('worker.py'), SETTINGS, Path(sys.executable).resolve()]
    return dict(python=sys.version, files={str(path): sha(path) for path in inputs})


def check_source(a):
    if subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() != a.head:
        raise ValueError('Checkout changed; review the new revision')
    if subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all']):
        raise ValueError('Use a clean isolated checkout')
    if sha(a.file) != a.sha256.lower():
        raise ValueError('Selected file changed')
    runtime = a.node if a.mode == 'syntax' else a.pwsh or a.shell
    if sha(runtime) != profile(a.mode)['runtimeHash']:
        raise ValueError('Unexpected Node binary')


def plan(a):
    policy = profile(a.mode)
    if not 0 <= a.wait <= 7200 or not re.fullmatch('[a-z][a-z0-9-]{0,62}', a.by):
        raise ValueError('Invalid wait or owner')
    a.file = a.file.resolve(strict=True)
    if a.mode == 'syntax':
        if a.caller_cwd or a.args or a.pwsh or a.shell or not a.node or not a.file.is_relative_to(Path.cwd()) or a.file.suffix not in ('.js', '.mjs', '.cjs'):
            raise ValueError('Syntax needs --node and a JavaScript file in this checkout')
        a.node = a.node.resolve(strict=True)
        cmd = [str(a.node), '--max-old-space-size=128', '--max-semi-space-size=4', '--check', str(a.file)]
        floors = (policy['physicalGiB'], policy['commitGiB'])
    else:
        if a.node or not (a.pwsh or a.shell) or bool(a.pwsh) == bool(a.shell):
            raise ValueError('Guard requires an existing reviewed self-contained PowerShell caller')
        runtime = (a.pwsh or a.shell).resolve(strict=True)
        if any(not re.fullmatch(r'-?[a-zA-Z0-9_.-]+', s) for s in a.args):
            raise ValueError('Use the exact reviewed pwsh.exe and simple named arguments')
        if a.caller_cwd:
            a.caller_cwd = a.caller_cwd.resolve(strict=True)
            def repository(path):
                return subprocess.check_output(['git','rev-parse','--path-format=absolute','--git-common-dir'], cwd=path)
            if repository(a.caller_cwd) != repository(Path.cwd()):
                raise ValueError('Outer caller must belong to this repository')
        if a.pwsh:
            if a.file.suffix.lower() != '.ps1':
                raise ValueError('PowerShell callers require .ps1')
            cmd = [str(runtime), '-NoProfile', '-File', str(a.file), *a.args]
        else:
            if os.name == 'nt' or a.file.suffix.lower() != '.sh':
                raise ValueError('POSIX guarded caller requires .sh on a POSIX host')
            cmd = [str(runtime), str(a.file), *a.args]
        floors = (policy['physicalGiB'], policy['commitGiB'])
    return cmd, (max(floors[0], a.physical_gib or 0) * GIB, max(floors[1], a.commit_gib or 0) * GIB)


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS switches(enabled INTEGER, actor TEXT, note TEXT, stamp INTEGER);
        CREATE TABLE IF NOT EXISTS launches(identity TEXT PRIMARY KEY, token TEXT);
        CREATE TABLE IF NOT EXISTS jobs(token TEXT PRIMARY KEY, owner TEXT, mode TEXT, pid INTEGER,
            state TEXT, created INTEGER, details TEXT);
    """)


def enabled(db):
    row = db.execute('SELECT enabled FROM switches ORDER BY rowid DESC LIMIT 1').fetchone()
    return bool(row and row[0])


def pending(db):
    return db.execute("SELECT token,owner,mode,pid,state,created FROM jobs WHERE state IN ('waiting','running','inspect') ORDER BY rowid").fetchall()


def admit(db, token, floors):
    with db:
        db.execute('BEGIN IMMEDIATE')
        if not enabled(db):
            return False, 'paused'
        rows = pending(db)
        # A dead waiter never passed admission. Running reservations, including
        # possible unobserved descendants, always require explicit reconciliation.
        for old, _, _, _, state, _ in rows:
            if old != token and state == 'waiting' and not still_live(old):
                db.execute("UPDATE jobs SET state='abandoned' WHERE token=?", (old,))
        rows = pending(db)
        available = memory()
        if any(value < floor for value, floor in zip(available, floors)):
            return False, {'available': available, 'required': floors}
        # Only a measured shortage can bypass an older waiting request.
        for first in rows:
            if first[4] != 'waiting':
                continue
            if first[0] == token:
                break
            folder = db.execute('SELECT details FROM jobs WHERE token=?', (first[0],)).fetchone()[0]
            prior = json.loads((Path(folder) / 'plan.json').read_bytes())['floors']
            if all(value >= floor for value, floor in zip(available, prior, strict=True)):
                return False, 'queued'
        else:
            raise ValueError('Waiting reservation lost')
        running = [r for r in rows if r[4] != 'waiting']
        if running and (first[2] == 'guard' or len(running) >= profile('syntax')['slots'] or
                        any(r[2] != 'syntax' or r[4] == 'inspect' for r in running)):
            return False, 'reserved'
        db.execute("UPDATE jobs SET state='running' WHERE token=?", (token,))
        return True, available


def report(path, info):
    with path.open('x', encoding='utf-8') as f:
        json.dump(info, f, indent=2)


def require_retirement(job, info):
    # Require only this controller in its tracking group before reading bodies.
    # Clear earlier observations so a failed later query cannot retain zero.
    info.pop('remainingChildren', None)
    count = active(job)
    if type(count) is not int or count < 1:
        raise ValueError('Tracking controller membership unavailable. Inspect before recovery')
    info['remainingChildren'] = count - 1
    if info['remainingChildren']:
        raise ValueError('Descendants still active. Inspect before recovery')


def run_slot(db, home, a):
    # Reserve and run once; fence postflight reads and retain uncertain custody.
    cmd, floors = plan(a)
    check_source(a)
    token = uuid.uuid4().hex
    directory = home / token
    directory.mkdir()
    job, observer = watch_and_join(directory)
    info = dict(token=token, owner=a.by, pid=os.getpid(), mode=a.mode, root=str(Path.cwd()),
                head=a.head, file=str(a.file), sha256=a.sha256, runtime=cmd[0],
                runtimeHash=sha(Path(cmd[0])), floors=floors, created=time.time(), command=cmd,
                callerCwd=str(a.caller_cwd or Path.cwd()), controller=controller_identity())
    report(directory / 'plan.json', info)
    with db:
        db.execute("INSERT INTO jobs VALUES(?,?,?,?,'waiting',?,?)",
                   (token, a.by, a.mode, os.getpid(), int(time.time()), str(directory)))
    deadline = time.monotonic() + a.wait
    state, code, started = 'refused', 75, False
    try:
        while True:
            if observer.poll() is not None:
                raise ValueError('Reservation witness exited')
            ok, info['admission'] = admit(db, token, floors)
            if ok:
                break
            if info['admission'] == 'paused' or time.monotonic() >= deadline:
                return code
            time.sleep(min(2, max(0, deadline - time.monotonic())))
        check_source(a)
        if controller_identity() != info['controller']:
            raise ValueError('Controller changed while waiting')
        if sha(Path(cmd[0])) != info['runtimeHash']:
            raise ValueError('Runtime changed while waiting')
        info['before'] = memory()
        if not enabled(db) or any(x < y for x, y in zip(info['before'], floors)):
            return code
        if a.mode == 'guard':
            # The same reviewed script and arguments are a single occurrence.
            # A retry uses a new namespace, retaining the previous failure.
            identity = json.dumps([str(a.file).casefold(), a.sha256.lower(), *[s.casefold() for s in a.args]])
            with db:
                if not db.execute('INSERT OR IGNORE INTO launches VALUES(?,?)', (identity, token)).rowcount:
                    raise ValueError('Caller already consumed. Prepare a fresh reviewed namespace')
        env = os.environ.copy()
        if a.mode == 'syntax':
            env = {k: v for k, v in env.items() if k.upper() in ('SYSTEMROOT','WINDIR','TEMP','TMP')}
        with (directory / 'stdout.log').open('xb') as out, (directory / 'stderr.log').open('xb') as err:
            info['start'] = time.time()
            started = True
            result = subprocess.run(cmd, stdout=out, stderr=err, stdin=subprocess.DEVNULL,
                                    cwd=a.caller_cwd, env=env, timeout=profile(a.mode)['timeoutSeconds'])
            code = info['childExit'] = result.returncode
        # A returned direct child does not establish descendant retirement.
        # Keep full stream files closed but unread when tracking is uncertain.
        require_retirement(job, info)
        if observer.poll() is not None:
            raise ValueError('Reservation witness failed during execution')
        info['streams'] = {k: sha(directory / k) for k in ('stdout.log', 'stderr.log')}
        check_source(a)
        if controller_identity() != info['controller']:
            raise ValueError('Controller changed during execution')
        if sha(Path(cmd[0])) != info['runtimeHash']:
            raise ValueError('Runtime changed during execution')
        # Retain the final check for any descendants introduced by verification.
        require_retirement(job, info)
        if observer.poll() is not None:
            raise ValueError('Reservation witness failed during execution')
        state = 'failed' if code else 'finished'
    except (OSError, ValueError, subprocess.SubprocessError, KeyboardInterrupt) as exc:
        info['error'] = str(exc) or type(exc).__name__
        state = 'inspect' if started else 'refused'
        code = info.get('childExit') or 2
    finally:
        info.update(state=state, exit=code, end=time.time())
        report(directory / 'result.json', info)
        with db:
            db.execute('UPDATE jobs SET state=? WHERE token=?', (state, token))
        print(json.dumps(dict(state=state, exit=code, evidence=str(directory), reason=info.get('error'),
                              admission=info.get('admission'), childExit=info.get('childExit'))))
    return code


def slot_command(db, home, a):
    initialize(db)
    if a.action == 'run':
        return run_slot(db, home, a)
    if a.action != 'slots':
        if not a.note.strip() or a.by != 'lead':
            raise ValueError('Only the integration lead coordinates cutover and exceptional recovery')
        with db:
            db.execute('BEGIN IMMEDIATE')
            if a.action == 'recover':
                if not any(r[0] == a.token for r in pending(db)):
                    raise ValueError('Unknown or terminal reservation')
                if still_live(a.token):
                    raise ValueError('Live wrapper or descendants. Refusing recovery')
                marker = home / a.token / 'drained.json'
                if not marker.is_file():
                    time.sleep(.3)
                if not marker.is_file() or json.loads(marker.read_bytes()).get('token') != a.token:
                    raise ValueError('Missing independent drain witness. Keep paused for manual reconciliation')
                proof = Path(a.evidence).resolve(strict=True)
                approval = json.loads(proof.read_bytes())
                if (not isinstance(approval, dict) or approval.get('token') != a.token
                        or approval.get('disposition') != 'unqualified'
                        or approval.get('closure') not in ('no-launch', 'all-retired')
                        or not all(approval.get(k) is True for k in
                                   ('birthsChecked', 'streamsClosed', 'noSurvivors', 'profileReconciled'))):
                    raise ValueError('Incomplete recovery attestation')
                artifact = Path(approval['artifact']).resolve(strict=True)
                if not artifact.stat().st_size or sha(artifact) != approval.get('sha256'):
                    raise ValueError('Underlying closure evidence missing or changed')
                report(home / a.token / 'recovery.json', dict(note=a.note, evidence=str(proof),
                       sha256=sha(proof), reconciliation=approval))
                db.execute("UPDATE jobs SET state='recovered' WHERE token=?", (a.token,))
            else:
                if a.action == 'activate' and pending(db):
                    raise ValueError('Drain prior reservations first')
                db.execute('INSERT INTO switches VALUES(?,?,?,?)', (a.action == 'activate', a.by, a.note, int(time.time())))
    print(json.dumps(dict(enabled=enabled(db), queue=pending(db), availableBytes=memory(), evidence=str(home))))
    return 0


if __name__ == '__main__':
    sys.exit(witness(Path(sys.argv[1])))
