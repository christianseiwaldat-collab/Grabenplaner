"""An outdated approval must stop the job before the expensive scan."""
import datetime as dt
import hashlib
from pathlib import Path
import tempfile
import unittest

from check_disposition_sources import outdated

ROOT = Path(__file__).resolve().parents[2]
TODAY = dt.date(2027, 1, 2)


class DispositionSourceTests(unittest.TestCase):
    def policy(self, content, expires='2027-01-02'):
        digest = hashlib.sha256(content).hexdigest()
        return {'dispositions': [{'expiresOn': expires, 'context': [{'path': 'a.js', 'sha256Variants': [digest]}]}]}

    def test_only_exact_current_sources_are_admitted(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'a.js'
            source.write_bytes(b'one')
            self.assertEqual(outdated(self.policy(b'one'), directory, TODAY), ([], 0))
            self.assertEqual(outdated(self.policy(b'one', '2027-01-01'), directory, TODAY), ([], 1))
            self.assertEqual(outdated(self.policy(b'two'), directory, TODAY), (['a.js'], 0))
            source.unlink()
            self.assertEqual(outdated(self.policy(b'one'), directory, TODAY), (['a.js'], 0))

    def test_workflow_checks_approvals_and_short_gates_before_the_scan(self):
        workflow = (ROOT / '.github/workflows/security.yml').read_text(encoding='utf8')
        job = workflow.split('\n  security-sast:\n', 1)[1].split('\n  security-secrets:\n', 1)[0]
        self.assertIn('    needs: [security-sca, security-secrets]\n', job)
        self.assertLess(job.index('check_disposition_sources.py --root .'), job.index('build_semgrep_source.py'))


if __name__ == '__main__':
    unittest.main()
