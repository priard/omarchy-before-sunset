import importlib.machinery, importlib.util, json, os, pathlib, stat, sys, tempfile, threading, types, unittest

sys.dont_write_bytecode = True  # the helper has no .py suffix; keep bin/ free of __pycache__

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / 'bin/before-sunset-auto-location'


def load():
    loader = importlib.machinery.SourceFileLoader('auto_location', str(SCRIPT))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module


class Helper(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = pathlib.Path(self.tmp.name)
        self.m = load()
        home = str(self.home)
        self.m.pwd = types.SimpleNamespace(getpwuid=lambda uid: types.SimpleNamespace(pw_dir=home))
        self.cache = self.home / '.cache/before-sunset/location.json'

    def tearDown(self):
        self.tmp.cleanup()

    def curl(self, body, status=0):
        fake = self.home / 'curl'
        fake.write_text('#!/usr/bin/python3\nimport sys\nsys.stdout.write(%r)\nsys.exit(%d)\n' % (body, status))
        fake.chmod(0o755)
        self.m.CURL = str(fake)

    def run_helper(self, *args):
        out = []
        self.m.sys = types.SimpleNamespace(argv=[str(SCRIPT), *args], stdout=types.SimpleNamespace(write=out.append))
        self.m.main()
        return json.loads(''.join(out))

    def test_shapes(self):
        ok = {'name': 'X', 'latitude': 1.5, 'longitude': -2}
        self.assertEqual(self.m.valid(ok), {'name': 'X', 'latitude': 1.5, 'longitude': -2})
        for bad in [{}, [], {'latitude': 91, 'longitude': 0}, {'latitude': '1', 'longitude': 0},
                    {'latitude': True, 'longitude': 0}, {'latitude': float('nan'), 'longitude': 0}]:
            self.assertIsNone(self.m.valid(bad))
        self.assertEqual(self.m.valid({'name': 'a\x1b\u202eb' + 'c' * 300, 'latitude': 0, 'longitude': 0})['name'],
                         ('ab' + 'c' * 300)[:120])

    def test_fresh_then_cache(self):
        self.curl('{"name":"X","latitude":40.7,"longitude":-74.0,"timezone":"Z"}')
        first = self.run_helper()
        self.assertTrue(first['fresh'])
        self.assertEqual(stat.S_IMODE(self.cache.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.cache.parent.stat().st_mode), 0o700)
        for body, status in [('', 7), ('<html>', 0), ('{"latitude":1,"longitude":2}', 22), ('x' * 5000, 0)]:
            self.curl(body, status)
            self.assertEqual(self.run_helper(), {'fresh': False, 'location': first['location']})
        self.assertEqual([p.name for p in self.cache.parent.iterdir()], ['location.json'])

    def test_cached_only_never_asks(self):
        self.curl('{"latitude":1,"longitude":2}')
        self.assertEqual(self.run_helper('--cached'), {'fresh': False, 'location': None})
        saved = self.run_helper()['location']
        self.curl('{"latitude":3,"longitude":4}')
        self.assertEqual(self.run_helper('--cached'), {'fresh': False, 'location': saved})

    def test_oversized_body_rejected(self):
        self.curl('{"latitude":1,"longitude":2,"name":"' + 'x' * 5000 + '"}')
        self.assertEqual(self.run_helper(), {'fresh': False, 'location': None})

    def test_planted_files(self):
        self.cache.parent.mkdir(parents=True, mode=0o700)
        victim = self.home / 'victim'
        victim.write_text('{"latitude":1,"longitude":2}')
        self.cache.symlink_to(victim)
        self.curl('', 7)
        self.assertEqual(self.run_helper()['location'], None)  # not read through the link
        self.curl('{"latitude":3,"longitude":4}')
        self.run_helper()
        self.assertEqual(victim.read_text(), '{"latitude":1,"longitude":2}')  # not written through it
        self.assertFalse(self.cache.is_symlink())

        self.cache.unlink()
        os.mkfifo(self.cache)
        self.curl('', 7)
        done = []
        t = threading.Thread(target=lambda: done.append(self.run_helper()), daemon=True)
        t.start(); t.join(5)
        self.assertEqual(done, [{'fresh': False, 'location': None}])  # a FIFO does not block

        self.cache.unlink()
        self.cache.write_text(' ' * 5000 + '{"latitude":1,"longitude":2}')
        self.cache.chmod(0o600)
        self.assertEqual(self.run_helper()['location'], None)

    def test_symlinked_cache_dir_refused(self):
        elsewhere = self.home / 'elsewhere'
        elsewhere.mkdir()
        (self.home / '.cache').mkdir()
        (self.home / '.cache/before-sunset').symlink_to(elsewhere)
        self.curl('{"latitude":3,"longitude":4}')
        self.assertTrue(self.run_helper()['fresh'])
        self.assertEqual(list(elsewhere.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
