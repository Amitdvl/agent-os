"""Exercise only disposable worktrees and the disabled, metadata-only controller."""
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

worker = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(worker.parent))
import worker as module

root = Path(sys.argv[2]).resolve()
donor, receiving = root / 'old', root / 'new'
donor.mkdir()
common = donor / '.git'
dbfile = common / 'worker-flow' / 'work.sqlite'
moved, first, second = 'src/item.py', 'tests/first.py', 'tests/second.py'
names = [moved, first, second]


def run(*args, cwd=None, ok=True):
    # Retain failures from child commands and require the selected status.
    result = subprocess.run(args, cwd=cwd, capture_output=True, timeout=45)
    assert (result.returncode == 0) == ok, (args, result.returncode, result.stderr, result.stdout[:200])
    return result.stdout


def git(*args):
    # Operate only on the temporary repository with a test-local identity.
    return run('git', '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', *args).decode().strip()


def call(*args, ok=True):
    # Use the public CLI and parse only successful complete responses.
    out = run(sys.executable, '-B', worker, *args, ok=ok)
    return json.loads(out) if ok else None


def commit(path, value):
    # Make one regular tracked fixture change and expose its real blob.
    Path(path).write_text(value, encoding='utf8')
    git('add', path)
    git('commit', '-qm', value)
    return git('rev-parse', 'HEAD:' + path)


def receipt(path, data):
    # Bind the exact generated private fixture without reusable test credentials.
    value = json.dumps(data).encode()
    path.write_bytes(value)
    return dict(file=str(path), bytes=len(value), sha256=hashlib.sha256(value).hexdigest())


def state():
    # Compare all durable rows and ordered event bodies, including unaffected items.
    with sqlite3.connect(dbfile) as db:
        return [db.execute('SELECT rowid,* FROM ' + table + ' ORDER BY rowid').fetchall()
                for table in ('work', 'history')]


os.chdir(donor)
git('init', '-q', '--initial-branch=main')
Path('src').mkdir()
Path('tests').mkdir()
commit('tests/existing.py', 'untouched')
old_blob = commit(moved, 'before')
keep = ['keep' + str(i) for i in range(152)]
call('open', 'old', '--kind', 'code', '--by', 'author', '--note', 'keep', '--paths', moved, *keep, '--extra', 'legacy')
commit(moved, 'intervening')
assert commit(moved, 'before') == old_blob
git('worktree', 'add', '-qb', 'topic', str(receiving), 'HEAD')
os.chdir(receiving)
call('carry', 'reminder', '--by', 'author', '--owner', 'author', '--note', 'other', '--ref', 'HEAD')
base, tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD:')
updated = commit(moved, 'change')
test1 = commit(first, 'first')
middle = git('rev-parse', 'HEAD:')
test2 = commit(second, 'second')
end = git('rev-parse', 'HEAD:')
git('branch', 'keep-review')
git('switch', '-qc', 'receiving', base)
call('open', 'new', '--by', 'author', '--kind', 'input,shared,persistence', '--extra', 'syntax,rollback',
     '--note', 'new files', '--paths', first, second)
# The donor already has unrelated transfer history. Only a disposable database is modified.
with sqlite3.connect(dbfile) as db:
    for table in ('work', 'history'):
        db.execute("UPDATE " + table + " SET body=json_set(body,'$.transfers',json('[{\"plan\":\"prior\"}]')) WHERE id='old'")
    db.execute('CREATE TABLE jobs(state TEXT)')
baseline = state()


def entry(oid):
    # Describe complete regular Git entries without treating absence as an empty blob.
    return dict(kind='blob', mode='100644', oid=oid)


rows = [dict(path=name, change='M' if name == moved else 'A', before=entry(old_blob) if name == moved else None,
             after=entry(oid)) for name, oid in zip(names, [updated, test1, test2])]
scope = dict(repository=str(common), source='old', destination='new', owner='author', base=base, baseTree=tree,
             intermediate=middle, endpoint=end, endpointType='tree')
authors = ['author', 'tester']
reviewers = ['peer', 'independent']
evidence = []
for pos, (kind, data) in enumerate(zip(('initial', 'addition', 'composition', 'closure'), (rows[:2], rows[2:], rows, rows))):
    original_pin = receipt(root / ('original-' + kind), dict(kind=kind, entries=data))
    verdict = dict(**scope, kind=kind, entries=data, previous=evidence[:], originals=[original_pin], authors=authors,
                   reviewer=reviewers[pos] if pos < 2 else 'lead', decision='ACCEPT', findings='closed')
    if pos == 1:
        verdict['against'] = entry(updated)
    evidence.append(receipt(root / kind, verdict))
manifest = dict(**scope, entries=rows, evidence=evidence)
trust = common / 'worker-flow' / 'selection'
trust.mkdir()
args = ['old', '--to', 'new', '--owner', 'author', '--by', 'lead']


def prepare(payload=manifest, **overrides):
    # Issue disposable selections independently of the applicant's supplied file.
    doc = receipt(root / 'manifest', payload)
    sel = dict(**scope, authors=authors, reviewers=reviewers, evidence=evidence,
               manifest=doc['sha256'], receiver='lead', decision='SELECT', applicability='current',
               findings='closed', superseded=False)
    sel.update(overrides)
    approval = receipt(root / 'selection', sel)
    route = trust / (approval['sha256'] + '.json')
    shutil.copyfile(approval['file'], route)
    return ['transfer-additions', *args, '--path', moved, '--initial-additions', first, second,
            '--selection', str(route), '--selection-sha256', approval['sha256'],
            '--manifest', doc['file'], '--manifest-sha256', doc['sha256']]


def refuse(command):
    # Require a refusal without a single changed claim or event.
    call(*command, ok=False)
    assert state() == baseline


def indexes():
    # Read the two actual Git admin indexes after deliberately aging regular files.
    return [(common / 'index').read_bytes(), Path(git('rev-parse', '--git-path', 'index')).read_bytes()]


command = prepare()
for path in (donor / moved, receiving / moved):
    old = path.stat().st_mtime - 8
    os.utime(path, (old, old))
prior = indexes()
preview = call(*command)
assert indexes() == prior and state() == baseline
assert len(preview['plan']['originalCheckout']['files'][moved]['changes']) == 2
saved = receipt(root / 'preview', preview)
decision = dict(mode='fresh-additions', plan=preview['digest'], attempt='a' * 32, source='old', destination='new')
consent = receipt(root / 'consent', dict(**decision, owner='author', decision='TRANSFER'))
review = receipt(root / 'review', dict(**decision, reviewer='lead', decision='ACCEPT', intervening='reviewed',
                                      authority='confirmed', holds='clear', additions='absent'))
apply = ['--attempt', decision['attempt'], '--apply', preview['digest'], '--review', review['file'],
         '--review-sha256', review['sha256'], '--consent', consent['file'], '--consent-sha256', consent['sha256']]
check = ['transfer-readback', *args, *apply, '--preview', saved['file'], '--preview-sha256', saved['sha256']]
assert call(*check)['state'] == 'unchanged'
for bad in (dict(endpoint=base), dict(endpoint=middle), dict(base=git('rev-parse', 'HEAD~2')),
            dict(reviewers=['author', 'independent']), dict(superseded=True)):
    refuse(prepare(**bad))
for wrong in (rows[:2], rows + rows[:1], [rows[0] | {'change': 'A'}, *rows[1:]],
              [rows[0] | {'after': entry(test1)}, *rows[1:]], [rows[0] | {'after': entry(updated) | {'mode': '100755'}}, *rows[1:]]):
    refuse(prepare(manifest | {'entries': wrong}))
command = prepare()
original_file = root / 'original-initial'
original_bytes = original_file.read_bytes()
original_file.write_bytes(b'changed')
refuse(command + apply)
original_file.write_bytes(original_bytes)
git('worktree', 'lock', str(receiving))
refuse(command)
git('worktree', 'unlock', str(receiving))
for value in ('../bad', 'tests/aux.py', 'tests/Second.py', first, 'tests/nested/third.py'):
    refuse([value if v == second else v for v in command])
refuse(command + apply[:-4])
refuse(command + apply[:-1] + ['0' * 64])
refuse(command + ['--path', first])
refuse(command + ['third'])
refuse([v for v in command if v != second])
refuse([v if v != 'lead' else 'author' for v in command])
refuse([v if v != 'lead' else 'outsider' for v in command])
refuse(command + ['--path', moved])
refuse(command + apply[:-4] + ['--consent', review['file'], '--consent-sha256', review['sha256']])
git('restore', '--source=keep-review', '--staged', '--', first)
refuse(command)
git('restore', '--staged', '--', first)
for leaf in (first, first.upper().replace('TESTS', 'tests')):
    Path(leaf).write_text('unexpected')
    refuse(command)
    Path(leaf).unlink()
exclude = common / 'info' / 'exclude'
exclude.write_text(first + '\n')
refuse(command)
exclude.write_text('')
git('update-index', '--skip-worktree', 'tests/existing.py')
refuse(command)
git('update-index', '--no-skip-worktree', 'tests/existing.py')
with sqlite3.connect(dbfile) as db:
    db.execute("INSERT INTO jobs VALUES ('inspect')")
call(*command, ok=False)
with sqlite3.connect(dbfile) as db:
    db.execute('DELETE FROM jobs')
assert state() == baseline
def restore_fixture():
    # Restore the isolated database exactly for distinct injected outcomes, including original row positions.
    with sqlite3.connect(dbfile) as db:
        for table, records in zip(('work','history'), baseline):
            db.execute('DELETE FROM ' + table)
            db.executemany('INSERT INTO ' + table + '(rowid,' + ('id,body' if table == 'work' else 'id,actor,action,body')
                           + ') VALUES (' + ','.join('?' * len(records[0])) + ')', records)
    assert state() == baseline


for query in ("UPDATE work SET body=json_set(body,'$.hold',1) WHERE id='old'",
              "UPDATE work SET body=json_set(body,'$.paths',json('[\"tests/\"]')) WHERE id='reminder'",
              "INSERT INTO history SELECT * FROM history WHERE id='new'",
              "UPDATE history SET actor='changed' WHERE id='old'"):
    with sqlite3.connect(dbfile) as db:
        db.execute(query)
    prior_refusal = state()
    call(*command, *apply, ok=False)
    assert state() == prior_refusal
    restore_fixture()
for stop in (1, 2):
    def interrupted(db, row, action, actor):
        # Raise after a real save inside the same immediate transaction.
        original(db, row, action, actor)
        if action == ('transfer-out', 'transfer-in')[stop - 1]:
            raise RuntimeError('injected')
    original = module.save
    try:
        with patch.object(module, 'save', interrupted), patch.object(sys, 'argv', [str(worker), *command, *apply]):
            module.main()
    except RuntimeError as ex:
        assert str(ex) == 'injected'
    else:
        raise AssertionError('not interrupted')
    assert state() == baseline and call(*check)['state'] == 'unchanged'
for failure in ('no-output', 'truncated', 'broken-pipe', 'discarded'):
    response = []
    def disrupt(output):
        # Exercise separate failures at the actual print boundary, after transaction exit.
        if failure == 'truncated':
            response.append(output[:10])
        if failure == 'broken-pipe':
            raise BrokenPipeError('original')
        if failure != 'discarded':
            raise RuntimeError('lost')
    with patch('builtins.print', disrupt), patch.object(sys, 'argv', [str(worker), *command, *apply]):
        try:
            assert module.main() == 0 and failure == 'discarded'
        except (RuntimeError, BrokenPipeError) as exc:
            assert str(exc) in ('lost', 'original')
    assert bool(response) == (failure == 'truncated')
    assert call(*check)['state'] == 'paired'
    restore_fixture()


def contend(_):
    # Send simultaneous approved attempts only against this disposable, restored fixture.
    return subprocess.run([sys.executable, '-B', worker, *command, *apply], capture_output=True, timeout=60).returncode


with ThreadPoolExecutor(max_workers=2) as pool:
    assert sorted(pool.map(contend, range(2))) == [0, 2]
assert call(*check)['state'] == 'paired'
after = state()
call(*command, *apply, ok=False)
assert state() == after
old, new = call('show', 'old'), call('show', 'new')
assert len(old['paths']) == 152 and new['paths'] == names and old['transfers'][0] == {'plan': 'prior'}
assert old['transfers'][-1] == new['transfers'][-1] and old['proofs'] == new['proofs'] == {}
assert set(new['required']) == {'compatibility','consumer','legacy','focused','syntax','rollback','browser','fault','restart','replay'}
assert after[1][:-2] == baseline[1]
for query in ("DELETE FROM history WHERE action='transfer-in'", "UPDATE history SET actor='other' WHERE action='transfer-out'",
              "INSERT INTO history SELECT * FROM history WHERE action='transfer-in'", "UPDATE work SET body='{}' WHERE id='reminder'"):
    with sqlite3.connect(dbfile) as db:
        db.execute(query)
    call(*check, ok=False)
    with sqlite3.connect(dbfile) as db:
        for table, records in zip(('work','history'), after):
            db.execute('DELETE FROM ' + table)
            db.executemany('INSERT INTO ' + table + '(rowid,' + ('id,body' if table == 'work' else 'id,actor,action,body')
                           + ') VALUES (' + ','.join('?' * len(records[0])) + ')', records)
# Ordinary verification remains a separate later operation.
git('restore', '--source=keep-review', '--worktree', '--', *names)
git('add', *names)
git('commit', '-qm', 'selected')
assert git('rev-parse','HEAD:') == end
call('freeze', 'new', '--by', 'author', '--note', 'three files')
print('scope, stale indexes, selection, refusal, rollback, lost response, paired readback and ordinary freeze passed')
