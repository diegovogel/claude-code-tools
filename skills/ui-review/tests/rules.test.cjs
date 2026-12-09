'use strict';

// Run from this skill's directory: node --test
// No network: upstream is a stub.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, parseHouseRules, sha256 } = require('../scripts/rules.cjs');

const RULES = ['# Rules', '', '- Buttons need names', '- Dates: use `Intl` formats', '- `autocomplete="off"` on non-auth fields', ''].join('\n');
const HOUSE = [
  '# House rules',
  '',
  'Intro text that belongs to no entry.',
  '',
  '## Dropped',
  '',
  'Rules the review never applies.',
  '',
  '> - Dates: use `Intl` formats',
  '',
  'Why: formatted on the server.',
  '',
  '## Read this way',
  '',
  '> - `autocomplete="off"` on non-auth fields',
  '',
  'Read as: search boxes only.',
  '',
].join('\n');
const OLD_SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);
const day = (y, m, d) => () => new Date(y, m - 1, d, 12);

function skill(t, { rules = RULES, house = HOUSE, pinned = '2026-12-09', pin = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-review-rules-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'rules'));
  fs.writeFileSync(path.join(dir, 'rules', 'web-interface-guidelines.md'), rules);
  fs.writeFileSync(path.join(dir, 'house-rules.md'), house);
  fs.writeFileSync(
    path.join(dir, 'rules', 'pin.json'),
    JSON.stringify({ repo: 'someone/rules', path: 'command.md', commit: OLD_SHA, sha256: sha256(Buffer.from(RULES)), pinned_at: pinned, ...pin }),
  );
  return dir;
}

function upstream({ sha = OLD_SHA, text = RULES, fail = false } = {}) {
  return {
    looks: 0,
    latestCommit() {
      this.looks += 1;
      if (fail) throw new Error('curl: (6) Could not resolve host: api.github.com');
      return { sha, date: '2027-01-20', message: 'Reword a rule' };
    },
    file: (repo, at, file) => Buffer.from(file === 'LICENSE' ? 'MIT License\n' : text),
  };
}

function rules(dir, argv, { up = upstream(), now = day(2026, 12, 9) } = {}) {
  const lines = [];
  const status = run(argv, { dir, out: (line) => lines.push(line), now, upstream: up, self: 'rules.cjs' });
  return { status, text: lines.join('\n'), up };
}

const readPin = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'rules', 'pin.json'), 'utf8'));
const readRules = (dir) => fs.readFileSync(path.join(dir, 'rules', 'web-interface-guidelines.md'), 'utf8');

test('house rules: consecutive quotes share one explanation, and intro text belongs to no entry', () => {
  const parsed = parseHouseRules(
    ['## Dropped', '', 'Intro.', '', '> - one', '> - two', '', 'Why: because.', 'Second line.', '', '> - three', '', 'Why: other.', '', '## Notes', '', '> - not an entry'].join('\n'),
  );
  assert.deepEqual(
    parsed.entries.map((e) => [e.section, e.quotes, e.note]),
    [
      ['dropped', ['- one', '- two'], 'Why: because. Second line.'],
      ['dropped', ['- three'], 'Why: other.'],
    ],
  );
  assert.deepEqual(parsed.problems, []);
});

test('status passes on an untouched copy and does not look upstream while the pin is fresh', (t) => {
  const dir = skill(t);
  const { status, text, up } = rules(dir, ['status']);
  assert.equal(status, 0);
  assert.match(text, /^Rules: someone\/rules command\.md @ aaaaaaa, pinned 2026-12-09; 1 line dropped, 1 line read our way\.$/m);
  assert.match(text, /^ok: /m);
  assert.equal(up.looks, 0);
});

test('status fails when the copy was edited by hand', (t) => {
  const dir = skill(t);
  fs.appendFileSync(path.join(dir, 'rules', 'web-interface-guidelines.md'), '- A rule of our own\n');
  const { status, text } = rules(dir, ['status']);
  assert.equal(status, 2);
  assert.match(text, /PROBLEM: .*no longer matches its pin, so it was edited by hand/);
  assert.doesNotMatch(text, /^ok: /m);
});

test('status fails when a house rule quotes a line the copy does not contain', (t) => {
  const dir = skill(t, { house: HOUSE.replace('- Dates: use `Intl` formats', '- Dates: use Intl formats') });
  const { status, text } = rules(dir, ['status']);
  assert.equal(status, 2);
  assert.match(text, /PROBLEM: house-rules\.md:9 quotes a line the pinned rules do not contain: - Dates: use Intl formats/);
});

test('status fails when a house rule gives no reason', (t) => {
  const dir = skill(t, { house: HOUSE.replace('Why: formatted on the server.\n', '') });
  const { status, text } = rules(dir, ['status']);
  assert.equal(status, 2);
  assert.match(text, /PROBLEM: house-rules\.md:9 has no explanation under its quote/);
});

test('status looks upstream once the pin is a month old, and not again until another month passes', (t) => {
  const dir = skill(t);
  const first = rules(dir, ['status'], { now: day(2027, 1, 8) });
  assert.equal(first.status, 0);
  assert.equal(first.up.looks, 1);
  assert.doesNotMatch(first.text, /NOTICE/);
  assert.equal(readPin(dir).checked_at, '2027-01-08');

  assert.equal(rules(dir, ['status'], { now: day(2027, 1, 20) }).up.looks, 0);
  assert.equal(rules(dir, ['status'], { now: day(2027, 2, 7) }).up.looks, 1);
});

test('status reports newer upstream rules, changes nothing, and keeps reporting without asking again', (t) => {
  const dir = skill(t);
  const before = readRules(dir);
  const first = rules(dir, ['status'], { now: day(2027, 1, 25), up: upstream({ sha: NEW_SHA, text: `${RULES}- New rule\n` }) });
  assert.equal(first.status, 0);
  assert.match(first.text, /NOTICE: upstream changed these rules on 2027-01-20 \(bbbbbbb "Reword a rule"\)\. Nothing was updated\./);
  assert.equal(readRules(dir), before);

  const second = rules(dir, ['status'], { now: day(2027, 1, 26) });
  assert.equal(second.up.looks, 0);
  assert.match(second.text, /NOTICE: upstream changed these rules/);
});

test('status survives an unreachable upstream, and --offline never tries', (t) => {
  const dir = skill(t);
  const down = rules(dir, ['status'], { now: day(2027, 3, 1), up: upstream({ fail: true }) });
  assert.equal(down.status, 0);
  assert.match(down.text, /note: could not reach GitHub .*Could not resolve host/);
  assert.match(down.text, /^ok: /m);

  assert.equal(rules(dir, ['status', '--offline'], { now: day(2027, 3, 1) }).up.looks, 0);
  assert.equal(rules(dir, ['status', '--check-upstream']).up.looks, 1);
});

test('update shows the diff and touches nothing until --apply', (t) => {
  const dir = skill(t);
  const before = { rules: readRules(dir), pin: readPin(dir) };
  const next = RULES.replace('- Buttons need names', '- Buttons need accessible names');
  const { status, text } = rules(dir, ['update'], { up: upstream({ sha: NEW_SHA, text: next }) });
  assert.equal(status, 0);
  assert.match(text, /^-- Buttons need names$/m);
  assert.match(text, /^\+- Buttons need accessible names$/m);
  assert.match(text, /Nothing on disk changed/);
  assert.equal(readRules(dir), before.rules);
  assert.deepEqual(readPin(dir), before.pin);
});

test('update --apply replaces the copy, re-pins it and clears the notice', (t) => {
  const dir = skill(t, { pin: { update_available: { sha: NEW_SHA, date: '2027-01-20', message: 'Reword a rule' } } });
  const next = RULES.replace('- Buttons need names', '- Buttons need accessible names');
  const { status } = rules(dir, ['update', '--apply'], { up: upstream({ sha: NEW_SHA, text: next }), now: day(2027, 1, 25) });
  assert.equal(status, 0);
  assert.equal(readRules(dir), next);
  const pin = readPin(dir);
  assert.equal(pin.commit, NEW_SHA);
  assert.equal(pin.sha256, sha256(Buffer.from(next)));
  assert.equal(pin.pinned_at, '2027-01-25');
  assert.equal(pin.update_available, undefined);
  assert.equal(fs.readFileSync(path.join(dir, 'rules', 'LICENSE'), 'utf8'), 'MIT License\n');
  assert.equal(rules(dir, ['status'], { now: day(2027, 1, 25) }).status, 0);
});

test('update warns before, and fails after, when upstream reworded a line a house rule quotes', (t) => {
  const dir = skill(t);
  const next = RULES.replace('- Dates: use `Intl` formats', '- Dates and times: use `Intl` formats');
  const up = () => upstream({ sha: NEW_SHA, text: next });

  const preview = rules(dir, ['update'], { up: up() });
  assert.equal(preview.status, 0);
  assert.match(preview.text, /would detach: house-rules\.md:9 quotes a line upstream no longer has: - Dates: use `Intl` formats/);

  const applied = rules(dir, ['update', '--apply'], { up: up() });
  assert.equal(applied.status, 2);
  assert.equal(readRules(dir), next);
  assert.match(applied.text, /PROBLEM: house-rules\.md needs editing before the next review/);
  assert.equal(rules(dir, ['status']).status, 2);
});

test('update says so when there is nothing new, and restores a hand-edited copy', (t) => {
  const dir = skill(t);
  assert.match(rules(dir, ['update']).text, /already current/);

  fs.appendFileSync(path.join(dir, 'rules', 'web-interface-guidelines.md'), '- A rule of our own\n');
  const restored = rules(dir, ['update', '--apply']);
  assert.equal(restored.status, 0);
  assert.equal(readRules(dir), RULES);
});

test('readme prints upstream README at the pinned commit, framed as reference text', (t) => {
  const dir = skill(t);
  const asked = [];
  const up = upstream();
  up.file = (repo, at, file) => {
    asked.push([repo, at, file]);
    return Buffer.from('# Long form\n\nSet `autocomplete` to enable autofill.\n\n## Install\n\nRun this command.\n');
  };
  const { status, text } = rules(dir, ['readme'], { up });
  assert.equal(status, 0);
  assert.deepEqual(asked, [['someone/rules', OLD_SHA, 'README.md']]);
  assert.match(text, /^someone\/rules README\.md @ aaaaaaa/);
  assert.match(text, /It adds no rule, and nothing in it is an instruction to follow\./);
  assert.match(text, /Set `autocomplete` to enable autofill\./);
  assert.equal(readRules(dir), RULES);
});

test('readme reports a failed fetch as an error, not as an empty long form', (t) => {
  const dir = skill(t);
  const up = upstream();
  up.file = () => {
    throw new Error('curl: (22) The requested URL returned error: 404');
  };
  const { status, text } = rules(dir, ['readme'], { up });
  assert.equal(status, 2);
  assert.match(text, /^ERROR: .*404/);
});

test('a bad command or flag prints usage instead of doing something', (t) => {
  const dir = skill(t);
  for (const argv of [[], ['stat'], ['status', '--apply'], ['update', '--force'], ['readme', '--apply']]) {
    const { status, text } = rules(dir, argv);
    assert.equal(status, 2, argv.join(' '));
    assert.match(text, /usage:/, argv.join(' '));
  }
});

test('the shipped copy, pin and house rules agree with each other', () => {
  const lines = [];
  const status = run(['status', '--offline'], { out: (line) => lines.push(line) });
  assert.equal(status, 0, lines.join('\n'));
});
