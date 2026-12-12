"""Run with python3 tools/test_security_evidence.py."""
import json
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from check_security_evidence import ARCHIVE, audit, check, manifests


class EvidenceTests(unittest.TestCase):
    def test_baseline(self):
        report = audit()
        self.assertEqual(len(report['cases']), 5)
        self.assertEqual(report['manifests']['SHA256SUMS'], 332)
        self.assertTrue(all(c['nodeEvidence'] == 'INCONCLUSIVE' for c in report['cases']))

    def test_checksum(self):
        with ZipFile(ARCHIVE) as z:
            read = z.read
            with patch.object(z, 'read', lambda n: read(n) + (b' ' if n == 'PP-05/result.json' else b'')):
                with self.assertRaisesRegex(ValueError, 'PP-05/result'):
                    manifests(z)

    def changed(self, prefix, change):
        with ZipFile(ARCHIVE) as z:
            read = z.read

            def altered(name):
                data = read(name)
                if name.startswith('PP-05/' + prefix):
                    obj = json.loads(data)
                    change(obj)
                    return json.dumps(obj).encode()
                return data

            with patch.object(z, 'read', altered):
                with self.assertRaisesRegex(ValueError, 'INCONCLUSIVE'):
                    check(z, 1)

    def test_wallet_change(self):
        self.changed('after/agilefi-wallets-', lambda a: a['wallets'][0].update(balanceLovelace='0'))

    def test_state_change(self):
        self.changed('after/state.', lambda a: a.update(unexpected=True))

    def test_stage_change(self):
        self.changed('records/transactions/', lambda a: a['history'][-1].update(stage='unknown'))

    def test_control_change(self):
        self.changed('positive-controls.', lambda a: a[0].update(submitted=True))


if __name__ == '__main__':
    unittest.main()
