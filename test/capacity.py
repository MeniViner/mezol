from pathlib import Path
import runpy
from unittest import TestCase, main

source = runpy.run_path(str(Path(__file__).resolve().parents[1]/'scripts/capacity.py'))
projection, limits = source['projection'], source['LIMITS']


class Capacity(TestCase):
    def test_ceiling_and_existing_usage(self):
        for count, state in [(69,'within'), (70,'within'), (71,'review'), (80,'warning'), (100,'stop')]:
            additional = {key:0 for key in limits}
            additional['class_a'] = count-10
            rows = projection({'class_a':10},additional,{key:100 for key in limits})
            self.assertEqual(rows['class_a']['state'],state)

    def test_missing_or_invalid_is_not_free(self):
        for invalid in [{}, {**limits,'class_b':-1},{**limits,'storage_bytes':True}]:
            with self.assertRaises(ValueError):
                projection({},invalid,limits)

if __name__ == '__main__':
    main()
