"""Run the retained checks for shared UI, clients and data, not the TS server suite."""

from pathlib import Path
import sys

import pytest

from acceptance import PORT, read_rows


class Results:
    def __init__(self):
        self.passed = set()
        self.skipped = set()

    def pytest_runtest_logreport(self, report):
        if report.skipped:
            self.skipped.add(report.nodeid)
        elif report.when == 'call' and report.passed:
            self.passed.add(report.nodeid.split('[', 1)[0])


def main():
    if Path.cwd() != PORT.parents[2]:
        raise SystemExit('Run from the repository root')
    sys.path.insert(0, str(Path.cwd()))
    tests = {ref.replace('#', '::') for row in read_rows(PORT / 'coverage.csv')
             for ref in row['evidence'].split(';') if '.py#' in ref}
    if not tests:
        raise SystemExit('No shared checks found')
    results = Results()
    status = pytest.main(['-v', '--tb=short', *sorted(tests)], plugins=[results])
    missing = tests - results.passed
    if missing or results.skipped:
        raise SystemExit(f'Missing: {sorted(missing)}; skipped: {sorted(results.skipped)}')
    return status


if __name__ == '__main__':
    sys.exit(main())
