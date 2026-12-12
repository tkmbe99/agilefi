"""Read only the pinned v0.2.0 archive. No network or signing capability."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

ARCHIVE = Path(__file__).resolve().parents[1] / 'agilefi-tests/preprod/AGILEFI001.zip'
PIN = '9c98e6bfded24e6abd610197b533c1bfdfd83e6ce1867f920478f97d7495b625'


def require(condition, label):
    if not condition:
        raise ValueError('INCONCLUSIVE: ' + label)


def manifests(z):
    names = [n for n in z.namelist() if not n.endswith('/')]
    require(len(names) == len(set(names)), 'duplicate entries')
    counts = {}
    for root in [''] + [f'PP-{i:02}/' for i in range(1, 16)]:
        index = root + 'SHA256SUMS'
        seen = set()
        for line in z.read(index).decode().splitlines():
            digest, name = line.split('  ', 1)
            path = root + name
            require(path not in seen and hashlib.sha256(z.read(path)).hexdigest() == digest, path)
            seen.add(path)
        require(seen == {n for n in names if n.startswith(root) and n != index}, index)
        counts[index] = len(seen)
    return counts


def check(z, number):
    pp = f'PP-{3 + 2 * number:02}'

    def read(prefix):
        matches = [n for n in z.namelist() if n.startswith(pp + '/' + prefix) and n.endswith('.json')]
        require(len(matches) == 1, pp + prefix)
        return json.loads(z.read(matches[0]))

    result = read('result.')
    record = read('records/transactions/')
    stage = record['history'][-1]
    expected = read('expected.')['definition']
    controls = read('positive-controls.')
    require(result['testId'] == record['testId'] == pp and
            result['instanceId'] == record['instanceId'] == 'AGILEFI001', pp)
    require(result['status'] == 'PASS' and result['checks'] and
            all(c['pass'] is True for c in result['checks']) and not result['errors'], pp)
    require(record['status'] == stage['status'] == result['actualOutcome'] ==
            result['expectedOutcome'] == 'REJECTED' and
            stage['stage'] == expected['rejectionStage'] == 'script-evaluation', pp)
    require(controls and all(c['evaluation'] == 'PASSED' and c['signed'] is False and
                             c['submitted'] is False for c in controls), pp + ' control')

    def snapshot(side):
        wallets = read(side + '/agilefi-wallets-')['wallets']
        require(len(wallets) == len({w['walletId'] for w in wallets}) == 4, pp + ' wallets')
        for w in wallets:
            require(w['status'] == 'OK' and len(w['utxos']) == w['utxoCount'], pp + ' UTxOs')
        return {w['walletId']: {k: v for k, v in w.items() if k not in ('startedAt', 'endedAt')}
                for w in wallets}

    before = snapshot('before')
    require(before == snapshot('after'), pp + ' configured addresses')
    require(read('before/state.') == read('after/state.'), pp + ' contract')
    return dict(case=f'SEC-{number:02}', source=pp, operation=record['operation'],
                actor=record['actor'], localEvaluation=stage, controls=controls,
                configuredBalancesBeforeAndAfter={k: v['balanceLovelace'] for k, v in before.items()},
                contractAndConfiguredUTxOs='unchanged', archiveCheck='PASS',
                nodeEvidence='INCONCLUSIVE', submission='none', ledgerPhase=None,
                collateral='no submission, no collateral event to reconcile')


def audit():
    require(hashlib.sha256(ARCHIVE.read_bytes()).hexdigest() == PIN, 'archive digest')
    with ZipFile(ARCHIVE) as z:
        return dict(sha256=PIN, manifests=manifests(z), cases=[check(z, i) for i in range(1, 6)])


if __name__ == '__main__':
    print(json.dumps(audit(), indent=2))
