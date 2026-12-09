'use strict';

/*
 * Rendered-page checks for a throwaway Playwright script: the things reading the source cannot
 * show (contrast, a control that ends up without a name, the tab order, a layout that breaks at
 * phone width).
 *
 *   const checks = require('<this file>');
 *   const { chromium } = checks.requireGlobal('playwright');      // no NODE_PATH needed
 *
 *   await checks.axe(page, 'Edit project, empty form', { within: 'main form' });
 *   await checks.tabTo(page, page.getByRole('button', { name: 'Save' }));   // real Tab presses
 *   await checks.tabStops(page, { shots: '/abs/dir' });                     // the page's tab order
 *   await checks.screens(page, '/abs/dir', 'edit-project');                 // 1280 and 375 px wide
 *
 * Each function prints what it found and returns it. A finding never throws, because what it
 * means for the change under test is the caller's call. The one exception is tabTo: a control
 * the keyboard cannot reach is the finding, and the script could not go on past it anyway.
 */

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const IMPACT_ORDER = ['critical', 'serious', 'moderate', 'minor'];
const SIZES = [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'phone', width: 375, height: 812 },
];

let npmGlobalRoot;

/**
 * require() that also finds globally installed packages. The npm global root is not on Node's
 * search path, and asking npm for it here saves every caller from setting NODE_PATH.
 */
function requireGlobal(name) {
  const attempts = [() => require(name)];
  attempts.push(() => {
    if (npmGlobalRoot === undefined) {
      try {
        npmGlobalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      } catch {
        npmGlobalRoot = null;
      }
    }
    if (!npmGlobalRoot) throw Object.assign(new Error('no npm global root'), { code: 'MODULE_NOT_FOUND' });
    return createRequire(path.join(npmGlobalRoot, 'index.js'))(name);
  });
  attempts.push(() => createRequire(path.join(process.cwd(), 'index.js'))(name));

  for (const attempt of attempts) {
    try {
      return attempt();
    } catch (err) {
      if (err.code !== 'MODULE_NOT_FOUND') throw err;
    }
  }
  throw new Error(`${name} is not installed: it was not found on NODE_PATH, in the npm global root or in ${process.cwd()}`);
}

async function injectAxe(page) {
  const { source } = requireGlobal('axe-core');
  const missing = () => typeof window.axe === 'undefined';
  if (await page.evaluate(missing)) {
    try {
      await page.evaluate(source);
    } catch (err) {
      throw new Error(
        `axe could not be loaded into ${page.url()} (${String(err.message).split('\n')[0]}). If the page's ` +
          'Content-Security-Policy blocks it, create the browser context with { bypassCSP: true }.',
      );
    }
  }
  // Without a copy in each iframe, axe reports the frame as unchecked instead of checking it.
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    try {
      if (await frame.evaluate(missing)) await frame.evaluate(source);
    } catch {
      /* a frame that navigated away or refuses scripts */
    }
  }
}

/**
 * Run axe-core against the page as it is right now, so call it once per state that matters (the
 * empty form, the form showing its errors, the open modal).
 *
 * opts.within: a CSS selector for the part of the page this change added or altered. With it,
 * violations are split into those inside that region and those elsewhere on the page, which were
 * there before the change. Leave it out when the whole page is new.
 *
 * One thing is added to axe's own violations: text the same color as its background. axe files
 * that under "needs review", since it cannot tell a mistake from text hidden on purpose, so a
 * page of white labels on white would otherwise come back clean. It is how a dark-mode mismatch
 * shows up. Each such node carries `sameColor: true`.
 */
async function axe(page, label, opts = {}) {
  await injectAxe(page);
  const result = await page.evaluate(async (within) => {
    const region = within ? document.querySelector(within) : null;
    if (within && !region) return { missingRegion: true };
    const run = await window.axe.run(document, { resultTypes: ['violations', 'incomplete'] });
    const nodes = [];
    const add = (rule, node, extra) => {
      const selector = node.target.length === 1 && typeof node.target[0] === 'string' ? node.target[0] : null;
      let inRegion = true; // one we cannot place (iframe, shadow DOM) is listed, not hidden
      if (region && selector) {
        try {
          const el = document.querySelector(selector);
          inRegion = !!el && region.contains(el);
        } catch {
          inRegion = true;
        }
      }
      nodes.push({
        id: rule.id,
        impact: rule.impact || 'minor',
        help: rule.help,
        helpUrl: rule.helpUrl,
        target: node.target.flat(Infinity).join(' >> '),
        html: node.html.replace(/\s+/g, ' ').slice(0, 160),
        inRegion,
        ...extra,
      });
    };
    for (const violation of run.violations) for (const node of violation.nodes) add(violation, node, {});
    for (const unsure of run.incomplete) {
      if (unsure.id !== 'color-contrast') continue;
      for (const node of unsure.nodes) {
        if (!node.any.some((check) => check.data && check.data.messageKey === 'equalRatio')) continue;
        add(unsure, node, {
          impact: 'serious',
          help: 'Text is the same color as its background. axe leaves this one to a person: look at the screenshot',
          sameColor: true,
        });
      }
    }
    return { url: location.href, nodes };
  }, opts.within || null);

  if (result.missingRegion) {
    throw new Error(`axe "${label}": the selector for the changed region matched nothing: ${opts.within}`);
  }

  const rank = (node) => IMPACT_ORDER.indexOf(node.impact);
  const sorted = result.nodes.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  const changed = opts.within ? sorted.filter((n) => n.inRegion) : sorted;
  const elsewhere = opts.within ? sorted.filter((n) => !n.inRegion) : [];

  console.log(`axe  ${label}  ${result.url}`);
  const where = opts.within ? `in the changed region (${opts.within})` : 'on the page';
  if (!changed.length) console.log(`  ${where}: no violations`);
  else {
    console.log(`  ${where}: ${changed.length} failing element${changed.length === 1 ? '' : 's'}`);
    for (const n of changed) {
      console.log(`    ${n.impact.padEnd(8)} ${n.id}: ${n.help}`);
      console.log(`             ${n.target}   ${n.html}`);
    }
  }
  if (elsewhere.length) {
    const tally = new Map();
    for (const n of elsewhere) tally.set(`${n.id} (${n.impact})`, (tally.get(`${n.id} (${n.impact})`) || 0) + 1);
    const summary = [...tally].map(([rule, count]) => `${rule} x${count}`).join(', ');
    console.log(`  elsewhere on the page, so not from this change: ${summary}`);
  }
  return { url: result.url, changed, elsewhere };
}

// Runs in the page. Describes what holds keyboard focus, looking through shadow roots.
function describeFocus() {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return { onBody: true };

  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const labelledBy = (el.getAttribute('aria-labelledby') || '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => (document.getElementById(id) || {}).textContent || '')
    .join(' ');
  const labels = el.labels ? Array.from(el.labels, (label) => label.textContent).join(' ') : '';
  // A reading aid, not the accessible-name computation: axe is what judges a missing name.
  const name =
    clean(el.getAttribute('aria-label')) ||
    clean(labelledBy) ||
    clean(labels) ||
    clean(el.getAttribute('alt')) ||
    clean(el.innerText) ||
    clean(el.getAttribute('title')) ||
    clean(el.getAttribute('placeholder'));

  const style = getComputedStyle(el);
  const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
  const shadow = !!style.boxShadow && style.boxShadow !== 'none';
  const rect = el.getBoundingClientRect();
  const type = el.getAttribute('type');
  const role = el.getAttribute('role');

  window.__uiReviewSeen = window.__uiReviewSeen || new WeakSet();
  const seen = window.__uiReviewSeen.has(el);
  window.__uiReviewSeen.add(el);

  return {
    onBody: false,
    seen,
    what: el.tagName.toLowerCase() + (type ? `[type=${type}]` : '') + (role ? `[role=${role}]` : ''),
    name,
    indicator: outline ? 'outline' : shadow ? 'box-shadow' : 'none found',
    box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
}

const stopLine = (stop) => (stop.onBody ? '(nothing focused)' : `${stop.what} ${stop.name ? `"${stop.name}"` : '(no name read)'}`);

/**
 * Press Tab (really press it) until `locator` has focus, and return how many presses it took.
 * Use it to drive a flow the way a keyboard user does: locator.click(), .focus() and .fill() all
 * put focus where they need it, which skips the very thing a keyboard pass is testing.
 */
async function tabTo(page, locator, { max = 60, shift = false } = {}) {
  const visited = [];
  const focused = () =>
    locator.evaluate((el) => {
      let active = document.activeElement;
      while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
      return !!active && (active === el || el.contains(active));
    });

  for (let presses = 0; presses <= max; presses += 1) {
    if (await focused()) return presses;
    if (presses === max) break;
    await page.keyboard.press(shift ? 'Shift+Tab' : 'Tab');
    visited.push(stopLine(await page.evaluate(describeFocus)));
  }
  throw new Error(
    `the keyboard never reached ${locator} in ${max} presses of ${shift ? 'Shift+Tab' : 'Tab'}. Focus went to: ${visited.join(' > ') || '(nowhere)'}`,
  );
}

/**
 * The page's tab order from wherever focus is now (straight after a load, that is the top), one
 * stop per Tab press until focus comes back round. The `indicator` on each stop is only what the
 * focused element's own style shows; a ring drawn on a parent or sibling reads as "none found",
 * so pass { shots: dir } to get a picture of each such stop and look before calling it a finding.
 */
async function tabStops(page, { max = 60, shots } = {}) {
  await page.evaluate(() => {
    window.__uiReviewSeen = new WeakSet();
  });
  const stops = [];
  let leftPage = false;
  for (let presses = 0; presses < max; presses += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(describeFocus);
    if (stop.onBody) {
      if (leftPage) break;
      leftPage = true;
      continue;
    }
    if (stop.seen) break;
    leftPage = false;
    if (shots && stop.indicator === 'none found' && stop.box.width > 0) {
      stop.shot = path.join(shots, `tab-stop-${stops.length + 1}.png`);
      const pad = 24;
      await page.screenshot({
        path: stop.shot,
        clip: {
          x: Math.max(0, stop.box.x - pad),
          y: Math.max(0, stop.box.y - pad),
          width: stop.box.width + pad * 2,
          height: stop.box.height + pad * 2,
        },
      });
    }
    stops.push(stop);
  }

  console.log(`tab order  ${page.url()}  ${stops.length} stop${stops.length === 1 ? '' : 's'}${stops.length === max ? ` (stopped at the limit of ${max})` : ''}`);
  stops.forEach((stop, index) => {
    const flag = stop.indicator === 'none found' ? `no outline or ring on the element itself${stop.shot ? `: look at ${stop.shot}` : ''}` : stop.indicator;
    console.log(`  ${String(index + 1).padStart(2)}  ${stopLine(stop).padEnd(48)} ${flag}`);
  });
  return stops;
}

/**
 * A full-page screenshot at desktop and at phone width, saved as <dir>/<name>-desktop.png and
 * <dir>/<name>-phone.png. Also measures the one thing a number can say about the layout: whether
 * the page is wider than the window, which shows up as sideways scrolling on a phone.
 */
async function screens(page, dir, name, sizes = SIZES) {
  const original = page.viewportSize();
  const shots = [];
  for (const size of sizes) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.waitForTimeout(200); // let responsive scripts and transitions settle
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const file = path.join(dir, `${name}-${size.label}.png`);
    await page.screenshot({ path: file, fullPage: true });
    shots.push({ label: size.label, width: size.width, file, pageWidth, overflows: pageWidth > size.width + 1 });
  }
  if (original) await page.setViewportSize(original);

  console.log(`screens  ${name}  ${page.url()}`);
  for (const shot of shots) {
    const verdict = shot.overflows ? `SCROLLS SIDEWAYS: the page is ${shot.pageWidth}px wide` : 'fits the width';
    console.log(`  ${shot.label.padEnd(8)} ${String(shot.width).padStart(4)}px  ${verdict}  ${shot.file}`);
  }
  return shots;
}

module.exports = { requireGlobal, axe, tabTo, tabStops, screens };
