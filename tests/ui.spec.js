// @ts-check
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');

const INDEX_URL = '/cgi-bin/index.cgi';
const FALLBACK_URL = '/cgi-bin/image/cover-fallback.svg';
const FAVICON_URL = '/cgi-bin/image/favicon.svg';
const APPLE_TOUCH_ICON_URL = '/cgi-bin/image/favicon.ico';
const CONTAINER = process.env.WEB_CONTAINER || 'shmpd-web';
const CONF_PATH = '/usr/local/apache2/htdocs/cgi-bin/settings/shmpd.conf';
const THEMES = [
  'modern.css',
  'dark.css',
  'light.css',
  'chill.css',
  'solarized.css',
  'forest.css',
  'grey.css',
  'terminal.css',
];
const COVER_TEST_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#335577"/></svg>';

// MPDの操作にはmpcを使用 (MPD_HOST, MPD_PORTは実行環境より継承)
function mpc(args) {
  return execFileSync('mpc', args, { encoding: 'utf8', env: process.env })
    .replace(/\n$/, '');
}

// キューの空を埋め,再生状態にする
function ensurePlaying() {
  if (mpc(['playlist']).trim() === '') {
    mpc(['add', '/']);
  }
  mpc(['play']);
}

// ハーネスコンテナ内の設定ファイルを読み取る
function readConf() {
  return execFileSync('docker', ['exec', CONTAINER, 'cat', CONF_PATH], { encoding: 'utf8' });
}

// ハーネスコンテナ内の設定ファイルを書き戻す
function writeConf(text) {
  execFileSync(
    'docker',
    ['exec', '-i', CONTAINER, 'sh', '-c', `cat > ${CONF_PATH}`],
    { input: text, encoding: 'utf8' },
  );
}

// 元の設定の末尾へ上書き用の設定を追加する
function withOverrides(original, lines) {
  return `${original.replace(/\n*$/, '\n')}${lines.join('\n')}\n`;
}

async function waitForCoverLoaded(page) {
  await page.waitForFunction(() => {
    const img = document.querySelector('img.cover-art');
    return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
  });
}

async function expectNoHorizontalOverflow(page) {
  const sizes = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
  }));
  expect(sizes.documentWidth).toBeLessThanOrEqual(sizes.viewportWidth);
  expect(sizes.bodyWidth).toBeLessThanOrEqual(sizes.viewportWidth);
}

test.describe('Music player UI', () => {
  test.describe.configure({ mode: 'serial' });

  /** @type {string} */
  let originalConf = '';

  test.beforeAll(() => {
    originalConf = readConf();
  });

  test.afterAll(() => {
    if (originalConf !== '') {
      writeConf(originalConf);
    }
  });

  test.beforeEach(() => {
    ensurePlaying();
    writeConf(withOverrides(originalConf, [
      'img_server_host="127.0.0.1"',
      'img_server_port="8080"',
    ]));
  });

  test.afterEach(() => {
    writeConf(originalConf);
  });

  test('cover art loads from configured URL and has loop-safe local fallback', async ({ page }) => {
    await page.route(/\/Folder\.jpg$/, (route) => route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: COVER_TEST_SVG,
    }));

    await page.goto(INDEX_URL);
    const img = page.locator('img.cover-art');
    await expect(img).toHaveCount(1);

    const src = await img.getAttribute('src');
    expect(src).not.toBeNull();
    expect(src).not.toBe('');
    expect(src).toMatch(/^http:\/\/127\.0\.0\.1:8080\/.*Folder\.jpg$/);
    await expect(img).toHaveAttribute('onerror', /this\.onerror=null;this\.src='\/cgi-bin\/image\/cover-fallback\.svg'/);

    await waitForCoverLoaded(page);
    const info = await img.evaluate((el) => ({
      src: el.getAttribute('src'),
      naturalWidth: el.naturalWidth,
      currentSrc: el.currentSrc,
    }));
    expect(info.naturalWidth).toBeGreaterThan(0);
    expect(info.src.endsWith('/Folder.jpg')).toBeTruthy();
    expect(info.currentSrc.endsWith('/Folder.jpg')).toBeTruthy();
  });

  test('404 cover request swaps to local SVG once without looping', async ({ page }) => {
    let coverRequests = 0;
    let fallbackRequests = 0;

    await page.route(/\/Folder\.jpg$/, (route) => {
      coverRequests += 1;
      return route.fulfill({ status: 404, body: 'not found' });
    });
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === FALLBACK_URL) {
        fallbackRequests += 1;
      }
    });

    await page.goto(INDEX_URL);
    const img = page.locator('img.cover-art');
    await expect(img).toHaveAttribute('src', FALLBACK_URL);
    await waitForCoverLoaded(page);

    const state = await img.evaluate((el) => ({
      src: el.getAttribute('src'),
      naturalWidth: el.naturalWidth,
      onerrorIsNull: el.onerror === null,
    }));
    expect(state.src).toBe(FALLBACK_URL);
    expect(state.naturalWidth).toBeGreaterThan(0);
    expect(state.onerrorIsNull).toBeTruthy();
    expect(coverRequests).toBe(1);
    expect(fallbackRequests).toBeLessThanOrEqual(1);
  });

  test('unconfigured image server renders local SVG directly', async ({ page }) => {
    writeConf(withOverrides(originalConf, [
      'img_server_host=""',
      'img_server_port=""',
    ]));

    let coverRequests = 0;
    page.on('request', (request) => {
      if (/\/Folder\.jpg$/.test(new URL(request.url()).pathname)) {
        coverRequests += 1;
      }
    });

    await page.goto(INDEX_URL);
    const img = page.locator('img.cover-art');
    await expect(img).toHaveAttribute('src', FALLBACK_URL);
    await waitForCoverLoaded(page);
    expect(coverRequests).toBe(0);
    await expect(img).toBeVisible();
  });

  test('fallback image and favicon assets are local and valid', async ({ page, request }) => {
    const fallback = await request.get(FALLBACK_URL);
    expect(fallback.status()).toBe(200);
    expect(fallback.headers()['content-type']).toMatch(/image\/svg\+xml/);
    const svg = await fallback.text();
    expect(svg).toContain('<svg');
    expect(svg.length).toBeLessThan(4096);

    for (const url of [FAVICON_URL, APPLE_TOUCH_ICON_URL]) {
      const res = await request.get(url);
      expect(res.status()).toBe(200);
    }

    await page.goto(INDEX_URL);
    const iconHref = await page.locator('link[rel="icon"]').getAttribute('href');
    const appleHref = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
    expect(iconHref).toBeTruthy();
    expect(iconHref).not.toBe('');
    expect(iconHref.startsWith('/cgi-bin/image/')).toBeTruthy();
    expect(appleHref).toBeTruthy();
    expect(appleHref).not.toBe('');
    expect(appleHref.startsWith('/cgi-bin/image/')).toBeTruthy();

    const emptySources = await page.locator('img').evaluateAll(
      (images) => images.filter((img) => (img.getAttribute('src') || '').trim() === '').length,
    );
    expect(emptySources).toBe(0);
  });

  test('desktop and mobile layouts do not scroll horizontally and keep tap targets', async ({ page }) => {
    await page.route(/\/Folder\.jpg$/, (route) => route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: COVER_TEST_SVG,
    }));

    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(INDEX_URL);
      await waitForCoverLoaded(page);
      await expectNoHorizontalOverflow(page);
      await expect(page.locator('section.now-playing')).toBeVisible();
      await expect(page.locator('form[name="control_form"] .transport')).toBeVisible();

      const targets = page.locator(
        'form[name="control_form"] button, aside nav a, .next-song-btn, .share-link',
      );
      const boxes = await targets.evaluateAll((els) => els
        .filter((el) => {
          const style = getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        })
        .map((el) => {
          const rect = el.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        }));
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) {
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test('keyboard focus uses visible focus-visible outline and reduced motion disables transitions', async ({ page }) => {
    await page.goto(INDEX_URL);
    await page.keyboard.press('Tab');

    const focus = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) {
        return null;
      }
      const style = getComputedStyle(el);
      return {
        matches: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      };
    });
    expect(focus).not.toBeNull();
    expect(focus && focus.matches).toBeTruthy();
    expect(focus && focus.outlineStyle).not.toBe('none');
    expect(parseFloat(focus ? focus.outlineWidth : '0')).toBeGreaterThanOrEqual(2);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(INDEX_URL);
    const motion = await page.locator('form[name="control_form"] button').first().evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        transitionDuration: style.transitionDuration,
        animationName: style.animationName,
      };
    });
    expect(motion.transitionDuration).toBe('0s');
    expect(motion.animationName).toBe('none');
  });

  test('external dependencies are removed and no external URL requests occur', async ({ page, request }) => {
    writeConf(withOverrides(originalConf, [
      'img_server_host=""',
      'img_server_port=""',
    ]));

    const base = process.env.BASE_URL || 'http://localhost';
    const baseOrigin = new URL(base).origin;
    const requestedUrls = [];
    page.on('request', (req) => requestedUrls.push(req.url()));

    await page.goto(INDEX_URL);
    await page.waitForLoadState('load');
    await waitForCoverLoaded(page);

    for (const theme of THEMES) {
      const css = await request.get(`/cgi-bin/stylesheet/${theme}`);
      expect(css.status()).toBe(200);
      const body = await css.text();
      expect(body).not.toMatch(/@import/i);
      expect(body).not.toMatch(/backdrop-filter/i);
      expect(body).not.toMatch(/\bblur\s*\(/i);
      expect(body).not.toMatch(/https?:\/\//i);
    }

    await expect(page.locator('script')).toHaveCount(0);
    const content = await page.content();
    expect(content).not.toMatch(/javascript:/i);

    expect(requestedUrls.length).toBeGreaterThan(0);
    expect(requestedUrls.length).toBeLessThanOrEqual(15);
    for (const url of requestedUrls) {
      const parsed = new URL(url);
      expect(parsed.protocol === 'http:' || parsed.protocol === 'https:').toBeTruthy();
      expect(parsed.origin).toBe(baseOrigin);
    }
  });

  test('all themes render the new layout without horizontal overflow', async ({ page }) => {
    await page.route(/\/Folder\.jpg$/, (route) => route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: COVER_TEST_SVG,
    }));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(INDEX_URL);

    for (const theme of THEMES) {
      await page.evaluate((href) => new Promise((resolve, reject) => {
        const link = document.querySelector('link[rel="stylesheet"]');
        if (!(link instanceof HTMLLinkElement)) {
          reject(new Error('stylesheet link not found'));
          return;
        }
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => reject(new Error(`failed to load ${href}`)), { once: true });
        link.href = href;
      }), `/cgi-bin/stylesheet/${theme}?theme-test=1`);

      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        await expectNoHorizontalOverflow(page);
        await expect(page.locator('section.now-playing')).toBeVisible();
        await expect(page.locator('form[name="control_form"] .transport-btn')).toHaveCount(4);
      }
    }
  });

});
