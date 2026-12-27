"""Teradata driver installer (DAT-248, CON-03): Only installs the wheel whose SHA-256 is fixed, extracts only the listed files, each checked, and the
license acceptance is mandatory. Synthetic wheel: the real wheel (127 MB, proprietary license) never enters the repository.

    python -I -B connectors/database/tests/test_install_vendor_driver.py
"""
import hashlib
import importlib.util
import json
import pathlib
import tempfile
import unittest
import zipfile

SPEC = importlib.util.spec_from_file_location('install_vendor_driver', pathlib.Path(__file__).resolve().parents[1] / 'install_vendor_driver.py')
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix='tera-install-'))
        self.addCleanup(lambda: __import__('shutil').rmtree(self.tmp, True))
        self.files = {'pkg/__init__.py': b'# x', 'pkg/lib.so': b'ELF', 'pkg.data/LICENSE': b'licenca', 'pkg/outro-arquivo-grande.so': b'nao deve ser extraido'}
        self.wheel = self.tmp / 'w.whl'
        with zipfile.ZipFile(self.wheel, 'w') as z:
            for name, data in self.files.items():
                z.writestr(name, data)
        self.pins = {'wheels': [{'version': '1.2.3', 'sha256': sha(self.wheel.read_bytes()), 'files': [
            {'from': 'pkg/__init__.py', 'to': 'td/__init__.py', 'sha256': sha(b'# x')}, {'from': 'pkg/lib.so', 'to': 'td/lib.so', 'sha256': sha(b'ELF')},
            {'from': 'pkg.data/LICENSE', 'to': 'td/LICENSE', 'sha256': sha(b'licenca')}]}]}

    def test_installs_only_the_pinned_files_and_writes_the_marker(self):
        target = self.tmp / 'vendor'
        self.assertEqual(MODULE.install(str(self.wheel), target, self.pins), '1.2.3')
        self.assertEqual(sorted(p.relative_to(target).as_posix() for p in target.rglob('*') if p.is_file()), ['td/LICENSE', 'td/__init__.py', 'td/lib.so', 'teradatasql.installed.json'])
        marker = json.loads((target / 'teradatasql.installed.json').read_text())
        self.assertEqual((marker['version'], marker['wheelSha256']), ('1.2.3', self.pins['wheels'][0]['sha256']))

    def test_refuses_a_wheel_that_is_not_pinned_or_has_a_changed_file(self):
        other = self.tmp / 'other.whl'
        other.write_bytes(b'PK-qualquer-coisa')
        with self.assertRaises(ValueError) as caught:
            MODULE.install(str(other), self.tmp / 'v1', self.pins)
        self.assertIn('não está na lista fixada', str(caught.exception))
        self.assertFalse((self.tmp / 'v1' / 'teradatasql.installed.json').exists())
        bad = json.loads(json.dumps(self.pins))
        bad['wheels'][0]['files'][1]['sha256'] = '0' * 64
        with self.assertRaises(ValueError):
            MODULE.install(str(self.wheel), self.tmp / 'v2', bad)
        self.assertFalse((self.tmp / 'v2' / 'td').exists(), 'nothing is saved when a file diverges')
        missing = json.loads(json.dumps(self.pins))
        missing['wheels'][0]['files'][0]['from'] = 'pkg/nao-existe.py'
        with self.assertRaises(ValueError):
            MODULE.install(str(self.wheel), self.tmp / 'v3', missing)

    def test_license_acceptance_is_required_and_pins_are_the_official_wheel(self):
        self.assertEqual(MODULE.main([str(self.tmp / 'v'), '--wheel', str(self.wheel)]), 2)
        self.assertFalse((self.tmp / 'v').exists())
        pins = MODULE.load_pins()
        self.assertEqual(pins['license']['redistribution'], 'forbidden-without-written-consent')
        self.assertTrue(all(len(w['sha256']) == 64 and w['url'].startswith('https://files.pythonhosted.org/') and w['files'] for w in pins['wheels']))


if __name__ == '__main__':
    unittest.main()
