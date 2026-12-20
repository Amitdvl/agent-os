"""Autonomous Delivery handoffs. Run at a project Git root with Python 3.13 -B."""
import argparse
import hashlib
import json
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


def checked_run(row, token):
    require(re.fullmatch('[a-f0-9]{32}', token), 'Use a reservation token')
    directory = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir')) / 'worker-flow' / token
    result = directory / 'result.json'
    data = json.loads(result.read_bytes())
    require(data.get('controller') == controller_identity(), 'Controller changed. Reconcile prior evidence separately')
    require(data['token'] == token and data['head'] == row['head'] and data['root'] == row['root']
            and data['owner'] == row['owner'], 'Run is from a different assignment or revision')
    require(data['state'] == 'finished' and data['exit'] == data['childExit'] == data['remainingChildren'] == 0,
            'Only a finished successful run may be linked')
    for name in ('stdout.log', 'stderr.log'):
        require(digest(directory / name) == data['streams'][name], 'Run stream changed')
    require(digest(data['file']) == data['sha256'].lower() and digest(data['runtime']) == data['runtimeHash'],
            'Runner or runtime changed')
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


def frozen_evidence(row):
    # Check retained source and review credit without pretending the receiver is the author checkout.
    require(row.get('head') and not summarize(row)['missing'], 'Missing frozen source or successful checks')
    require(commit(row['head']) == row['head'], 'Frozen source is unavailable')
    for proof in row['proofs'].values():
        require(evidence(proof['file'])['sha256'] == proof['sha256'] and proof.get('exit') == 0,
                'Successful evidence changed')
        if 'run' in proof:
            checked_run(row, proof['run'])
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


def receiver_authority(row, actor, action):
    # Per-item acknowledgment limits the designated actor to this source, target and action.
    if row['owner'] != 'lead' and actor == 'lead':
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
            frozen_evidence(row)
            landed = commit(a.commit)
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


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest='action', required=True)
    ls = commands.add_parser('list', help='All open items across worktrees')
    ls.add_argument('--all', action='store_true')
    ls.add_argument('--owner')
    ls.add_argument('--next')
    for action in ('show', 'history'):
        commands.add_parser(action).add_argument('id')
    commands.add_parser('rules')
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
    # Normalize Windows short aliases and other equivalent checkout spellings.
    os.chdir(Path.cwd().resolve())
    a = parser().parse_args()
    if a.action == 'rules':
        print(json.dumps({k: sorted(v) for k, v in gate_rules().items()}))
        return 0
    require(Path(git('rev-parse', '--show-toplevel')).resolve() == Path.cwd(), 'Run at the checkout root')
    home = Path(git('rev-parse', '--path-format=absolute', '--git-common-dir')) / 'worker-flow'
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
