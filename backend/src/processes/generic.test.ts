import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
    buildChildEnv,
    buildGenericLaunch,
    installGenericServer,
    isGenericSoftware,
    resolveWorkDir,
    validateGitAddress,
} from './generic';

test('isGenericSoftware only matches nodejs/python', () => {
    assert.equal(isGenericSoftware('nodejs'), true);
    assert.equal(isGenericSoftware('python'), true);
    assert.equal(isGenericSoftware('paper'), false);
    assert.equal(isGenericSoftware(undefined), false);
});

test('resolveWorkDir stays inside the server directory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-'));
    assert.equal(resolveWorkDir(root, ''), root);
    assert.equal(resolveWorkDir(root, 'discord-bots/node-bot'), path.join(root, 'discord-bots', 'node-bot'));
    assert.throws(() => resolveWorkDir(root, '../etc'), /inside the server directory/);
    assert.throws(() => resolveWorkDir(root, '/etc'), /inside the server directory/);
});

test('buildGenericLaunch renders and tokenises without a shell', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-'));
    const r = buildGenericLaunch('node {{MAIN_FILE}}', { MAIN_FILE: 'src/index.js' }, root);
    assert.deepEqual(r, { command: 'node', args: ['src/index.js'] });

    // shell metacharacters in a variable stay inert arguments
    const evil = buildGenericLaunch('node {{MAIN_FILE}}', { MAIN_FILE: 'a.js;rm' }, root);
    assert.deepEqual(evil.args, ['a.js;rm']);

    assert.throws(() => buildGenericLaunch('   ', {}, root), /empty/);
});

test('python launch prefers the .venv interpreter when present', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-'));
    assert.equal(buildGenericLaunch('python3 bot.py', {}, root).command, 'python3');
    fs.mkdirSync(path.join(root, '.venv', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, '.venv', 'bin', 'python'), '');
    assert.equal(buildGenericLaunch('python3 bot.py', {}, root).command, path.join(root, '.venv', 'bin', 'python'));
});

test('validateGitAddress accepts https only and appends .git', () => {
    assert.equal(validateGitAddress('https://github.com/realmalice/ptero-js'), 'https://github.com/realmalice/ptero-js.git');
    assert.throws(() => validateGitAddress('--upload-pack=evil'));
    assert.throws(() => validateGitAddress('ext::sh -c evil'));
    assert.throws(() => validateGitAddress('file:///etc'));
});

test('buildChildEnv forwards egg variables but never overrides PATH/HOME', () => {
    const env = buildChildEnv(
        { PATH: '/usr/bin', HOME: '/srv' },
        { DISCORD_TOKEN: 'abc', PATH: '/evil', HOME: '/evil', 'BAD NAME': 'x', NODE_OPTIONS: '--require evil' },
        'python'
    );
    assert.equal(env.DISCORD_TOKEN, 'abc');
    assert.equal(env.PATH, '/usr/bin');
    assert.equal(env.HOME, '/srv');
    assert.equal(env['BAD NAME'], undefined);
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.PYTHONUNBUFFERED, '1');
});

test('installGenericServer with USER_UPLOAD does nothing but log', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-'));
    const logs: string[] = [];
    await installGenericServer({
        serverDir: root,
        software: 'nodejs',
        envMap: { USER_UPLOAD: '1', GIT_ADDRESS: 'https://github.com/x/y', START_DIR: '' },
        baseEnv: { PATH: process.env.PATH || '' },
        onLog: (l) => logs.push(l),
    });
    assert.ok(logs.some((l) => l.includes('USER_UPLOAD')));
    assert.deepEqual(fs.readdirSync(root), []);
});

test('installGenericServer rejects a malicious git address', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-'));
    await assert.rejects(
        installGenericServer({
            serverDir: root,
            software: 'nodejs',
            envMap: { USER_UPLOAD: '0', GIT_ADDRESS: '--upload-pack=touch /tmp/pwned' },
            baseEnv: { PATH: process.env.PATH || '' },
            onLog: () => {},
        }),
        /https:\/\//
    );
});
