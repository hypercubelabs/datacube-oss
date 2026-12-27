import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('media_bundle', Path(__file__).with_name('install_bundle.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class BundleChecks(unittest.TestCase):
    def test_safe_wheel_extraction_and_traversal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            wheel = root / 'test.whl'
            with zipfile.ZipFile(wheel, 'w') as archive:
                archive.writestr('example/__init__.py', 'value = 1\n')
            module.extract_wheel(wheel, root / 'out', set())
            self.assertEqual((root / 'out/example/__init__.py').read_text(), 'value = 1\n')
            with zipfile.ZipFile(wheel, 'w') as archive:
                archive.writestr('../escape', 'bad')
            with self.assertRaises(ValueError):
                module.extract_wheel(wheel, root / 'out', set())
            self.assertFalse((root / 'escape').exists())

    def test_native_mismatch_and_symlink_copied_as_regular_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'actual'
            source.write_bytes(b'locked')
            alias = root / 'alias'
            try:
                alias.symlink_to(source)
            except OSError:
                alias = source
            digest = hashlib.sha256(b'locked').hexdigest()
            lock = {'packages': {}, 'files': [{'source': str(alias), 'target': 'lib/locked.so', 'sha256': digest}]}
            module.install_native(lock, root / 'bundle')
            target = root / 'bundle/lib/locked.so'
            self.assertFalse(target.is_symlink())
            self.assertEqual(target.read_bytes(), b'locked')
            lock['files'][0]['sha256'] = '0' * 64
            with self.assertRaises(ValueError):
                module.install_native(lock, root / 'other')


if __name__ == '__main__':
    unittest.main()
