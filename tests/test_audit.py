#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-only
"""Publication audit regression: findings must not disclose their values."""
import importlib.util, pathlib, unittest, uuid
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('audit',ROOT/'tools/audit.py')
audit=importlib.util.module_from_spec(spec);spec.loader.exec_module(audit)
class AuditTests(unittest.TestCase):
 def test_injected_identifiers_are_detected_and_redacted(self):
  values=[str(uuid.UUID(int=1)), 'https://'+'fixture.example.invalid/sub?token=synthetic', '/home/'+'fixture/backup', '-----BEGIN '+'PRIVATE KEY-----']
  findings=audit.scan('\n'.join(values).encode(),'fixture')
  self.assertGreaterEqual({f['kind'] for f in findings},{'uuid','url','private_path','private_key'})
  for value in values:self.assertNotIn(value,str(findings))
 def test_exception_cannot_accept_another_file_or_value(self):
  original=audit.scan(('https://'+'fixture.example.invalid/one').encode(),'allowed')[0]
  moved=audit.scan(('https://'+'fixture.example.invalid/one').encode(),'other')[0]
  changed=audit.scan(('https://'+'fixture.example.invalid/two').encode(),'allowed')[0]
  self.assertNotEqual(audit.key(original),audit.key(moved))
  self.assertNotEqual(audit.key(original),audit.key(changed))
 def test_reviewed_merge_does_not_allow_other_commit_identities(self):
  identity=b'committer Forge <robot@example.invalid> 1 +0000\n'
  audit.validate_commit_identities(identity,'4e134d434c8171802aa19f7d59a3e832ab6c7412')
  with self.assertRaisesRegex(audit.SecurityError,'unreviewed Git author metadata'):
   audit.validate_commit_identities(identity,'0'*40)
 def test_github_merge_accepts_only_the_reviewed_public_roles(self):
  parents=(b'parent '+b'0'*40+b'\n')*2
  author=b'author Greatbar <49417698+Greatbar@users.noreply.github.com> 1 +0000\n'
  committer=b'committer GitHub <noreply@github.com> 1 +0000\n'
  signature=b'gpgsig -----BEGIN PGP SIGNATURE-----\n'
  message=b'\nMerge pull request #2 from Greatbar/fix/luci\n'
  audit.validate_commit_identities(parents+author+committer+signature+message,'0'*40)
  with self.assertRaisesRegex(audit.SecurityError,'unreviewed Git author metadata'):
   audit.validate_commit_identities(parents+author.replace(b'Greatbar',b'Other')+committer+signature+message,'0'*40)
  with self.assertRaisesRegex(audit.SecurityError,'unreviewed Git author metadata'):
   audit.validate_commit_identities(parents+author+committer+message,'0'*40)
if __name__=='__main__':unittest.main()
