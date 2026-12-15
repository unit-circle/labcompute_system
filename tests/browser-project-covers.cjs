'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {withPortalBrowser, newPassword} = require('./browser-smoke.cjs');

const covers = ['chip-tray', 'wafer', 'vision', 'robot', 'dual-arm', 'turbine', 'optics', 'compute'];

async function verifyImage(locator, artwork) {
  await locator.waitFor({state: 'visible'});
  const image = await locator.evaluate(async img => {
    await img.decode();
    const box = img.getBoundingClientRect();
    return {
      path: new URL(img.currentSrc).pathname, sourceWidth: img.naturalWidth, sourceHeight: img.naturalHeight,
      width: box.width, height: box.height, fit: getComputedStyle(img).objectFit
    };
  });
  assert.equal(image.path, '/project-covers/' + artwork + '.webp');
  assert.ok(image.sourceWidth > image.sourceHeight, 'Expected a landscape source for ' + artwork);
  assert.ok(image.width > 0 && image.height > 0, 'Image must occupy layout space');
  assert.equal(image.fit, 'cover', 'Preserve aspect ratio when cropping');
}

async function exercise(browser, base, server) {
  const context = await browser.newContext({viewport: {width: 1440, height: 940}});
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const form = page.locator('dialog[open] form');
    const api = context.request;
    const headers = {Origin: base, 'X-LabCompute': '1'};
    const submit = () => form.locator('[type=submit]').click();
    const shots = process.env.LABCOMPUTE_COVER_SCREENSHOTS;
    if (shots) await fs.mkdir(shots, {recursive: true});
    const capture = async name => {
      if (shots) await page.screenshot({path: path.join(shots, name + '.png'), animations: 'disabled'});
    };

    await page.goto(base);
    await page.locator('[data-action=setup]').click();
    await form.locator('[name=username]').fill('coverowner');
    await form.locator('[name=label]').fill('封面验收工作台');
    await form.locator('[name=password]').fill(newPassword());
    await submit();
    async function chooseCover(artwork) {
      const input = form.locator('input[type=radio][name=cover][value="art:' + artwork + '"]');
      // Exercise the visible thumbnail even when the design visually hides the native input.
      await input.locator('xpath=ancestor::label[1]').click();
      assert.ok(await input.isChecked());
    }
    async function create(name, kind, art) {
      await page.locator('a.navlink[href="#projects"]').click();
      await page.locator('[data-action=project-new]').first().click();
      await form.locator('[name=name]').fill(name);
      await form.locator('[name=kind]').selectOption(kind);
      if (art) {
        await chooseCover(art);
        const options = await form.locator('input[name=cover][value^="art:"]').evaluateAll(
          inputs => inputs.map(el => el.value.slice(4)).sort()
        );
        assert.deepEqual(options, [...covers].sort());
      }
      await submit();
      await page.getByRole('heading', {name, exact: true}).waitFor();
      const id = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('id');
      const record = await api.get(base + '/api/projects/' + id);
      assert.equal(record.status(), 200);
      return record.json();
    }
    const compute = await create('GPU 计算环境', 'general');
    const robot = await create('双臂协同装配', 'robot');
    const target = await create('芯片托盘视觉分拣', 'chips', 'chip-tray');
    assert.deepEqual(target.cover, {art: 'chip-tray'});
    // The API returns local paths because this test launched its own disposable portal.
    const scratch = path.dirname(server.runtimeConfig);
    assert.ok((await fs.realpath(target.path)).startsWith(scratch + path.sep));
    for (const project of [target, compute]) {
      const write = await api.put(base + '/api/projects/' + project.id + '/file', {
        headers, data: {path: 'sentinel.txt', content: project.name}
      });
      assert.equal(write.status(), 200);
    }
    await page.locator('[data-action=project-cover]').click();
    for (const artwork of covers) {
      const img = form.locator('img[src$="/' + artwork + '.webp"]').last();
      await verifyImage(img, artwork);
    }
    await chooseCover('wafer');
    await capture('cover-picker');
    await submit();
    await form.waitFor({state: 'hidden'});
    await page.reload();
    await page.getByRole('heading', {name: target.name, exact: true}).waitFor();
    assert.deepEqual((await (await api.get(base + '/api/projects/' + target.id)).json()).cover, {art: 'wafer'});

    await page.locator('a.navlink[href="#home"]').click();
    await page.locator('.feature').getByRole('heading', {name: target.name, exact: true}).waitFor();
    await verifyImage(page.locator('.feature img'), 'wafer');
    await capture('dashboard-desktop');
    await page.locator('a.navlink[href="#projects"]').click();
    await page.getByRole('heading', {level: 1, name: '我的项目', exact: true}).waitFor();
    const card = project => page.locator('a.project-card').filter({has: page.getByRole('heading', {name: project.name, exact: true})});
    await verifyImage(card(compute).locator('.cover img'), 'compute');
    await verifyImage(card(robot).locator('.cover img'), 'robot');
    await verifyImage(card(target).locator('.cover img'), 'wafer');
    await capture('cards-desktop');
    await page.locator('a.navlink[href="#gallery"]').click();
    for (const artwork of covers) {
      await verifyImage(page.locator('.cover-tile img[src$="/' + artwork + '.webp"]'), artwork);
    }
    await capture('gallery-desktop');
    await page.locator('a.navlink[href="#projects"]').click();
    await page.setViewportSize({width: 390, height: 844});
    await verifyImage(card(target).locator('.cover img'), 'wafer');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture('cards-mobile');
    await page.setViewportSize({width: 1440, height: 940});

    await card(target).click();
    await page.locator('[data-action=project-settings]').click();
    await form.locator('[data-action=project-delete]').click();
    const confirm = form.locator('[name=confirm]');
    assert.ok(await form.locator('[type=submit]').isDisabled());
    await confirm.fill(compute.name);
    assert.ok(await form.locator('[type=submit]').isDisabled(), 'Another project name must not authorize deletion');
    await confirm.fill(target.name);
    assert.ok(await form.locator('[type=submit]').isEnabled());
    await capture('delete-confirmation');
    const deletion = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url() === base + '/api/projects/' + target.id);
    await submit();
    assert.equal((await deletion).status(), 204);
    await card(compute).waitFor();
    assert.equal(await card(target).count(), 0);
    assert.equal((await api.get(base + '/api/projects/' + target.id)).status(), 404);
    await assert.rejects(fs.access(target.path), {code: 'ENOENT'});
    assert.equal(await fs.readFile(path.join(compute.path, 'sentinel.txt'), 'utf8'), compute.name);
    assert.equal((await api.get(base + '/api/projects/' + robot.id)).status(), 200);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

withPortalBrowser(exercise).then(() => {
  console.log('PASS 8 thumbnail sources, type defaults, persistent cover change, desktop and mobile crops, and isolated single-project removal.');
}).catch(error => {console.error(error.stack); process.exitCode=1;});
