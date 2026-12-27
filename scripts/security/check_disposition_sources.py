"""Fast admission check for SAST review approvals; the full gate stays the authority.

An approval is bound to the exact bytes of its sources and expires. Both can be
checked in seconds, so an outdated one is reported before the scan starts.
"""
import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path


def outdated(policy, root, today):
    """Return (changed source paths, number of expired approvals)."""
    root = Path(root)
    hashes, changed, expired = {}, set(), 0
    for row in policy['dispositions']:
        expired += dt.date.fromisoformat(row['expiresOn']) < today
        for context in row['context']:
            path = context['path']
            if path not in hashes:
                file = root / path
                hashes[path] = hashlib.sha256(file.read_bytes()).hexdigest() if file.is_file() else None
            if hashes[path] not in context['sha256Variants']:
                changed.add(path)
    return sorted(changed), expired


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', required=True)
    root = Path(parser.parse_args().root).resolve(strict=True)
    policy = json.loads((root / 'scripts/security/sast-dispositions.json').read_text(encoding='utf8'))
    changed, expired = outdated(policy, root, dt.datetime.now(dt.timezone.utc).date())
    for path in changed:
        print('Reviewed source changed: ' + path)
    if expired:
        print('Expired review approvals: ' + str(expired))
    if changed or expired:
        raise SystemExit('Review approvals must be renewed before the full scan.')
    print('All ' + str(len(policy['dispositions'])) + ' review approvals match their sources and are current')


if __name__ == '__main__':
    main()
