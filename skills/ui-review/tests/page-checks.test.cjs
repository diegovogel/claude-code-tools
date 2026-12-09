'use strict';

// Run from this skill's directory: node --test
// Needs Playwright (with Chromium) and axe-core, installed globally or on NODE_PATH. Without them
// every test here is skipped, so a pass that says "skipped" has checked nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const checks = require('../scripts/page-checks.cjs');

let chromium = null;
try {
  ({ chromium } = checks.requireGlobal('playwright'));
  checks.requireGlobal('axe-core');
} catch {
  chromium = null;
}
const skip = chromium ? false : 'Playwright or axe-core is not installed';

// Three planted problems: an input with no label and a button with no name inside the "changed"
// form, and an image with no alt outside it. A strict CSP, because real apps have one.
const PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self' data:; script-src 'self'; style-src 'unsafe-inline'">
  <title>Fixture</title>
  <style>
    body { margin: 0; font-family: sans-serif; }
    .ring:focus-visible { outline: 2px solid #00f; }
    .bare { outline: none; width: 40px; height: 40px; }
    .wide { width: 900px; height: 20px; background: #eee; }
  </style>
</head>
<body>
  <header>
    <a href="#main" class="ring">Skip to Content</a>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="1" height="1">
  </header>
  <main id="main">
    <h1>Edit Project</h1>
    <form id="changed">
      <label for="name">Project Name</label>
      <input id="name" name="name" class="ring">
      <input name="budget" class="ring">
      <button type="button" class="bare" id="trash"><svg width="16" height="16" aria-hidden="true"></svg></button>
      <div id="fake">Looks like a button, is a div</div>
      <button type="submit" class="ring" id="save">Save Project</button>
    </form>
    <div class="wide"></div>
  </main>
</body>
</html>`;

async function open(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  await page.setContent(PAGE);
  return page;
}

function quiet(t) {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(String(line)));
  return lines;
}

const ids = (nodes) => [...new Set(nodes.map((n) => n.id))].sort();

test('axe splits what is inside the changed region from what was already on the page', { skip }, async (t) => {
  const page = await open(t);
  const lines = quiet(t);

  const scoped = await checks.axe(page, 'fixture', { within: '#changed' });
  assert.deepEqual(ids(scoped.changed), ['button-name', 'label']);
  assert.deepEqual(ids(scoped.elsewhere), ['image-alt']);
  assert.ok(lines.some((l) => /elsewhere on the page, so not from this change: image-alt \(critical\) x1/.test(l)), lines.join('\n'));

  const whole = await checks.axe(page, 'fixture');
  assert.deepEqual(ids(whole.changed), ['button-name', 'image-alt', 'label']);
  assert.deepEqual(whole.elsewhere, []);
});

test('axe reports a clean region as clean, and a region selector that matches nothing as a harness bug', { skip }, async (t) => {
  const page = await open(t);
  const lines = quiet(t);

  const clean = await checks.axe(page, 'heading only', { within: 'h1' });
  assert.deepEqual(clean.changed, []);
  assert.ok(lines.some((l) => /in the changed region \(h1\): no violations/.test(l)));

  await assert.rejects(checks.axe(page, 'typo', { within: '#chnaged' }), /matched nothing: #chnaged/);
});

test('axe reports text the same color as its background, which axe itself only marks for review', { skip }, async (t) => {
  const page = await open(t);
  const lines = quiet(t);
  await page.setContent(
    '<!doctype html><html lang="en"><head><title>Ghost</title><style>body { background: #fff } .ghost { color: #fff }</style></head>' +
      '<body><main><h1>Team</h1><p class="ghost">White on white</p><p>Readable</p></main></body></html>',
  );

  const result = await checks.axe(page, 'ghost text');
  assert.deepEqual(
    result.changed.map((n) => [n.id, n.impact, n.sameColor, n.target]),
    [['color-contrast', 'serious', true, '.ghost']],
  );
  assert.ok(lines.some((l) => /serious +color-contrast: Text is the same color as its background/.test(l)), lines.join('\n'));
});

test('tabTo counts real Tab presses and fails for a control the keyboard cannot reach', { skip }, async (t) => {
  const page = await open(t);
  quiet(t);

  assert.equal(await checks.tabTo(page, page.locator('#save')), 5);
  assert.equal(await checks.tabTo(page, page.locator('#save')), 0, 'already focused');
  assert.equal(await checks.tabTo(page, page.locator('#name'), { shift: true }), 3);

  await assert.rejects(
    checks.tabTo(page, page.locator('#fake'), { max: 8 }),
    /the keyboard never reached .*#fake.* in 8 presses of Tab\. Focus went to: .*button\[type=submit\] "Save Project" > \(nothing focused\) > a "Skip to Content"/s,
  );
});

test('tabStops lists the tab order once round and pictures the stop with no visible focus', { skip }, async (t) => {
  const page = await open(t);
  quiet(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-review-shots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const stops = await checks.tabStops(page, { shots: dir });
  assert.deepEqual(
    stops.map((s) => [s.what, s.name, s.indicator]),
    [
      ['a', 'Skip to Content', 'outline'],
      ['input', 'Project Name', 'outline'],
      ['input', '', 'outline'],
      ['button[type=button]', '', 'none found'],
      ['button[type=submit]', 'Save Project', 'outline'],
    ],
  );
  assert.equal(stops[3].shot, path.join(dir, 'tab-stop-4.png'));
  assert.ok(fs.statSync(stops[3].shot).size > 0);
  assert.equal(stops[0].shot, undefined);
});

test('screens saves both widths, flags sideways scrolling, and puts the viewport back', { skip }, async (t) => {
  const page = await open(t);
  quiet(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-review-shots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const shots = await checks.screens(page, dir, 'fixture');
  assert.deepEqual(
    shots.map((s) => [s.label, s.width, s.overflows]),
    [
      ['desktop', 1280, false],
      ['phone', 375, true],
    ],
  );
  for (const shot of shots) assert.ok(fs.statSync(shot.file).size > 0, shot.file);
  assert.equal(shots[1].pageWidth, 900);
  assert.deepEqual(page.viewportSize(), { width: 1024, height: 700 });
});
