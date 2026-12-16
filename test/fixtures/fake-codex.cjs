// v2.2 M1 test fixture: fake `codex` executable for `--version` probing.
// Prints `codex-cli X.Y.Z` and, when invoked with app-server args, delegates to
// fake-codex-app-server.cjs so a single path works for both probe and run.
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
const version = process.env.FAKE_CODEX_VERSION || '0.147.0';
if (args.includes('--version') || args[0] === '--version') {
    process.stdout.write('codex-cli ' + version + '\n');
    process.exit(0);
}
if (args[0] === 'app-server') {
    const script = path.join(__dirname, 'fake-codex-app-server.cjs');
    const scenario = process.env.FAKE_CODEX_SCENARIO || 'happy';
    const child = spawnSync(process.execPath, [script, scenario], { stdio: 'inherit', env: process.env });
    process.exit(child.status == null ? 1 : child.status);
}
process.stdout.write('fake codex\n');
process.exit(0);
