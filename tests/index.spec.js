// @ts-check
const { test, expect } = require('@playwright/test');

const INDEX_URL = '/cgi-bin/index.cgi';

const CONTROL_VALUES = [
  'status',
  'volume_-100',
  'volume_-5',
  'volume_+5',
  'prev',
  'toggle',
  'stop',
  'next',
  'repeat',
  'random',
  'single',
  'shuffle',
  'clear',
  'update',
  'seek_-5%',
  'seek_+5%',
];

test.describe('Home page', () => {

  test.beforeEach(async ({ page }) => {
    await page.goto(INDEX_URL);
  });

  test('search feature is removed', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'Search' })).toHaveCount(0);
    await expect(page.locator('form[name="search_form"]')).toHaveCount(0);
    await expect(page.locator('input[name="search"]')).toHaveCount(0);

    const content = await page.content();
    expect(content).not.toMatch(/searchplay/i);
  });

  test('control panel and other sections remain', async ({ page }) => {
    await expect(page).toHaveTitle(/HOME/);
    await expect(page.locator('form[name="control_form"] button')).toHaveCount(16);
    await expect(page.getByRole('heading', { name: 'Now Playing' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Next in Queue' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'MPD Statistics' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
  });

  test('Now Playing is the hero with primary transport controls', async ({ page }) => {
    const hero = page.locator('section.now-playing');
    await expect(hero).toBeVisible();
    await expect(hero.locator('img.cover-art')).toHaveCount(1);
    await expect(hero.locator('.now-playing-body pre.status-output')).toHaveCount(1);
    await expect(page.locator('section.status-panel')).toHaveCount(0);
    await expect(hero.locator('.track-title')).not.toBeEmpty();
    await expect(hero.locator('.track-artist')).not.toBeEmpty();

    const transport = page.locator('form[name="control_form"] .transport');
    await expect(transport).toBeVisible();

    const expected = [
      ['prev', /Prev/],
      ['toggle', /Play\/Pause/],
      ['stop', /Stop/],
      ['next', /Next/],
    ];
    for (const [value, name] of expected) {
      const button = transport.locator(`button[name="button"][value="${value}"]`);
      await expect(button).toHaveCount(1);
      await expect(button).toBeVisible();
      await expect(button).toContainText(name);
    }

    const secondary = page.locator('form[name="control_form"] .secondary-controls');
    await expect(secondary).toBeVisible();
    await expect(secondary.locator('button')).toHaveCount(12);
  });

  test('status query keeps status output inside Now Playing', async ({ page }) => {
    await page.goto(`${INDEX_URL}?button=status`);

    const status = page.locator('section.now-playing .now-playing-body pre.status-output');
    await expect(status).toHaveCount(1);
    await expect(status).toBeVisible();
    await expect(status).toContainText(/volume:|MPD error/);
  });

  test('existing GET form names, values, and page links are preserved', async ({ page }) => {
    const form = page.locator('form[name="control_form"]');
    await expect(form).toHaveAttribute('method', 'GET');
    await expect(form.locator('button[name="button"]')).toHaveCount(CONTROL_VALUES.length);

    const values = await form.locator('button[name="button"]')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('value')));
    expect(values.slice().sort()).toEqual(CONTROL_VALUES.slice().sort());

    await expect(page.locator('form[name="next_form"]')).toHaveAttribute('method', 'GET');
    await expect(
      page.locator('form[name="next_form"] button[name="button"][value="next"]')
    ).toHaveCount(1);

    for (const href of [
      'queued/queued.cgi',
      'directory/directory.cgi',
      'playlist/playlist.cgi',
      'settings/settings.cgi',
      'schedule/schedule.cgi',
    ]) {
      await expect(page.locator(`aside a[href="${href}"]`)).toHaveCount(1);
    }
  });

});
