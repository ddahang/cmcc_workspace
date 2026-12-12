from hashlib import sha256
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from workspace.client_update import UpdateError, parse_checksums, prepare_update


class Response(BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


class ClientUpdateTests(unittest.TestCase):
    def test_parse_checksums_accepts_standard_and_binary_markers(self):
        content = '# checksums\n' + 'a' * 64 + '  LingxiWorkspace.exe\n' + 'b' * 64 + ' *other.zip\n'
        self.assertEqual(parse_checksums(content), {
            'LingxiWorkspace.exe': 'a' * 64,
            'other.zip': 'b' * 64,
        })

    def test_prepare_update_downloads_and_verifies_sha256(self):
        payload = b'new windows client'
        name = 'LingxiWorkspace-2.1.1-Windows-x64.exe'
        digest = sha256(payload).hexdigest()
        replies = [Response((digest + '  ' + name + '\n').encode()), Response(payload)]
        with tempfile.TemporaryDirectory() as folder, patch(
            'workspace.client_update.urlopen', side_effect=replies,
        ):
            result = prepare_update('https://example.test/client.exe', 'https://example.test/SHA256SUMS.txt',
                                    name, Path(folder))
            self.assertEqual(result.name, name)
            self.assertEqual(result.read_bytes(), payload)

    def test_prepare_update_rejects_bad_checksum_and_removes_file(self):
        payload = b'new windows client'
        name = 'LingxiWorkspace-2.1.1-Windows-x64.exe'
        replies = [Response(('0' * 64 + '  ' + name + '\n').encode()), Response(payload)]
        with tempfile.TemporaryDirectory() as folder, patch(
            'workspace.client_update.urlopen', side_effect=replies,
        ):
            with self.assertRaises(UpdateError):
                prepare_update('https://example.test/client.exe', 'https://example.test/SHA256SUMS.txt',
                               name, Path(folder))
            self.assertFalse((Path(folder) / name).exists())


if __name__ == '__main__':
    unittest.main()
