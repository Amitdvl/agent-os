"""Autonomous Delivery handoffs. Run at a project Git root with Python 3.13 -B."""
import argparse
import hashlib
import json
import math
import os
import re
import sqlite3
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

from worker_slots import configure_slots, controller_identity, slot_command, settings

KINDS = {
    'code': {'focused', 'consumer'},
    'render': {'browser', 'reference'},
    'input': {'browser', 'fault'},
    'multiplayer': {'browser', 'two-clients', 'reconnect'},
    'persistence': {'browser', 'restart', 'replay'},
    'economy': {'browser', 'restart', 'replay', 'rollback'},
    'performance': {'baseline', 'comparison'},
    'shared': {'compatibility'},
    'asset': {'provenance', 'reference', 'browser'},
    'animation': {'browser', 'reference', 'timing'},
}
TERMINAL = {'accepted', 'rejected', 'superseded'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(['git', *args], encoding='utf-8').rstrip('\n')


def commit(ref):
    return git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')


def digest(path):
    with open(path, 'rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def identity(value):
    require(re.fullmatch('[a-z][a-z0-9-]{0,62}', value), 'Use lowercase names with digits or hyphens')
    return value


def fields(values):
    return {identity(x) for x in values.split(',')}


def paths(values):
    result = []
    for value in values:
        value = value.replace('\\', '/')
        require(not re.search(r'[:*?"<>|]', value) and all(
            p and p.rstrip(' .') == p and p.lower() != '.git' for p in value.rstrip('/').split('/')
        ), 'Use exact repository-relative files or directories ending in /')
        result.append(value.casefold())
    return sorted(set(result))


def covers(scope, name):
    return any(name == p or p.endswith('/') and name.startswith(p) for p in scope)


@contextmanager
def transaction(db):
    with db:
        db.execute('BEGIN IMMEDIATE')
        yield


def find(db, key):
    row = db.execute('SELECT body FROM work WHERE id=?', (key,)).fetchone()
    require(row, 'Unknown work item ' + key)
    return json.loads(row[0])


def save(db, row, action, actor):
    row['updated'] = int(time.time())
    data = json.dumps(row, ensure_ascii=False)
    db.execute('INSERT OR REPLACE INTO work VALUES(?,?)', (row['id'], data))
    db.execute('INSERT INTO history VALUES(?,?,?,?)', (row['id'], actor, action, data))


def summarize(row):
    return {k: row.get(k) for k in ('id', 'owner', 'status', 'next', 'note', 'head', 'updated')} | {
        'missing': sorted(set(row['required']) - row['proofs'].keys())}


def snapshot(row):
    require(str(Path.cwd()) == row['root'], 'Use the original checkout for this work item')
    require(not git('status', '--porcelain=v1', '--untracked-files=all'), 'Commit changes in an isolated clean checkout first')
    head = commit('HEAD')
    base = row['base']
    require(git('merge-base', head, base) == base, 'Base is not an ancestor')
    changes = git('diff', '--no-renames', '--name-only', '-z', base, head).strip('\0').split('\0')
    require(changes != [''], 'No changes since base')
    outside = [p for p in changes if not covers(row['paths'], p.casefold())]
    require(not outside, 'Unclaimed changes: ' + ', '.join(outside))
    subprocess.run(['git', 'diff', '--check', base, head], stdout=sys.stderr, check=True)
    return head


def evidence(path):
    path = Path(path).resolve(strict=True)
    require(path.is_file() and path.stat().st_size, 'Evidence must be a nonempty file')
    return {'file': str(path), 'sha256': digest(path)}


def verify(row):
    require(row['head'] and snapshot(row) == row['head'], 'Source changed; freeze again')
    for proof in row['proofs'].values():
        require(evidence(proof['file'])['sha256'] == proof['sha256'], 'Evidence changed: ' + proof['file'])
        if 'run' in proof:
            checked_run(row, proof['run'])
    missing = summarize(row)['missing']
    require(not missing, 'Missing successful checks: ' + ', '.join(missing))


def unique_fields(pairs):
    require(len(dict(pairs)) == len(pairs), 'Duplicate evidence field')
    return dict(pairs)


def physical(path, missing=False):
    # Reject redirected or ambiguous paths, including broken links and junctions.
    path = Path(path)
    require(path.is_absolute() and '..' not in path.parts, 'Use an absolute physical path')
    for part in [*reversed(path.parents), path]:
        try:
            info = part.lstat()
        except FileNotFoundError:
            if missing:
                return False
            raise
        require(not part.is_symlink() and not part.is_junction()
                and not getattr(info, 'st_file_attributes', 0) & 1024, 'Redirected evidence')
    require(path.is_file() and info.st_nlink == 1, 'Use a single ordinary file')
    return True


def historical_identity(path, expected):
    # The receiver supplies a separately qualified identity. Never import old code.
    physical(path)
    require(Path(path).stat().st_size <= 65536, 'Oversized controller identity')
    raw = Path(path).read_bytes()
    require(hashlib.sha256(raw).hexdigest() == expected, 'Qualification digest mismatch')
    identity = json.loads(raw, object_pairs_hook=unique_fields)
    require(isinstance(identity, dict) and set(identity) == {'python', 'files'}
            and identity['python'] == sys.version and isinstance(identity['files'], dict),
            'Expected original Python and controller files')
    files = identity['files']
    workers = [Path(name) for name in files if Path(name).name == 'worker.py']
    require(len(workers) == 1, 'Expected one original controller')
    worker = workers[0]
    required = {str(worker), str(worker.with_name('worker_slots.py')), str(Path(sys.executable).resolve())}
    require(set(files) in (required, required | {str(worker.with_name('runtime.json'))})
            and identity != controller_identity(), 'Expected exact historical controller set')
    for name, sha in files.items():
        physical(name)
        require(digest(name) == sha, 'Historical controller changed')
    return identity


def historical_input(row, data, landed):
    # A retired input can only be witnessed by the same tracked path and raw bytes.
    original, root = Path(data['file']), Path(row['root'])
    relative = original.relative_to(root)
    name = relative.as_posix()
    require(str(original) == data['file'] == str(root / relative) and root.is_absolute()
            and str(root) == row['root'] and '..' not in root.parts
            and relative.parts and '..' not in relative.parts and ':' not in name and '\\' not in name
            and original.suffix in ('.js', '.mjs', '.cjs') and covers(row['paths'], name.casefold()),
            'Historical syntax input outside claimed source')
    require(data['command'] == [data['runtime'], '--max-old-space-size=128', '--max-semi-space-size=4',
                                '--check', data['file']], 'Changed historical syntax command')
    target = Path.cwd() / relative
    physical(target)
    entries = []
    for ref in (row['head'], landed, 'HEAD'):
        # Reject ambiguous case aliases at every component of the Git path.
        tree = ref
        for part in relative.parts:
            rows = git('--no-replace-objects', 'ls-tree', '-z', tree).split('\0')
            matches = [r.partition('\t') for r in rows if r.partition('\t')[2].casefold() == part.casefold()]
            require(len(matches) == 1 and matches[0][2] == part, 'Ambiguous or missing historical path')
            meta = matches[0][0]
            tree = meta.split()[-1]
        require(meta.startswith(('100644 blob ', '100755 blob ')), 'Expected a tracked regular file')
        entries.append(meta)
    require(len(set(entries)) == 1 and not git('status', '--porcelain=v1', '--untracked-files=all'),
            'Historical source or receiving checkout changed')
    require(git('--literal-pathspecs', 'ls-files', '-v', '-z', '--', name) == 'H ' + name + '\0',
            'Receiving input must be tracked and visible')
    if physical(original, missing=True):
        require(digest(original) == data['sha256'].lower(), 'Original input changed')
        return original
    # A deleted file in a surviving checkout is a change, not a retired checkout.
    try:
        root.lstat()
    except FileNotFoundError:
        pass
    else:
        raise ValueError('Author checkout still exists')
    # All three exact entries share one mode and object ID. Hash the raw object once.
    with subprocess.Popen(['git', '--no-replace-objects', 'cat-file', 'blob', tree],
                          stdout=subprocess.PIPE) as reader:
        raw_hash = hashlib.file_digest(reader.stdout, 'sha256').hexdigest()
        require(reader.wait() == 0 and raw_hash == data['sha256'].lower(), 'Historical Git bytes changed')
    return None


def historical_success(value):
    # JSON booleans and floating-point zero are not process exit codes or counts.
    require(type(value) is int and value == 0, 'Expected an exact integer zero in historical evidence')


def checked_run(row, token, historical=None):
    require(re.fullmatch('[a-f0-9]{32}', token), 'Use a reservation token')
    directory = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir')) / 'worker-flow' / token
    result = directory / 'result.json'
    if historical:
        physical(result)
    raw = result.read_bytes()
    data = json.loads(raw, object_pairs_hook=unique_fields) if historical else json.loads(raw)
    if historical:
        proof, expected, landed = historical
        require(proof['file'] == str(result) and hashlib.sha256(raw).hexdigest() == proof['sha256']
                and proof['by'] == row['owner'] and data.get('mode') == 'syntax',
                'Expected exact frozen syntax proof')
        require(data.get('controller') == expected, 'Historical controller mismatch')
        for field in ('exit', 'childExit', 'remainingChildren'):
            historical_success(data.get(field))
        for name in ('stdout.log', 'stderr.log', 'drained.json'):
            physical(directory / name)
        drain = json.loads((directory / 'drained.json').read_bytes(), object_pairs_hook=unique_fields)
        require(isinstance(drain, dict) and drain.get('token') == token, 'Invalid drain evidence')
        finished = drain.get('finished')
        require(type(finished) in (int, float) and finished > 0 and finished < math.inf,
                'Invalid drain timestamp')
        physical(data['runtime'])
        runner = historical_input(row, data, landed)
    else:
        runner = data['file']
        require(data.get('controller') == controller_identity(), 'Controller changed. Reconcile prior evidence separately')
    require(data['token'] == token and data['head'] == row['head'] and data['root'] == row['root']
            and data['owner'] == row['owner'], 'Run is from a different assignment or revision')
    require(data['state'] == 'finished' and data['exit'] == data['childExit'] == data['remainingChildren'] == 0,
            'Only a finished successful run may be linked')
    for name in ('stdout.log', 'stderr.log'):
        require(digest(directory / name) == data['streams'][name], 'Run stream changed')
    if not historical or runner is not None:
        require(digest(runner) == data['sha256'].lower(), 'Runner or runtime changed')
    require(digest(data['runtime']) == data['runtimeHash'], 'Runner or runtime changed')
    return result, data['mode']


def release_contract(row):
    # Bind the immutable source assignment and retained verification, not later edits.
    keys = ('id', 'owner', 'root', 'base', 'head', 'paths', 'kinds', 'required', 'proofs', 'review')
    payload = {key: row.get(key) for key in keys}
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode('utf-8')).hexdigest()


def released_claim(db, row):
    # Only an explicit recorded transition can relinquish this nonterminal claim.
    release = row.get('claim_release')
    if row.get('status') != 'verification' or not isinstance(release, dict):
        return False
    if (release.get('schemaVersion') != 1 or release.get('actor') != row.get('owner')
            or release.get('head') != row.get('head') or release.get('paths') != row.get('paths')
            or release.get('root') != row.get('root') or release.get('contract') != release_contract(row)):
        return False
    successor = db.execute('SELECT body FROM work WHERE id=?', (release.get('verification_id'),)).fetchone()
    if not successor:
        return False
    successor = json.loads(successor[0])
    if (successor.get('status') != 'verification-reminder'
            or successor.get('owner') != row.get('owner') or successor.get('reference') != row.get('head')
            or successor.get('verification_for') != row.get('id') or successor.get('paths') != []
            or successor.get('proofs') != {}):
        return False
    for actor, body in db.execute('SELECT actor,body FROM history WHERE id=? AND action=?', (row['id'], 'release-claim')):
        recorded = json.loads(body)
        if actor == row['owner'] and recorded.get('status') == 'verification' and recorded.get('claim_release') == release:
            return True
    return False


def release_source(row):
    # Unrelated integration commits may advance HEAD while this exact scope stays frozen.
    require(Path.cwd().resolve() == Path(row['root']).resolve(), 'Use the recorded source checkout to release or reacquire a claim')
    require(not git('status', '--porcelain=v1', '--untracked-files=all'), 'Commit changes in an isolated clean checkout first')
    frozen = row.get('head')
    require(isinstance(frozen, str) and re.fullmatch('[0-9a-f]{40}', frozen), 'A full frozen source revision is required')
    require(commit(frozen) == frozen, 'Frozen source revision is unavailable')
    actual = commit('HEAD')
    require(git('merge-base', actual, frozen) == frozen, 'Frozen source is not an ancestor of this checkout')
    scope = row.get('paths')
    require(isinstance(scope, list) and scope and paths(scope) == scope, 'Recorded source scope is invalid')
    changes = git('diff', '--no-renames', '--name-only', '-z', frozen, actual).strip('\0').split('\0')
    changed = [path for path in changes if path and (covers(scope, path.casefold())
               or any(part.endswith('/') and path.casefold() == part.rstrip('/') for part in scope))]
    require(not changed, 'Frozen source scope changed: ' + ', '.join(changed))
    for proof in row['proofs'].values():
        require(evidence(proof['file'])['sha256'] == proof['sha256'], 'Evidence changed: ' + proof['file'])
    if row.get('review'):
        require(evidence(row['review']['file'])['sha256'] == row['review']['sha256'], 'Review changed')
    return {'head': actual, 'tree': git('rev-parse', actual + '^{tree}'), 'changed_paths': changed}


def claims(db, item, scope):
    for key, data in db.execute('SELECT id, body FROM work'):
        other = json.loads(data)
        if key == item or other['status'] in TERMINAL | {'submitted', 'integrated'}:
            continue
        if released_claim(db, other):
            continue
        conflicts = [p for p in scope if covers(other['paths'], p)] + [
            p for p in other['paths'] if covers(scope, p)]
        require(not conflicts, f"Ownership conflict with {key} ({other['owner']}): {conflicts}")


def frozen_evidence(row, historical=None):
    # Check retained source and review credit without pretending the receiver is the author checkout.
    require(row.get('head') and not summarize(row)['missing'], 'Missing frozen source or successful checks')
    require(commit(row['head']) == row['head'], 'Frozen source is unavailable')
    for gate, proof in row['proofs'].items():
        if historical:
            historical_success(proof.get('exit'))
        require(evidence(proof['file'])['sha256'] == proof['sha256'] and proof.get('exit') == 0,
                'Successful evidence changed')
        if 'run' in proof:
            checked_run(row, proof['run'], (proof, *historical) if historical and gate == 'syntax' else None)
    review = row.get('review', {})
    require(review.get('by') != row['owner'] and review.get('head') == row['head']
            and review.get('file') and evidence(review['file'])['sha256'] == review.get('sha256'),
            'Independent review changed or missing')


def receiving_source(row, target):
    # Compare the full change list against normalized scope, including directory-root replacements.
    changed = git('diff', '--no-renames', '--name-only', '-z', row['head'], target).strip('\0').split('\0')
    require(not any(path and (covers(row['paths'], path.casefold()) or any(
            scope.endswith('/') and path.casefold() == scope.rstrip('/') for scope in row['paths']))
            for path in changed), 'Landed claimed source differs from the reviewed snapshot')
    dirty = git('diff', '--no-renames', '--name-only', '-z', 'HEAD').strip('\0').split('\0')
    dirty += git('ls-files', '--others', '--exclude-standard', '-z').strip('\0').split('\0')
    require(not any(path and (covers(row['paths'], path.casefold()) or any(
            scope.endswith('/') and path.casefold() == scope.rstrip('/') for scope in row['paths']))
            for path in dirty), 'Receiving claimed source has uncommitted changes')


def handoff_policy():
    # Treat allowlists as exact actor arrays, never substring matches or inferred permissions.
    policy = settings().get('handoffPolicy', {})
    require(isinstance(policy, dict) and set(policy) <= {'designationActors', 'receivers'},
            'Invalid project handoff policy')
    for key in ('designationActors', 'receivers'):
        actors = policy.get(key, [])
        require(isinstance(actors, list) and all(isinstance(value, str) for value in actors)
                and len(set(actors)) == len(actors), 'Handoff actor allowlists must be exact unique arrays')
        for actor in actors:
            identity(actor)
    return policy


def receiver_authority(row, actor, action, designated=False):
    # Per-item acknowledgment limits the designated actor to this source, target and action.
    if not designated and row['owner'] != 'lead' and actor == 'lead':
        return
    assignment = row.get('receiver', {})
    policy = handoff_policy()
    require(actor != row['owner'] and actor in policy.get('receivers', [])
            and assignment.get('actor') == actor and assignment.get('acknowledged') is True
            and assignment.get('head') == row.get('head') and action in assignment.get('actions', [])
            and assignment.get('target') == str(Path.cwd().resolve()),
            'Only the independent integration lead or acknowledged scoped receiver closes handoffs')
    require(assignment.get('policy_hash') == hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest(),
            'Receiver project policy changed; revoke and designate again')
    require(evidence(assignment['authority']['file'])['sha256'] == assignment['authority']['sha256'],
            'Receiver authority evidence changed')
    acknowledgment = assignment.get('acknowledgment', {})
    require(acknowledgment.get('file') and evidence(acknowledgment['file'])['sha256'] == acknowledgment.get('sha256'),
            'Receiver acknowledgment evidence changed')


def receiver_transition(db, row, a, actor):
    # Journal designation, independent acknowledgment and revocation inside the same transaction.
    policy = handoff_policy()
    if a.action == 'designate':
        require(actor in policy.get('designationActors', []), 'No project authority to designate a receiver')
        require(row.get('head') and row['status'] in ('frozen', 'reviewed', 'submitted', 'integrated'),
                'Designate only for frozen source')
        peer = identity(a.peer)
        require(peer != row['owner'] and peer in policy.get('receivers', []),
                'Receiver must be an independently authorized project actor')
        require(not row.get('receiver'), 'Revoke the existing receiver before replacement')
        target = Path(a.target)
        require(target.is_absolute() and target.resolve(strict=True).is_dir(), 'Use the exact receiving checkout')
        target = target.resolve()
        top = subprocess.check_output(['git', '-C', str(target), 'rev-parse', '--show-toplevel'],
                                      encoding='utf-8').strip()
        require(Path(top).resolve() == target, 'Receiving target must be a Git root')
        require(subprocess.check_output(['git', '-C', str(target), 'rev-parse', '--path-format=absolute',
                                        '--git-common-dir'], encoding='utf-8').strip()
                == git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'Receiving repository mismatch')
        allowed = fields(a.actions)
        require(allowed and allowed <= {'integrate', 'accept', 'reject', 'supersede', 'return'},
                'Use explicit supported receiver operations')
        row['receiver'] = dict(actor=peer, designated_by=actor, head=row['head'], target=str(target),
                               actions=sorted(allowed), authority=evidence(a.file), acknowledged=False,
                               policy_hash=hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest())
    elif a.action == 'acknowledge':
        assignment = row.get('receiver', {})
        require(actor != row['owner'] and actor == assignment.get('actor')
                and actor in policy.get('receivers', []) and assignment.get('head') == row.get('head')
                and str(Path.cwd().resolve()) == assignment.get('target'), 'Assigned receiving actor and target only')
        require(not assignment.get('acknowledged'), 'Receiver already acknowledged')
        require(assignment.get('policy_hash') == hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest(),
                'Receiver project policy changed')
        require(evidence(assignment['authority']['file'])['sha256'] == assignment['authority']['sha256'],
                'Receiver authority evidence changed')
        assignment['acknowledged'] = True
        assignment['acknowledgment'] = evidence(a.file)
    else:
        assignment = row.get('receiver', {})
        require(assignment and actor in policy.get('designationActors', []), 'No project authority to revoke')
        row.setdefault('receiver_history', []).append(assignment | {'revoked_by': actor, 'reason': a.note})
        row.pop('receiver')
    save(db, row, a.action, actor)
    return summarize(row)


def modify(db, a):
    action, actor, key = a.action, identity(a.by), identity(a.id)
    require(a.note.strip(), 'Describe the outcome, blocker or next action')
    if action == 'carry':
        require(not db.execute('SELECT 1 FROM work WHERE id=?', (key,)).fetchone(), 'Duplicate work id')
        owner = identity(a.owner)
        require(actor in (owner, 'lead', 'rollout'), 'Only record your own backlog')
        row = dict(id=key, owner=owner, next=owner, status='pending', outcome=a.note,
                   paths=[], required=[], proofs={}, reference=commit(a.ref))
    elif action == 'open':
        existing = db.execute('SELECT body FROM work WHERE id=?', (key,)).fetchone()
        if existing:
            pending = json.loads(existing[0])
            require(pending['status'] == 'pending' and pending['owner'] == actor, 'Duplicate work id')
            require(not pending.get('verification_for'), 'Verification-only successors cannot acquire source claims')
        scope = paths(a.paths)
        claims(db, key, scope)
        rules = gate_rules()
        kinds = fields(a.kind) | {'code'}
        require(kinds <= rules.keys(), 'Unknown kind. Use ' + ','.join(rules))
        required = set.union(*(rules[k] for k in kinds))
        if a.extra:
            required.update(fields(a.extra))
        row = dict(id=key, owner=actor, root=str(Path.cwd()), base=commit(a.base), head=None,
                   paths=scope, kinds=sorted(kinds), required=sorted(required), proofs={},
                   status='working', outcome=a.note, next=actor)
    else:
        row = find(db, key)
        state, owner = row['status'], row['owner']
        require(state not in TERMINAL, 'Closed item. Create a follow-up instead')
        if action in ('designate', 'acknowledge', 'revoke'):
            return receiver_transition(db, row, a, actor)
        if action == 'annotate':
            require(actor == owner and state in ('pending', 'verification-reminder'), 'Only the owner may annotate a pending or verification-only dependency')
            row.setdefault('updates', []).append(dict(note=a.note, files=[evidence(p) for p in a.file]))
            row.update(note=a.note, next=identity(a.next or owner))
            save(db, row, action, actor)
            return summarize(row)
        if action in ('integrate', 'accept', 'reject', 'supersede', 'return'):
            receiver_authority(row, actor, action)
        elif action == 'review':
            require(actor == row['next'] and actor != owner and state == 'review', 'Assigned independent reviewer only')
        else:
            require(actor == owner, 'Return this to the owning worker')
            require(state != 'pending', 'Adopt the item with open and its real base and paths')
            require(state not in ('submitted', 'integrated'), 'Lead must return or close this handoff')
        if action == 'release-claim':
            require(state == 'frozen', 'Only a frozen source claim can enter verification-only state')
            require(a.other != key, 'Choose a separate verification-only successor')
            successor = find(db, identity(a.other))
            require(successor['owner'] == owner and successor['status'] == 'pending'
                    and successor.get('paths') == [] and successor.get('proofs') == {}
                    and successor.get('required') == [] and successor.get('reference') == row.get('head'),
                    'Successor must be a same-owner pending verification-only record at the exact frozen revision')
            require(not successor.get('verification_for'), 'Verification-only successor was already used')
            for (body,) in db.execute('SELECT body FROM work'):
                release = json.loads(body).get('claim_release')
                require(not isinstance(release, dict) or release.get('verification_id') != a.other,
                        'Verification-only successor was already used')
            readback = release_source(row)
            row['claim_release'] = dict(schemaVersion=1, actor=actor, head=row['head'], paths=list(row['paths']),
                    root=row['root'], contract=release_contract(row), verification_id=a.other,
                    reason=a.note, source_readback=readback)
            row.update(status='verification', next=owner)
            successor['status'] = 'verification-reminder'
            successor['verification_for'] = key
            successor['verification_missing'] = summarize(row)['missing']
            save(db, successor, 'link-verification', actor)
        elif action == 'claim':
            require(state in ('working', 'blocked'), 'Claims change only while working or blocked')
            scope = paths(row['paths'] + a.paths)
            claims(db, key, scope)
            row['paths'] = scope
        elif action == 'reopen':
            require(state in ('review', 'reviewed', 'frozen', 'verification'), 'Only reopen a pending or reviewed snapshot')
            if state == 'verification':
                require(released_claim(db, row), 'Verification claim release is invalid')
                require(Path.cwd().resolve() == Path(row['root']).resolve(), 'Use the recorded source checkout to reacquire a claim')
                claims(db, key, row['paths'])
                row.pop('claim_release')
            row.pop('historicalSyntax', None)
            row.pop('review', None)
            if row.get('receiver'):
                row.setdefault('receiver_history', []).append(row.pop('receiver') | {'invalidated_by': actor, 'reason': a.note})
            row.update(status='working', next=owner, proofs={})
        elif action in ('block', 'resume'):
            require(state in ('working', 'blocked', 'frozen'), 'Do not silently cancel peer review')
            row.update(status='blocked' if action == 'block' else 'working', next=identity(getattr(a, 'next', None) or actor))
        elif action == 'freeze':
            require(state in ('working', 'blocked', 'frozen'), 'Return review findings before changing a snapshot')
            head = snapshot(row)
            if row['head'] != head:
                if row.get('receiver'):
                    row.setdefault('receiver_history', []).append(row.pop('receiver') | {'invalidated_by': actor, 'reason': 'Source changed'})
                row.update(head=head, proofs={})
            row.update(status='frozen', next=actor)
        elif action == 'record':
            require(state == 'frozen' and a.gate in row['required'], 'Freeze first and name a required gate')
            require(snapshot(row) == row['head'], 'Source changed; freeze again')
            if a.run:
                require(not a.file and a.exit is None, 'Use --run alone or --file with --exit')
                a.file, mode = checked_run(row, a.run)
                require(mode != 'syntax' or a.gate == 'syntax', 'Syntax cannot satisfy behavioral gates')
                a.exit = 0
            require(a.file and a.exit is not None, 'Give the evidence file and actual exit')
            proof = evidence(a.file) | {'exit': a.exit, 'scope': a.note, 'by': actor}
            if a.run:
                proof['run'] = a.run
            row['last_result'] = proof | {'gate': a.gate}
            if a.exit == 0:
                row['proofs'][a.gate] = proof
            else:
                row['proofs'].pop(a.gate, None)
        elif action == 'request':
            require(state == 'frozen' and identity(a.peer) != actor, 'Request a different reviewer on frozen source')
            require(row['head'] == snapshot(row), 'Freeze changed source first')
            require(not summarize(row)['missing'], 'Record outstanding checks first')
            row.update(status='review', next=a.peer)
        elif action == 'review':
            if a.decision == 'return':
                row.update(status='working', next=owner, proofs={})
            else:
                require(a.file, 'Peer approval needs evidence')
                row.update(status='reviewed', next=owner, review=evidence(a.file) | {'by': actor, 'head': row['head']})
        elif action == 'submit':
            require(state == 'reviewed', 'Independent review required')
            verify(row)
            require(evidence(row['review']['file'])['sha256'] == row['review']['sha256'], 'Review changed')
            row.update(status='submitted', next='lead')
        elif action == 'integrate':
            require(state == 'submitted', 'Expected submitted item')
            landed = commit(a.commit)
            historical = None
            if a.historical_syntax_identity is not None or a.identity_sha256 is not None:
                require(a.historical_syntax_identity and a.identity_sha256 and 'syntax' in row['required']
                        and row['proofs'].get('syntax', {}).get('run'), 'Expected a required frozen syntax run and both pins')
                receiver_authority(row, actor, action, designated=True)
                original = historical_identity(a.historical_syntax_identity, a.identity_sha256)
                require(not git('replace', '-l'), 'Historical integration requires unmodified Git objects')
                historical = (original, landed)
                row['historicalSyntax'] = dict(file=a.historical_syntax_identity, sha256=a.identity_sha256,
                                               token=row['proofs']['syntax']['run'], landed=landed, actor=actor)
            frozen_evidence(row, historical)
            require(git('merge-base', 'HEAD', landed) == landed, 'Run from integration checkout containing landed commit')
            receiving_source(row, landed)
            row.update(status='integrated', landed=landed, next='lead')
        elif action == 'accept':
            require(state == 'integrated', 'Integration required first')
            frozen_evidence(row)
            require(git('merge-base', 'HEAD', row['landed']) == row['landed'], 'Landed revision missing')
            receiving_source(row, 'HEAD')
            row.update(status='accepted', acceptance=evidence(a.file), next=None)
        elif action == 'return':
            require(state in ('submitted', 'integrated'), 'Return an actual receiving handoff')
            claims(db, key, row['paths'])
            row.setdefault('receiving_returns', []).append(dict(by=actor, source=row['head'],
                        landed=row.get('landed'), note=a.note, evidence=evidence(a.file)))
            if row.get('receiver'):
                row.setdefault('receiver_history', []).append(row.pop('receiver') | {'invalidated_by': actor, 'reason': a.note})
            row.pop('historicalSyntax', None)
            row.pop('review', None)
            row.update(status='working', next=owner, proofs={})
        elif action in ('reject', 'supersede'):
            if action == 'supersede':
                require(a.other != key and find(db, a.other)['status'] not in TERMINAL, 'Name an open replacement')
                row['replacement'] = a.other
            row.update(status='superseded' if action == 'supersede' else 'rejected', next=None)
    row['note'] = a.note
    save(db, row, action, actor)
    return summarize(row)


def gate_rules():
    rules = settings().get('gateRules')
    if rules is None:
        return KINDS
    require(isinstance(rules, dict) and 'code' in rules, 'Project gate rules need a code baseline')
    parsed = {identity(k): set(v) for k, v in rules.items()
              if isinstance(v, list) and v and all(isinstance(x, str) and identity(x) for x in v)}
    require(len(parsed) == len(rules), 'Invalid gate rules')
    return parsed


def transfer_hash(value):
    # Bind a plan or ordered history using deterministic JSON bytes.
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def transfer_checkout(row, names, origin):
    # Verify recorded custody and collect branch, input and intervening commit identities.
    root = Path(row['root'])
    require(root.is_absolute() and str(root.resolve(strict=True)) == row['root'], 'Invalid checkout root')

    def read(*args):
        # Observe this checkout without allowing status to refresh its index.
        return git('--no-optional-locks', '-C', str(root), *args)

    require(Path(read('rev-parse', '--show-toplevel')).resolve() == root and
            Path(read('rev-parse', '--path-format=absolute', '--git-common-dir')).samefile(
                git('rev-parse', '--path-format=absolute', '--git-common-dir')), 'Different repository')
    admin = Path(read('rev-parse', '--absolute-git-dir'))
    require(not any(os.path.lexists(admin / name) for name in (
        'locked', 'index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'rebase-apply', 'rebase-merge',
        'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'BISECT_START')), 'Checkout held or busy')
    require(not read('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'),
            'Dirty checkout')
    head = read('rev-parse', '--verify', 'HEAD')
    for ref in (origin, row['base'], row['head'] or row['base']):
        require(re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}', ref) and read('merge-base', ref, head) == ref,
                'Unrelated or stale ancestor')
    tree = read('ls-tree', '-rz', head).strip('\0').split('\0')
    files = {}
    for name in names:
        matches = [entry for entry in tree if entry.partition('\t')[2].casefold() == name.casefold()]
        require(len(matches) == 1 and matches[0].partition('\t')[2] == name, 'Ambiguous or absent file')
        mode, kind, blob = matches[0].partition('\t')[0].split()
        require(kind == 'blob' and mode in ('100644', '100755'), 'Regular files only')
        path = root / name
        physical(path)
        require(read('ls-files', '-v', '-z', '--', name) == 'H ' + name + '\0' and
                read('hash-object', '--path=' + name, '--', name) == blob, 'Hidden or changed file')
        stat = path.stat()
        changes = read('log', '--full-history', '--format=%H', origin + '..' + head, '--', name)
        files[name] = dict(mode=mode, blob=blob, raw=digest(path), device=stat.st_dev,
                           inode=stat.st_ino, changes=changes.splitlines())
    return dict(root=str(root), admin=str(admin), head=head, branch=read('symbolic-ref', 'HEAD'), files=files)



def exact_json(path, expected, bound=65536):
    # Verify and decode one ordinary, bounded snapshot without accepting duplicate fields.
    path = Path(path)
    physical(path)
    with path.open('rb') as stream:
        raw = stream.read(bound + 1)
    require(len(raw) <= bound and hashlib.sha256(raw).hexdigest() == expected, 'Evidence size or digest mismatch')
    value = json.loads(raw.decode('utf8'), object_pairs_hook=unique_fields)
    require(isinstance(value, dict), 'Expected evidence object')
    return value


def exact_names(names):
    # Exclude pathspecs, device aliases, hidden components and overlapping claims.
    require(len(names) == len(set(names)) == 3, 'Three distinct literal claims required')
    for name in names:
        require(all(re.fullmatch('[a-z0-9_-][a-z0-9_.-]*', part) and not part.endswith('.')
                    and not re.fullmatch(r'con|prn|aux|nul|com[0-9]|lpt[0-9]', part.split('.')[0])
                    for part in name.split('/')), 'Noncanonical claim')
        require(not any(name.startswith(other + '/') for other in names), 'Overlapping claims')


def original_receipts(entries):
    # Bind each verdict to the original independently inspected evidence, never a summary alone.
    require(isinstance(entries, list) and 1 <= len(entries) <= 12, 'Missing original evidence')
    unique = set()
    for row in entries:
        require(isinstance(row, dict) and set(row) == {'file', 'bytes', 'sha256'}
                and type(row['bytes']) is int and 0 < row['bytes'] <= 8 * 1024 * 1024
                and isinstance(row['file'], str) and row['file'] not in unique, 'Unknown original receipt')
        unique.add(row['file'])
        physical(row['file'])
        with open(row['file'], 'rb') as stream:
            raw = stream.read(row['bytes'] + 1)
        require(len(raw) == row['bytes'] and hashlib.sha256(raw).hexdigest() == row['sha256'],
                'Original receipt changed')


def original_git(*args):
    # Read unfiltered NUL records from the local store without refreshing an index or fetching objects.
    return subprocess.check_output(['git', '--no-optional-locks', '--no-replace-objects', '--no-lazy-fetch',
                                    '--literal-pathspecs', *args]).decode('utf8')


def original_tree(oid):
    # Include intermediate directories so extra empty subtrees and case collisions are visible.
    rows, folded = {}, set()
    for entry in original_git('ls-tree', '-rtz', '--full-tree', oid).removesuffix('\0').split('\0'):
        header, name = entry.split('\t', 1)
        mode, kind, blob = header.split()
        require(name.casefold() not in folded and '\\' not in name, 'Ambiguous tree entry')
        folded.add(name.casefold())
        rows[name] = dict(mode=mode, kind=kind, oid=blob)
    return rows


def additions_absent(names, base):
    # Bind real tree, index and ordinary parent identities. Only a missing last component proves absence.
    index = original_git('ls-files', '--stage', '-z')
    flags = original_git('ls-files', '-v', '-z')
    require(all(row.startswith('H ') for row in flags.split('\0') if row), 'Hidden index entry')
    expected = {k: (v['mode'], v['oid']) for k, v in base.items() if v['kind'] != 'tree'}
    for row in index.removesuffix('\0').split('\0'):
        header, path = row.split('\t', 1)
        mode, oid, stage = header.split()
        require(stage == '0' and expected.pop(path, None) == (mode, oid), 'Index mismatch')
    require(not expected, 'Incomplete index')
    witnesses = []
    for name in names:
        parent, chain = Path.cwd(), []
        parts = name.split('/')
        require(len(parts) > 1, 'Tracked parent required')
        for pos, part in enumerate(parts[:-1], 1):
            key = '/'.join(parts[:pos])
            require(base.get(key, {}).get('kind') == 'tree' and
                    [p.name for p in parent.iterdir() if p.name.casefold() == part] == [part], 'Ambiguous parent')
            parent /= part
            info = parent.lstat()
            require(not parent.is_symlink() and not parent.is_junction() and
                    not getattr(info, 'st_file_attributes', 0) & 1024 and parent.is_dir()
                    and str(parent.resolve(strict=True)) == str(parent), 'Redirected parent')
            chain.append(dict(path=key, tree=base[key]['oid'], device=info.st_dev, inode=info.st_ino))
        require(not any(k.casefold() == name for k in base) and
                not any(p.name.casefold() == parts[-1] for p in parent.iterdir()), 'Addition already present')
        try:
            (parent / parts[-1]).lstat()
        except FileNotFoundError:
            pass
        else:
            raise ValueError('Physical addition exists')
        ignored = subprocess.run(['git', '--no-optional-locks', 'check-ignore', '--no-index', '-q', '--', name])
        require(ignored.returncode == 1, 'Ignored or ambiguous addition')
        witnesses.append(dict(path=name, parents=chain, absent=True))
    return dict(index=transfer_hash([index, flags]), leaves=witnesses)


def reviewed_changes(left, right, old, new, names):
    # Cross-check complete raw recursive differences against actual trees and the exact allowed ancestors.
    records = original_git('diff-tree', '-r', '--no-abbrev', '--no-renames', '--no-commit-id', '--raw',
                           '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '-z', left, right)
    expected, rows, affected = [], [], set(names)
    for name in sorted(names):
        prior, result = old.get(name), new.get(name)
        require(result and result['kind'] == 'blob' and result['mode'] in ('100644', '100755')
                and (prior is None or (prior['kind'] == 'blob' and prior['mode'] == result['mode'])),
                'Regular unchanged modes required')
        require(original_git('cat-file', '-t', result['oid']).strip() == 'blob', 'Missing reviewed blob')
        change = 'M' if prior else 'A'
        zero = '0' * len(left)
        expected.append(':{} {} {} {} {}\0{}\0'.format(prior['mode'] if prior else '000000', result['mode'],
                        prior['oid'] if prior else zero, result['oid'], change, name))
        rows.append(dict(path=name, change=change, before=prior, after=result))
        for part in Path(name).parents:
            if part != Path('.'):
                key = part.as_posix()
                require(old.get(key, {}).get('kind') == new.get(key, {}).get('kind') == 'tree', 'New parent')
                affected.add(key)
    require(records == ''.join(expected) and
            {k for k in old.keys() | new.keys() if old.get(k) != new.get(k)} == affected, 'Unexpected tree changes')
    return rows


def selected_changes(a, before, after):
    # A custody-controlled selection must independently pin the manifest and both stage-specific verdicts.
    common = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir')).resolve(strict=True)
    authority = common / 'worker-flow' / 'selection' / (a.selection_sha256 + '.json')
    require(re.fullmatch('[a-f0-9]{64}', a.selection_sha256) and str(authority) == a.selection,
            'Require separately issued selection under receiving custody')
    selected = exact_json(authority, a.selection_sha256)
    manifest = exact_json(a.manifest, a.manifest_sha256)
    head, moved, (first, second) = after['head'], a.path, a.initial_additions
    require(original_git('cat-file', '-t', head).strip() == 'commit', 'Receiving commit required')
    start = original_git('rev-parse', head + ':').strip()
    middle, end = selected.get('intermediate'), selected.get('endpoint')
    for oid in (start, middle, end):
        require(isinstance(oid, str) and len(oid) == len(head) and re.fullmatch('[0-9a-f]+', oid)
                and original_git('cat-file', '-t', oid).strip() == 'tree', 'Full tree ID required')
    base, composed, final = map(original_tree, [start, middle, end])
    absence = additions_absent([first, second], base)
    require(moved in base and all(before['files'][moved][k] == after['files'][moved][k]
            for k in ('mode', 'blob')), 'Tracked baseline differs')
    stage1 = reviewed_changes(start, middle, base, composed, [moved, first])
    stage2 = reviewed_changes(middle, end, composed, final, [second])
    whole = reviewed_changes(start, end, base, final, [moved, first, second])
    evidence = selected.get('evidence')
    require(isinstance(evidence, list) and len(evidence) == 4, 'Require two verdicts, composition and closure')
    scope = dict(repository=str(common), source=a.id, destination=a.to, owner=a.owner, base=head,
                 baseTree=start, intermediate=middle, endpoint=end, endpointType='tree')
    require(manifest == dict(**scope, entries=whole, evidence=evidence), 'Manifest correspondence mismatch')
    authors, reviewers = selected.get('authors'), selected.get('reviewers')
    require(all(isinstance(values, list) and len(values) == 2 and
                all(isinstance(s, str) and identity(s) for s in values) for values in (authors, reviewers))
            and len(set(reviewers)) == 2 and not set(authors) & set(reviewers), 'Independent source roles required')
    require(selected == dict(**scope, authors=authors, reviewers=reviewers, evidence=evidence,
            manifest=a.manifest_sha256, receiver=a.by, decision='SELECT', applicability='current',
            findings='closed', superseded=False) and selected['superseded'] is False, 'Wrong selection')
    seen = set()
    for index, (kind, entries) in enumerate(zip(('initial', 'addition', 'composition', 'closure'),
                                               (stage1, stage2, whole, whole))):
        item = evidence[index]
        require(isinstance(item, dict) and set(item) == {'file', 'bytes', 'sha256'} and
                type(item['bytes']) is int and 0 < item['bytes'] <= 65536 and
                item['sha256'] not in seen, 'Invalid evidence tuple')
        seen.add(item['sha256'])
        verdict = exact_json(item['file'], item['sha256'])
        original_receipts(verdict.get('originals'))
        expected = dict(**scope, kind=kind, entries=entries, previous=evidence[:index], originals=verdict['originals'],
                        authors=authors, reviewer=reviewers[index] if index < 2 else a.by,
                        decision='ACCEPT', findings='closed')
        if index == 1:
            expected['against'] = composed[moved]
        require(Path(item['file']).stat().st_size == item['bytes'] and verdict == expected,
                'Wrong review scope, reviewer or evidence chain')
    return dict(selection=selected, selectionHash=a.selection_sha256, manifest=manifest,
                manifestHash=a.manifest_sha256, absence=absence)


def transfer_snapshot(db, ids):
    # Commit to the ordered prefixes and untouched records, including all other claims and reservations.
    path = Path(db.execute('PRAGMA database_list').fetchone()[2])
    physical(path)
    meta = path.stat()
    tables = sorted(name for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'"))
    require(set(tables) <= {'work', 'history', 'jobs', 'switches', 'launches', 'sqlite_sequence'}, 'Unknown tables')
    history = db.execute('SELECT rowid,id,actor,action,body FROM history ORDER BY rowid').fetchall()
    others = {name: transfer_hash(db.execute('SELECT rowid,* FROM ' + name + ' ORDER BY rowid').fetchall())
              for name in tables if name not in ('work', 'history')}
    require(history, 'Missing history')
    return dict(database=str(path), device=meta.st_dev, inode=meta.st_ino, sequence=len(history),
                last=history[-1][0], prefix=transfer_hash(history), auxiliary=others,
                untouched=transfer_hash(db.execute('SELECT rowid,* FROM work WHERE id NOT IN (?,?) ORDER BY rowid',
                                                    ids).fetchall()))


def assignment_approval(a, key):
    # Distinguish a specific attempt from a reusable plan and require both original signed-off decisions.
    require(a.attempt and re.fullmatch('[a-f0-9]{32}', a.attempt) and a.consent and a.consent_sha256,
            'Require an attempt and owner consent')
    common = dict(mode='fresh-additions', plan=key, attempt=a.attempt, source=a.id, destination=a.to)
    review = exact_json(a.review, a.review_sha256)
    consent = exact_json(a.consent, a.consent_sha256)
    require(review == dict(**common, reviewer=a.by, decision='ACCEPT', intervening='reviewed',
                           authority='confirmed', holds='clear', additions='absent')
            and consent == dict(**common, owner=a.owner, decision='TRANSFER'), 'Wrong approval or consent')
    return dict(review=review, consent=consent, consentHash=a.consent_sha256, reviewHash=a.review_sha256)


def additions_record(plan, key, approvals):
    # Store the reciprocal evidence once per row without nesting the full before rows in every later transfer.
    return dict(plan=key, source=plan['source']['id'], destination=plan['destination']['id'],
                **{k: plan[k] for k in ('schema', 'mode', 'controller', 'settings', 'versions',
                   'originalCheckout', 'receivingCheckout', 'baseline', 'correspondence')}, **approvals)


def apply_additions(db, a, plan, key):
    # Bind the two independent decisions and repeat the complete comparison inside the SQLite transaction.
    approvals = assignment_approval(a, key)
    record = additions_record(plan, key, approvals)
    require(transfer_plan(db, a) == plan and assignment_approval(a, key) == approvals, 'Inputs changed')
    old, new = plan['source'], plan['destination']
    old['paths'] = plan['remaining']
    new.update(paths=plan['scope'], required=plan['required'], kinds=plan['kinds'])
    for row, action in ((old, 'transfer-out'), (new, 'transfer-in')):
        row.setdefault('transfers', []).append(record)
        save(db, row, action, a.by)
    require(db.execute('SELECT count(*) FROM history').fetchone()[0] == plan['baseline']['sequence'] + 2,
            'Unexpected event count')
    return dict(applied=True, digest=key, attempt=a.attempt, source=old, destination=new)


def additions_readback(db, a):
    # Compare a retained preview and actual complete paired histories in one snapshot. Never retry or repair.
    preview = exact_json(a.preview, a.preview_sha256, 4 * 1024 * 1024)
    plan = preview['plan']
    key = transfer_hash(plan)
    require(preview.get('applied') is False and preview['digest'] == a.apply == key and
            plan['mode'] == 'fresh-additions' and plan['reviewer'] == a.by and plan['owner'] == a.owner
            and plan['controller'] == digest(__file__) and plan['settings'] == transfer_hash(settings()),
            'Unresolved baseline')
    approvals = assignment_approval(a, key)
    pair = [plan['source'], plan['destination']]
    ids = [row['id'] for row in pair]
    require(ids == [a.id, a.to], 'Unexpected claim identity')
    baseline = plan['baseline']
    snapshot = transfer_snapshot(db, ids)
    history = db.execute('SELECT rowid,id,actor,action,body FROM history ORDER BY rowid').fetchall()
    count = baseline['sequence']
    require(transfer_hash(history[:count]) == baseline['prefix'] and
            all(snapshot[k] == v for k, v in baseline.items() if k not in ('sequence', 'prefix', 'last')),
            'Unresolved database, prior history or unrelated state')
    record = additions_record(plan, key, approvals)
    tail = history[count:]
    require(len(tail) in (0, 2), 'Unresolved partial or extra write')
    if tail:
        pair[0]['paths'] = plan['remaining']
        pair[1].update(paths=plan['scope'], kinds=plan['kinds'], required=plan['required'])
    for pos, row in enumerate(pair):
        latest = db.execute('SELECT body FROM work WHERE id=?', (row['id'],)).fetchone()[0]
        if tail:
            number, item, actor, action, body = tail[pos]
            require((number, item, actor, action) == (baseline['last'] + 1 + pos, row['id'], a.by,
                    ('transfer-out', 'transfer-in')[pos]) and latest == body, 'Unresolved reciprocal history')
            stamp = json.loads(body)['updated']
            require(type(stamp) is int and row['updated'] <= stamp <= int(time.time()), 'Invalid save time')
            row['updated'] = stamp
            row.setdefault('transfers', []).append(record)
        else:
            require(next(e[4] for e in reversed(history) if e[1] == row['id']) == latest,
                    'Unresolved before-image')
        require(transfer_hash(json.loads(latest, object_pairs_hook=unique_fields)) == transfer_hash(row),
                'Unexpected postimage')
    return dict(digest=key, attempt=a.attempt, state='paired' if tail else 'unchanged',
                decision='requires-independent-issuance-transaction-response-and-custody-evidence', retry=False)


def transfer_plan(db, a):
    # Reconstruct both claims and their obligations from the current ledger and clean roots.
    owner, reviewer = identity(a.owner), identity(a.by)
    policy = handoff_policy()
    require(owner != reviewer and (reviewer == 'lead' or reviewer in policy.get('receivers', [])),
            'Independent authorized reviewer required')
    additions = a.action == 'transfer-additions'
    if additions:
        exact_names([a.path, *a.initial_additions])
        require(a.id != a.to and not any(k in os.environ for k in
                ('GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_SHALLOW_FILE', 'GIT_REPLACE_REF_BASE',
                 'GIT_GRAFT_FILE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_CONFIG_PARAMETERS')), 'Redirected history')
        require(not os.path.lexists(git('rev-parse', '--git-path', 'info/grafts')) and
                not os.path.lexists(git('rev-parse', '--git-path', 'objects/info/alternates')),
                'External or grafted history')
        a.paths = [a.path]
        initials = set(a.initial_additions)
    else:
        require(a.id != a.to and len(a.paths) == 2 and len(paths(a.paths)) == 2 and all(
            re.fullmatch(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*', p) for p in a.paths), 'Two distinct exact files required')
        require(a.initial.casefold() not in paths(a.paths), 'Initial claim must be separate')
        initials = {a.initial.casefold()}
    require(not any(k in os.environ for k in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE',
            'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE')), 'Redirected Git context')
    require(git('rev-parse', '--is-shallow-repository') == 'false' and not git('replace', '-l'),
            'Complete original history required')
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='jobs'").fetchone():
        require(not db.execute("SELECT 1 FROM jobs WHERE state IN ('waiting','running','inspect')").fetchone(),
                'Outstanding runner reservation')
    old, new = (find(db, identity(key)) for key in (a.id, a.to))
    versions = []
    moved = set(paths(a.paths))
    # A separately claimed file must not alias a directory or nested scope.
    for other_id, body in db.execute('SELECT id,body FROM work'):
        other = json.loads(body)
        if other['status'] in TERMINAL | {'submitted', 'integrated'} or released_claim(db, other):
            continue
        for claim in other['paths']:
            name = claim.rstrip('/').casefold()
            for file in moved | initials:
                if other_id == new['id'] and claim == file and file in initials and file not in moved:
                    continue
                if other_id == old['id'] and claim == file and (not additions or file in moved):
                    continue
                require(name != file and not name.startswith(file + '/') and not file.startswith(name + '/'),
                        'Ownership conflict with ' + other_id)
    for key, row in ((a.id, old), (a.to, new)):
        require(row['id'] == key and row['status'] == 'working' and row['owner'] == row['next'] == owner and
                row['proofs'] == {} and not set(row).intersection(
                    ('review', 'receiver', 'claim_release', 'historicalSyntax', 'hold', 'paused', 'verification_for')),
                'Unencumbered same-owner working items required')
        require(row['paths'] == paths(row['paths']) and row['required'] and 'code' in row['kinds'],
                'Invalid scope or gates')
        history = db.execute('SELECT rowid,actor,action,body FROM history WHERE id=? ORDER BY rowid', (key,)).fetchall()
        require(history and json.loads(history[-1][3]) == row, 'Unmatched item history')
        # Row IDs distinguish identical edits made within one timestamp interval.
        versions.append(transfer_hash(history))
        if key == a.to:
            destination_history = history
        claims(db, key, row['paths'])
    require(old['head'] is None and new['head'] is None and Path.cwd() == Path(new['root']) and
            not Path(old['root']).samefile(new['root']), 'Use distinct original and fresh checkouts')
    require(len(destination_history) == 1 and destination_history[0][1:3] == (owner, 'open')
            and new['paths'] == sorted(initials)
            and (additions or re.fullmatch(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*', a.initial))
            and set(new) == {'id', 'owner', 'root', 'base', 'head', 'paths', 'kinds', 'required',
                             'proofs', 'status', 'outcome', 'next', 'note', 'updated'},
            'Require an untouched fresh open event' if additions else 'Require an untouched single-claim open event')
    remaining = sorted(set(old['paths']) - moved)
    require(moved < set(old['paths']) and not any(covers(remaining, p) for p in moved),
            'Move only separate claims and retain original scope')
    before = transfer_checkout(old, sorted(a.paths), old['base'])
    after = transfer_checkout(new, sorted(a.paths if additions else [*a.paths, a.initial]), old['base'])
    registered = git('--no-optional-locks', 'worktree', 'list', '--porcelain', '-z').split('\0\0')
    for checkout in (before, after):
        matches = [entry.split('\0') for entry in registered if entry and
                   Path(entry.split('\0')[0].removeprefix('worktree ')) == Path(checkout['root'])]
        require(len(matches) == 1 and 'HEAD ' + checkout['head'] in matches[0] and
                'branch ' + checkout['branch'] in matches[0] and not any(
                    line.startswith(('locked', 'prunable')) for line in matches[0]), 'Unregistered or held checkout')
    require(before['admin'] != after['admin'] and before['branch'] != after['branch'], 'Ambiguous checkout')
    require(after['head'] == new['base'], 'Fresh destination must be at its exact base')
    scope = sorted(set(new['paths']) | moved)
    rules = gate_rules()
    kinds = sorted(set(old['kinds'] + new['kinds']))
    require(set(kinds) <= rules.keys(), 'Unknown gate contract')
    gates = sorted(set(old['required'] + new['required']).union(*(rules[k] for k in kinds)))
    if additions:
        mode = dict(schema=2, mode='fresh-additions', initial=a.initial_additions,
                    correspondence=selected_changes(a, before, after),
                    baseline=transfer_snapshot(db, [a.id, a.to]))
    else:
        mode = dict(schema=1, mode='fresh-only', initial=a.initial)
    return dict(**mode, controller=digest(__file__), reviewer=reviewer, owner=owner, versions=versions, settings=transfer_hash(settings()),
                source=old, destination=new, originalCheckout=before, receivingCheckout=after,
                remaining=remaining, scope=scope, required=gates, kinds=kinds)


def transfer(db, a):
    # Preview the exact move or commit both reciprocal records under one writer lock.
    plan = transfer_plan(db, a)
    key = transfer_hash(plan)
    if a.apply is None:
        require(not a.review and not a.review_sha256, 'Preview takes no approval')
        if a.action == 'transfer-additions':
            require(a.attempt is a.consent is a.consent_sha256 is None, 'Preview takes no consent')
        return dict(applied=False, digest=key, plan=plan)
    require(a.apply == key and a.review and a.review_sha256, 'Stale plan or missing approval')
    if a.action == 'transfer-additions':
        return apply_additions(db, a, plan, key)
    path = Path(a.review)
    physical(path)
    require(path.stat().st_size <= 4096, 'Oversized review')
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == a.review_sha256, 'Review digest mismatch')
    approval = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_fields)
    require(approval == dict(decision='ACCEPT', mode='fresh-only', reviewer=a.by, plan=key, intervening='reviewed',
                             authority='confirmed', holds='clear'), 'Explicit independent review required')
    old, new = plan['source'], plan['destination']
    record = dict(plan=key, controller=plan['controller'], settings=plan['settings'], review=a.review_sha256, approval=approval, source=old['id'], destination=new['id'],
                  versions=plan['versions'], original=plan['originalCheckout'], receiving=plan['receivingCheckout'])
    # SQLite excludes competing ledger writers, but Git and review files can change
    # independently. Rebind both histories and physical inputs after reading consent.
    require(transfer_plan(db, a) == plan and physical(path) and digest(path) == a.review_sha256, 'Inputs changed')
    old['paths'] = plan['remaining']
    new.update(paths=plan['scope'], required=plan['required'], kinds=plan['kinds'])
    for row, action in ((old, 'transfer-out'), (new, 'transfer-in')):
        row.setdefault('transfers', []).append(record)
        save(db, row, action, a.by)
    return dict(applied=True, digest=key, source=old, destination=new)




def parser():
    # Declare the controller commands and require explicit fresh-only transfer arguments.
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest='action', required=True)
    ls = commands.add_parser('list', help='All open items across worktrees')
    ls.add_argument('--all', action='store_true')
    ls.add_argument('--owner')
    ls.add_argument('--next')
    for action in ('show', 'history'):
        commands.add_parser(action).add_argument('id')
    commands.add_parser('rules')
    for command in ('transfer-additions', 'transfer-readback'):
        p = commands.add_parser(command, allow_abbrev=False)
        readback = command == 'transfer-readback'
        p.add_argument('id')
        for field in ('to', 'owner', 'by'):
            p.add_argument('--' + field, required=True)
        for field in ('apply', 'review', 'review-sha256', 'consent', 'consent-sha256', 'attempt'):
            p.add_argument('--' + field, required=readback)
        if readback:
            p.add_argument('--preview', required=True)
            p.add_argument('--preview-sha256', required=True)
        else:
            p.add_argument('--initial-additions', nargs=2, required=True)
            for field in ('path', 'manifest', 'manifest-sha256', 'selection', 'selection-sha256'):
                p.add_argument('--' + field, required=True)
    move = commands.add_parser('transfer')
    move.add_argument('id')
    move.add_argument('--fresh-only', action='store_true', required=True)
    move.add_argument('--initial', required=True)
    for field in ('to', 'owner', 'by'):
        move.add_argument('--' + field, required=True)
    move.add_argument('--paths', nargs=2, required=True)
    move.add_argument('--apply')
    move.add_argument('--review')
    move.add_argument('--review-sha256')
    for action in ('carry', 'annotate', 'open', 'claim', 'release-claim', 'block', 'resume', 'reopen', 'freeze', 'record', 'request',
                   'review', 'submit', 'integrate', 'accept', 'reject', 'supersede',
                   'designate', 'acknowledge', 'revoke', 'return'):
        p = commands.add_parser(action)
        p.add_argument('id')
        p.add_argument('--by', required=True)
        p.add_argument('--note', required=True)
        if action in ('open', 'claim'):
            p.add_argument('--paths', nargs='+', required=True)
        if action == 'carry':
            p.add_argument('--ref', required=True)
            p.add_argument('--owner', required=True)
        elif action == 'annotate':
            p.add_argument('--file', nargs='+', required=True)
            p.add_argument('--next')
        elif action == 'open':
            p.add_argument('--base', default='HEAD')
            p.add_argument('--kind', required=True, help='Comma-separated, see rules')
            p.add_argument('--extra', help='Extra required checks separated by commas')
        elif action == 'block':
            p.add_argument('--next')
        elif action == 'record':
            p.add_argument('--gate', required=True)
            p.add_argument('--exit', type=int)
            p.add_argument('--run')
        elif action == 'request':
            p.add_argument('--peer', required=True)
        elif action == 'review':
            p.add_argument('decision', choices=['pass', 'return'])
        elif action == 'integrate':
            p.add_argument('--commit', required=True)
            p.add_argument('--historical-syntax-identity')
            p.add_argument('--identity-sha256')
        elif action == 'designate':
            p.add_argument('--peer', required=True)
            p.add_argument('--target', required=True)
            p.add_argument('--actions', required=True)
        elif action in ('supersede', 'release-claim'):
            p.add_argument('--other', required=True)
        if action in ('accept', 'record', 'review', 'designate', 'acknowledge', 'return'):
            p.add_argument('--file', required=action in ('accept', 'designate', 'acknowledge', 'return'))
    configure_slots(commands)
    return cli


def main():
    # Route previews to an existing read-only ledger and protect writes with a transaction.
    # Normalize Windows short aliases and other equivalent checkout spellings.
    os.chdir(Path.cwd().resolve())
    a = parser().parse_args()
    if a.action in ('transfer-additions', 'transfer-readback'):
        # Repeated argparse options ordinarily discard the earlier occurrence. Refuse ambiguity here.
        options = [s.split('=', 1)[0] for s in sys.argv[2:] if s.startswith('--')]
        require(len(options) == len(set(options)), 'Duplicate transfer option')
        os.environ['GIT_NO_LAZY_FETCH'] = '1'
        os.environ['GIT_OPTIONAL_LOCKS'] = '0'
    if a.action == 'rules':
        print(json.dumps({k: sorted(v) for k, v in gate_rules().items()}))
        return 0
    require(Path(git('rev-parse', '--show-toplevel')).resolve() == Path.cwd(), 'Run at the checkout root')
    home = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir')) / 'worker-flow'
    if a.action in ('transfer', 'transfer-additions', 'transfer-readback'):
        mode = 'rw' if a.action != 'transfer-readback' and a.apply is not None else 'ro'
        with sqlite3.connect((home / 'work.sqlite').as_uri() + '?mode=' + mode, uri=True, timeout=15) as db:
            db.execute('BEGIN IMMEDIATE' if mode == 'rw' else 'BEGIN')
            result = additions_readback(db, a) if a.action == 'transfer-readback' else transfer(db, a)
        print(json.dumps(result))
        return 0
    home.mkdir(exist_ok=True)
    db = sqlite3.connect(home / 'work.sqlite', timeout=15)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS work(id TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS history(id TEXT, actor TEXT, action TEXT, body TEXT);
    """)
    if a.action == 'list':
        result = [summarize(r) for (body,) in db.execute('SELECT body FROM work ORDER BY id')
                  if ((r := json.loads(body))['status'] not in TERMINAL or a.all)
                  and (not a.owner or r['owner'] == a.owner) and (not a.next or r['next'] == a.next)]
    elif a.action == 'show':
        result = find(db, a.id)
    elif a.action == 'history':
        result = [dict(actor=u, action=k, item=json.loads(v)) for u, k, v in db.execute(
            'SELECT actor,action,body FROM history WHERE id=? ORDER BY rowid', (a.id,))]
    elif a.action in ('run', 'slots', 'activate', 'pause', 'recover'):
        return slot_command(db, home, a)
    else:
        with transaction(db):
            result = modify(db, a)
    # JSON escapes keep the public CLI reliable in legacy Windows consoles.
    # SQLite retains the original Unicode text without changing the outcome.
    print(json.dumps(result, ensure_ascii=True))
    if a.action == 'record':
        return a.exit
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, sqlite3.Error, subprocess.CalledProcessError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(getattr(exc, 'returncode', 2))
