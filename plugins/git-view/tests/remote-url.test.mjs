import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRemoteUrl, remoteWebUrl } from '../miniapp/node/lib/remote-url.mjs';

test('normalizeRemoteUrl：支持 http/https/ssh/git 与 SCP 地址', () => {
  const cases = [
    ['https://github.com/fangfuzha/minimax-code-plugins.git', 'https://github.com/fangfuzha/minimax-code-plugins'],
    ['http://github.com/o/r', 'https://github.com/o/r'],
    ['git@github.com:o/r.git', 'https://github.com/o/r'],
    ['ssh://git@github.com/o/r.git', 'https://github.com/o/r'],
    ['ssh://git@github.com:22/o/r.git', 'https://github.com/o/r'],
    ['git://github.com/o/r.git', 'https://github.com/o/r'],
    ['https://user:ghp_secret@github.com/o/r.git', 'https://github.com/o/r'],
    ['https://github.com:443/o/r.git', 'https://github.com/o/r'],
    ['http://github.com:80/o/r.git', 'https://github.com/o/r'],
    ['https://gitlab.example.com:8443/group/sub/repo.git', 'https://gitlab.example.com:8443/group/sub/repo'],
    ['ssh://git@gitlab.example.com:2222/group/repo.git', 'https://gitlab.example.com/group/repo'],
    ['git@github.com:o/r', 'https://github.com/o/r'],
    ['https://example.com/a/b/', 'https://example.com/a/b'],
    ['HTTPS://GitHub.COM/O/R.GIT', 'https://github.com/O/R']
  ];
  for (const [raw, expected] of cases) {
    assert.equal(normalizeRemoteUrl(raw), expected, raw);
  }
});

test('normalizeRemoteUrl：拒绝本地路径、非受支持协议与空值', () => {
  const cases = [
    '/local/path/repo.git',
    'file:///tmp/repo',
    'C:\\repo\\x',
    'ext::sh -c id',
    '',
    '   ',
    null,
    undefined,
    'http://',
    'https://example.com',
    'https://localhost:99999/o/r',
    './relative/repo'
  ];
  for (const raw of cases) {
    assert.equal(normalizeRemoteUrl(raw), null, String(raw));
  }
});

test('remoteWebUrl：优先 origin，否则第一个可解析的远程', () => {
  assert.equal(remoteWebUrl([
    { name: 'upstream', fetchUrl: 'https://github.com/u/r.git', pushUrl: null },
    { name: 'origin', fetchUrl: 'git@github.com:o/r.git', pushUrl: 'git@github.com:o/r.git' }
  ]), 'https://github.com/o/r');

  assert.equal(remoteWebUrl([
    { name: 'origin', fetchUrl: 'file:///tmp/repo', pushUrl: null },
    { name: 'upstream', fetchUrl: 'https://github.com/u/r.git', pushUrl: null }
  ]), 'https://github.com/u/r');

  assert.equal(remoteWebUrl([
    { name: 'a', fetchUrl: '/local/x', pushUrl: null },
    { name: 'b', fetchUrl: 'git@github.com:b/r.git', pushUrl: null }
  ]), 'https://github.com/b/r');

  assert.equal(remoteWebUrl([{ name: 'origin', fetchUrl: '', pushUrl: 'https://github.com/o/r.git' }]),
    'https://github.com/o/r');
  assert.equal(remoteWebUrl([{ name: 'local', fetchUrl: '/tmp/x', pushUrl: null }]), null);
  assert.equal(remoteWebUrl([]), null);
  assert.equal(remoteWebUrl(null), null);
});
