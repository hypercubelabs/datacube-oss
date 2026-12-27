"""Type integrity OData: pure, without replacing database or transport in physical proof."""
import datetime
import decimal
import pathlib
import runpy
import unittest

source = runpy.run_path(str(pathlib.Path(__file__).parents[1] / 'ingest.py'))


class Types(unittest.TestCase):
    def test_exact_values(self):
        convert = source['convert']
        self.assertEqual(convert('9007199254740993', {'type':'integer'}), 9007199254740993)
        self.assertEqual(convert('1234567890123456.78', {'type':'decimal'}), decimal.Decimal('1234567890123456.78'))
        self.assertEqual(convert('2026-11-02T12:00:00.123456-03:00', {'type':'timestamp'}), datetime.datetime(2026,11,2,15,0,0,123456,tzinfo=datetime.timezone.utc))
        self.assertEqual(convert('-_8', {'type':'binary'}), b'\xfb\xff')

    def test_refuses_precision_and_hostile_metadata(self):
        import xml.etree.ElementTree as ET
        with self.assertRaises(ValueError):
            source['column'](ET.fromstring('<Property Name="amount" Type="Edm.Decimal" Precision="19" Scale="2"/>'))
        with self.assertRaises(ValueError):
            source['convert']('2026-11-02T12:00:00.1234567Z', {'type':'timestamp'})
        with self.assertRaises(ValueError):
            source['metadata'](b'<!DOCTYPE x [<!ENTITY a "secret">]><x>&a;</x>')


if __name__ == '__main__':
    unittest.main()
