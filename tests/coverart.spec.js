// @ts-check
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const INDEX_CGI = path.join(REPO_ROOT, 'cgi-bin', 'index.cgi');
const FALLBACK_URL = '/cgi-bin/image/cover-fallback.svg';

// 特殊文字と日本語を含む既知の楽曲パス(ディレクトリ部分がカバーURLに使われる)
const SPECIAL_SONG = '音楽/A~B-C_D.E/アルバム #1 & 問? 100% +/01 track & mix.mp3';
// 独立に算出したRFC 3986エンコード済みの期待URL(スラッシュは区切りとして保持)
const SPECIAL_COVER_URL = 'http://127.0.0.1:8080/%E9%9F%B3%E6%A5%BD/A~B-C_D.E/%E3%82%A2%E3%83%AB%E3%83%90%E3%83%A0%20%231%20%26%20%E5%95%8F%3F%20100%25%20%2B/Folder.jpg';

// mpcを差し替えてindex.cgiのカバーURL生成を直接実行する
function renderIndex({ songFile, host = '127.0.0.1', port = '8080' }) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shmpd-coverart-'));
  try {
    const settingsDir = path.join(tempDir, 'settings');
    const fakeBin = path.join(tempDir, 'fakebin');
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.mkdirSync(fakeBin, { recursive: true });

    fs.writeFileSync(path.join(settingsDir, 'shmpd.conf'), [
      'export MPD_HOST="127.0.0.1"',
      'export MPD_PORT="6600"',
      `img_server_host="${host}"`,
      `img_server_port="${port}"`,
      'stylesheet="modern.css"',
      '',
    ].join('\n'));

    const fakeMpc = [
      '#!/bin/sh',
      'sep=$(printf \'\\037\')',
      'case "${1:-}" in',
      '\tstatus)',
      '\t\tif [ "${2:-}" = "-q" ] ; then',
      '\t\t\texit 0',
      '\t\tfi',
      '\t\tif [ -n "${FAKE_MPC_FILE:-}" ] ; then',
      '\t\t\tprintf \'%s\\n\' "${FAKE_MPC_FILE}"',
      '\t\t\tprintf \'%s\\n\' \'[playing] #1/1   0:00/1:00 (0%)\'',
      '\t\tfi',
      '\t\tprintf \'%s\\n\' \'volume: 50   repeat: off    random: off   single: off   consume: off\'',
      '\t\t;;',
      '\tcurrent)',
      '\t\tif [ "${2:-}" = "-f" ] ; then',
      '\t\t\tcase "${3:-}" in',
      '\t\t\t\t%file%)',
      '\t\t\t\t\tprintf \'%s\\n\' "${FAKE_MPC_FILE:-}"',
      '\t\t\t\t\t;;',
      '\t\t\t\t*%artist%*)',
      '\t\t\t\t\tprintf \'%s%s%s%s%s%s%s%s%s\\n\' "${FAKE_MPC_FILE:-}" "${sep}" "" "${sep}" "" "${sep}" "" "${sep}" ""',
      '\t\t\t\t\t;;',
      '\t\t\t\t*)',
      '\t\t\t\t\tprintf \'%s\\n\' "fake"',
      '\t\t\t\t\t;;',
      '\t\t\tesac',
      '\t\telse',
      '\t\t\tprintf \'%s\\n\' "${FAKE_MPC_FILE:-}"',
      '\t\tfi',
      '\t\t;;',
      '\tqueued)',
      '\t\tprintf \'%s\\n\' \'Next Song\'',
      '\t\t;;',
      '\tstats)',
      '\t\tprintf \'%s\\n\' \'Songs: 1\'',
      '\t\t;;',
      'esac',
      '',
    ].join('\n');
    const fakeMpcPath = path.join(fakeBin, 'mpc');
    fs.writeFileSync(fakeMpcPath, fakeMpc, { mode: 0o755 });

    const env = {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH || '/usr/bin:/bin'}`,
      FAKE_MPC_FILE: songFile,
      QUERY_STRING: '',
      HTTP_REFERER: 'http://localhost/',
    };
    return execFileSync('sh', [INDEX_CGI], {
      cwd: tempDir,
      env,
      input: '',
      encoding: 'utf8',
    });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function coverSrcFrom(html) {
  const match = html.match(/<img class="cover-art" src="([^"]*)"/);
  expect(match).not.toBeNull();
  return match ? match[1] : '';
}

test.describe('Cover art URL generation', () => {

  test('encodes each path segment while preserving slashes', () => {
    const html = renderIndex({ songFile: SPECIAL_SONG });
    const src = coverSrcFrom(html);
    expect(src).toBe(SPECIAL_COVER_URL);
    expect(src).not.toContain('%2F');
    expect(src).not.toContain('&amp;');
    expect(src).toContain('A~B-C_D.E');
  });

  test('root-level song uses Folder.jpg directly under the cover server root', () => {
    const html = renderIndex({ songFile: '01 root song.mp3' });
    expect(coverSrcFrom(html)).toBe('http://127.0.0.1:8080/Folder.jpg');
  });

  test('HTML-escapes the cover URL after encoding', () => {
    const html = renderIndex({
      songFile: 'dir with space/01.mp3',
      host: 'img.example&copy',
    });
    expect(coverSrcFrom(html)).toBe('http://img.example&amp;copy:8080/dir%20with%20space/Folder.jpg');
  });

  test('keeps fallback for stopped, stream, and unconfigured image server', () => {
    expect(coverSrcFrom(renderIndex({ songFile: '' }))).toBe(FALLBACK_URL);
    expect(coverSrcFrom(renderIndex({
      songFile: 'http://radio.example/live stream?x=1#frag',
    }))).toBe(FALLBACK_URL);
    expect(coverSrcFrom(renderIndex({ songFile: SPECIAL_SONG, host: '', port: '' }))).toBe(FALLBACK_URL);
    expect(coverSrcFrom(renderIndex({ songFile: SPECIAL_SONG, host: '127.0.0.1', port: '' }))).toBe(FALLBACK_URL);
  });

});
