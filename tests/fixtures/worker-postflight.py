"""Exercise the whole slot tail with disposable files and fake tracking calls."""
import contextlib
import importlib.util
import io
import json
import sqlite3
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


def exercise(module_path, scenario):
    # Import inert controller code and replace every launch/host hook before use.
    spec = importlib.util.spec_from_file_location('postflight_subject', module_path)
    subject = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(subject)
    events, after_child = [], [False]
    counts = iter([1, 2] if scenario == 'late-survivor' else [1, 1])
    child_exit = 7 if scenario.endswith('child7') else 0
    observer_calls = [0]

    def protected(kind, value=None):
        # Record body observations only after the simulated guarded child returns.
        if after_child[0]:
            events.append(kind)
        return value

    def source(_):
        # Stand in for all source Git queries and selected-file reads.
        protected('source')
        if after_child[0] and scenario == 'source-drift':
            raise ValueError('Checkout changed; review the new revision')

    def identity():
        # Model controller/runtime/config body hashing without touching the host.
        return protected('controller', {'fixed': 'identity'})

    def digest(path):
        # Distinguish retained stream bodies from runtime executable bodies.
        kind = 'stream:' + path.name if path.name.endswith('.log') else 'runtime'
        return protected(kind, 'fixed-digest')

    def query(_):
        # Inject known survivors, unknown query status and malformed counts.
        events.append('tracking')
        if scenario.startswith('query-error'):
            raise OSError('Tracking query unavailable')
        if scenario == 'late-query-error' and events.count('tracking') == 2:
            raise OSError('Later tracking query unavailable')
        if scenario.startswith('survivor'):
            return 2
        if scenario == 'missing-controller':
            return 0
        if scenario == 'malformed-count':
            return True
        return next(counts)

    def poll():
        # Keep the existing admission poll live and optionally fail postflight.
        observer_calls[0] += 1
        if after_child[0]:
            events.append('witness')
        return 9 if after_child[0] and scenario == 'witness-failed' else None

    def child(command, **kwargs):
        # Write actual disposable pipes while starting no process or runtime.
        assert command == ['qualified-runtime']
        kwargs['stdout'].write(b'complete original stdout\n')
        kwargs['stderr'].write(b'complete original stderr\n')
        after_child[0] = True
        if scenario == 'stream-failed':
            raise OSError('Output stream failure')
        if scenario == 'timeout':
            raise subject.subprocess.TimeoutExpired(command, 1)
        return SimpleNamespace(returncode=child_exit)

    with tempfile.TemporaryDirectory(prefix='postflight-fixture-') as folder:
        home = Path(folder)
        db = sqlite3.connect(':memory:')
        subject.initialize(db)
        args = SimpleNamespace(by='fixture', mode='guard', head='reviewed-head',
                               file=home / 'caller.ps1', sha256='a' * 64,
                               caller_cwd=None, wait=0, args=['-Fixture'])
        planned = (['qualified-runtime'], (1, 1))
        if not hasattr(subject, 'SETTINGS'):
            planned = (['qualified-runtime'], 'fixed-digest', (1, 1))
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            replacements = dict(plan=lambda _: planned, check_source=source,
                                controller_identity=identity, sha=digest,
                                watch_and_join=lambda _: ('fake-job', SimpleNamespace(poll=poll)),
                                admit=lambda *_: (True, (2, 2)), memory=lambda: (2, 2),
                                enabled=lambda _: True, active=query,
                                profile=lambda _: {'timeoutSeconds': 1})
            for name, value in replacements.items():
                stack.enter_context(patch.object(subject, name, value, create=True))
            stack.enter_context(patch.object(subject.subprocess, 'run', child))
            stack.enter_context(contextlib.redirect_stdout(output))
            code = subject.run_slot(db, home, args)
        receipt_file = next(home.glob('*/result.json'))
        receipt = json.loads(receipt_file.read_text(encoding='utf-8'))
        queued = db.execute('SELECT state FROM jobs').fetchone()[0]
        launches = db.execute('SELECT COUNT(*) FROM launches').fetchone()[0]
        raw = {name: (receipt_file.parent / name).read_text(encoding='utf-8')
               for name in ('stdout.log', 'stderr.log')}
        db.close()
    return dict(code=code, receipt=receipt, events=events, queued=queued,
                launches=launches, raw=raw, public=json.loads(output.getvalue()))


if __name__ == '__main__':
    print(json.dumps(exercise(Path(sys.argv[1]), sys.argv[2])))
