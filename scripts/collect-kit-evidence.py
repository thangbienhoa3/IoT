#!/usr/bin/env python3
"""Collect existing test results, never fabricate an unexecuted test result."""
import hashlib
import json
from firmware_registry import FirmwareRegistry, ROOT

root = ROOT
registry = FirmwareRegistry(root)
local = registry.output_path('kit_console')
backend = (local / 'backend-test.log').read_text()
assert '# fail 0' in backend and '# tests 15' in backend
cases = [json.loads(line[2:]) for line in backend.splitlines() if line.startswith('# {"case":')]
assert len(cases) == 15
core = (local / 'core-test.log').read_text().splitlines()
assert len(core) == 9 and all(line.startswith('FW') for line in core)
audit = json.loads((local / 'npm-audit.json').read_text())['metadata']['vulnerabilities']
assert audit['total'] == 0
verification = json.loads((local / 'verification.json').read_text())
paths = []
for directory in (registry.firmware_path('kit_console'), root / 'tools/kit-console'):
    for path in directory.rglob('*'):
        if path.is_file() and not any(p in ('node_modules', 'managed_components', 'dist') for p in path.parts):
            paths.append(path)
for path in (root / 'scripts').glob('*kit*'):
    if path.is_file():
        paths.append(path)
output = {
    'date': '2026-11-12', 'environment': {'node':'22.23.3', 'esp_idf':'5.4.3', 'host':'macOS', 'native_sanitizer':'UBSan'},
    'backend_cases': cases, 'native_cases': core, 'artifact': verification,
    'npm_audit': audit,
    'ui_manual': {'device':'sim-ed028ff8', 'firmware':'SIMULATOR-0.1', 'request_id':'fb6ad608-9a85-4a2a-93d6-8f198492fcaf', 'text':'Xin chào Việt Nam — UI01', 'utf8_bytes':29, 'result':'display_flushed', 'physical_lcd':False},
    'source_sha256': {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(paths)},
}
(root / 'docs/tests/kit-console-evidence.json').write_text(json.dumps(output,ensure_ascii=False,indent=2)+'\n')
print(f'Collected {len(cases)} backend cases, {len(core)} native cases; audit total={audit["total"]}.')
