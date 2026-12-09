'use strict';

// Run from this skill's directory: node --test
// No dependencies; it builds throwaway git repos in the temp dir.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run, classify } = require('../scripts/gate.cjs');

const unread = {
  added: () => assert.fail('the path alone should decide this; the diff was read'),
  whole: () => assert.fail('the path alone should decide this; the file was read'),
};
const adding = (text) => ({ added: () => text, whole: () => text });
const kind = (file, read = unread) => (classify(file, read) || { kind: null }).kind;

test('templates and styles are UI by their path alone', () => {
  for (const file of [
    'resources/views/projects/edit.blade.php',
    'resources/css/app.css',
    'src/components/Button.tsx',
    'sections/header.liquid',
    'templates/page.twig',
    'tailwind.config.js',
    // A published package view is the app's own file once it is committed.
    'resources/views/vendor/mail/html/button.blade.php',
  ]) {
    assert.equal(kind(file), 'web', file);
  }
});

test('dependencies, build output, minified files and tests are never UI to review', () => {
  for (const file of [
    'vendor/livewire/flux/stubs/resources/views/flux/button/index.blade.php',
    'node_modules/some-package/dist/style.css',
    'public/build/assets/app-4f1c.css',
    'packages/site/dist/index.html',
    'resources/js/app.min.js',
    'tests/fixtures/page.html',
    'tests/Browser/ProjectsTest.php',
    'src/components/Button.test.tsx',
    'src/components/Button.stories.tsx',
    'AppUITests/CanvasTests.swift',
  ]) {
    assert.equal(kind(file, adding('<button class="x">import SwiftUI')), null, file);
  }
});

test('other source files count only when the changed lines look like UI', () => {
  assert.equal(kind('app/Models/Project.php', adding('public function scopeActive($query) { return $query; }')), null);
  assert.equal(kind('app/Livewire/EditProject.php', adding('    <flux:button icon="trash" wire:click="delete" />')), 'web?');
  assert.equal(kind('inc/template-tags.php', adding('echo \'<a class="more" href="\' . esc_url($url) . \'">\';')), 'web?');
  assert.equal(kind('app/Livewire/EditProject.php', adding("Flux::toast('Project saved.');")), 'copy?');
  assert.equal(kind('app/Http/Requests/StoreProject.php', adding('public function messages(): array')), 'copy?');
  assert.equal(kind('resources/js/menu.js', adding("button.addEventListener('keydown', onKey);")), 'web?');
  assert.equal(kind('server/queue.js', adding('const pending = new Map(); export function enqueue(job) {}')), null);
});

test('markup in a doc comment is not UI', () => {
  const javadoc = ['/**', ' * Returns the <a href="#total">total</a>.', ' * <p>Rounded to cents.</p>', ' */', 'public int total() { return 1; }'].join('\n');
  assert.equal(kind('src/main/java/billing/Invoice.java', adding(javadoc)), null);
  assert.equal(kind('app/Services/Billing.php', adding('    // builds the <table> the PDF export uses\n    $rows = [];')), null);
  assert.equal(kind('app/Services/Billing.php', adding("#[Computed]\npublic function badge(): string { return '<span class=\"badge\">Paid</span>'; }")), 'web?');
});

test('in a PHP template, a changed line of plain text counts even with no tag on it', () => {
  const template = ['<?php get_header(); ?>', '<main>', '    <p>', '        We answer within two business days.', '    </p>', '</main>'].join('\n');
  const read = (added) => ({ added: () => added, whole: () => template });
  assert.equal(kind('page-contact.php', read('        We answer within two business days.')), 'copy?');
  assert.equal(kind('page-contact.php', read('    <td><?php echo esc_html($row->name); ?></td>')), 'web?');
  // A logic-only change in the same template is not UI...
  assert.equal(kind('page-contact.php', read("<?php $posts = get_posts(['numberposts' => 5]); ?>")), null);
  // ...and neither is a line of words in a file that holds no markup of its own.
  const klass = { added: () => '        SELECT name FROM projects WHERE archived_at IS NULL', whole: () => "<?php\n\nclass Report\n{\n    public function sql(): string\n    {\n        return <<<'SQL'\n        SELECT name FROM projects WHERE archived_at IS NULL\n        SQL;\n    }\n}\n" };
  assert.equal(kind('app/Reports/Report.php', klass), null);
});

test('a type parameter is not mistaken for markup', () => {
  assert.equal(kind('src/lib/retry.ts', adding('export function retry<A>(run: () => Promise<A>): Promise<A> {')), null);
  assert.equal(kind('app/Support/Bag.php', adding('/** @return Collection<int, Project> */')), null);
});

test('language files are copy, and Swift is native UI only when it imports a UI framework', () => {
  assert.equal(kind('lang/en/validation.php'), 'copy');
  assert.equal(kind('resources/lang/en.json'), 'copy');
  assert.equal(kind('App/Views/CanvasView.swift', adding('import SwiftUI\nstruct CanvasView: View {}')), 'native');
  assert.equal(kind('App/Models/Stroke.swift', adding('import Foundation\nstruct Stroke {}')), null);
  assert.equal(kind('App/Base.lproj/Main.storyboard'), 'native');
});

// ---- against real (throwaway) checkouts ------------------------------------------------------

function checkout({ origin = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ui review gate ')));
  const git = (...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      encoding: 'utf8',
    });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  git('init', '-q', '-b', 'main');
  write('README.md', 'base\n');
  write('resources/views/old.blade.php', '<p>Old</p>\n');
  commit('base');
  // A remote-tracking ref without a remote: all the gate reads.
  if (origin) git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'feature/thing');
  return { dir, git, write, commit };
}

function gate(...argv) {
  const lines = [];
  const status = run(argv, { out: (line) => lines.push(line) });
  return { status, text: lines.join('\n') };
}

test('REVIEW lists committed, uncommitted and untracked UI files, and nothing else', (t) => {
  const repo = checkout();
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  repo.write('resources/views/projects/edit.blade.php', '<flux:button>Save</flux:button>\n');
  repo.write('app/Http/Controllers/ProjectController.php', '<?php class ProjectController {}\n');
  repo.write('tests/Feature/ProjectTest.php', "<?php it('renders <button>', fn () => true);\n");
  repo.commit('work');
  repo.write('README.md', 'base, edited but not committed\n');
  repo.write('resources/views/old.blade.php', '<p>Old, edited but not committed</p>\n');
  repo.write('resources/css/new.css', '.x { color: red }\n');

  const { status, text } = gate(repo.dir);
  assert.equal(status, 0);
  assert.match(text, /RESULT: REVIEW {2}3 files to review/);
  assert.match(text, /web +resources\/views\/projects\/edit\.blade\.php/);
  // A fix lands on top of whatever a file already holds, so uncommitted work is marked beforehand.
  assert.match(text, /web +resources\/views\/old\.blade\.php +has uncommitted changes/);
  assert.match(text, /web +resources\/css\/new\.css +untracked: read the whole file/);
  assert.doesNotMatch(text, /edit\.blade\.php.*uncommitted/);
  // The rest are named once, apart from the list to review, so a miss can be seen.
  assert.doesNotMatch(text, /^ {2}\S+ +(?:README|app\/|tests\/)/m);
  assert.match(
    text,
    /^ {2}not reviewed: +README\.md, app\/Http\/Controllers\/ProjectController\.php, tests\/Feature\/ProjectTest\.php$/m,
  );
  assert.match(text, /changed {2}6 files, 1 of them untracked/);
  assert.match(text, /base {5}origin\/main/);
  assert.match(text, /for the report: +Reviewed: 3 UI files of 6 changed, against origin\/main \(merge-base [0-9a-f]{10}\)\.$/m);
  assert.match(text, /project facts/);
});

test('REVIEW names a deleted file among those it did not review', (t) => {
  const repo = checkout();
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  repo.write('resources/views/projects/edit.blade.php', '<flux:button>Save</flux:button>\n');
  fs.rmSync(path.join(repo.dir, 'resources/views/old.blade.php'));
  repo.commit('work');

  const { text } = gate(repo.dir);
  assert.match(text, /RESULT: REVIEW {2}1 file to review/);
  assert.match(text, /^ {2}not reviewed: +resources\/views\/old\.blade\.php \(deleted\)$/m);
  assert.doesNotMatch(text, /uncommitted/);
});

test('SKIP when nothing that changed is UI, including a UI file that was only deleted', (t) => {
  const repo = checkout();
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  repo.write('app/Models/Project.php', '<?php class Project {}\n');
  fs.rmSync(path.join(repo.dir, 'resources/views/old.blade.php'));
  repo.commit('backend only');

  const { status, text } = gate(repo.dir);
  assert.equal(status, 0);
  assert.match(text, /RESULT: SKIP {2}no UI files among 2 changed files\n {2}app\/Models\/Project\.php\n {2}resources\/views\/old\.blade\.php {2}\(deleted\)/);
  // Nothing after the answer: facts would invite work on a change with no UI in it.
  assert.doesNotMatch(text, /project facts|accessibility tests/);
});

test('NATIVE-ONLY when the only UI is app UI the web rules do not cover', (t) => {
  const repo = checkout();
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  repo.write('App/Views/CanvasView.swift', 'import SwiftUI\n\nstruct CanvasView: View { var body: some View { Text("Hi") } }\n');
  repo.write('App/Models/Stroke.swift', 'import Foundation\n\nstruct Stroke {}\n');
  repo.commit('native');

  const { status, text } = gate(repo.dir);
  assert.equal(status, 0);
  assert.match(text, /RESULT: NATIVE-ONLY {2}1 native UI file/);
  assert.match(text, /native +App\/Views\/CanvasView\.swift +imports SwiftUI/);
  assert.doesNotMatch(text, /Stroke\.swift/);
  assert.doesNotMatch(text, /project facts/);
});

test('an unchanged checkout is an error, because it nearly always means the wrong checkout', (t) => {
  const repo = checkout();
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  const { status, text } = gate(repo.dir);
  assert.equal(status, 2);
  assert.match(text, /ERROR: nothing has changed against origin\/main/);
  assert.match(text, /wrong checkout/);
});

test('with no remote-tracking base it refuses to guess, and --base supplies one', (t) => {
  const repo = checkout({ origin: false });
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  repo.write('index.html', '<h1>Hi</h1>\n');
  repo.commit('page');

  const refused = gate(repo.dir);
  assert.equal(refused.status, 2);
  assert.match(refused.text, /Pass the branch this work will merge into: --base <ref>/);

  const given = gate(repo.dir, '--base', 'main');
  assert.equal(given.status, 0);
  assert.match(given.text, /RESULT: REVIEW {2}1 file to review/);

  assert.equal(gate(repo.dir, '--base', 'no-such-branch').status, 2);
});

test('a subdirectory as the target reviews the whole checkout', (t) => {
  const repo = checkout();
  t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  repo.write('resources/views/a.blade.php', '<p>A</p>\n');
  repo.commit('view');
  const { status, text } = gate(path.join(repo.dir, 'resources'));
  assert.equal(status, 0);
  assert.match(text, /web +resources\/views\/a\.blade\.php/);
});

test('a folder that is not a checkout is an error, not an empty answer', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-review-plain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { status, text } = gate(dir);
  assert.equal(status, 2);
  assert.match(text, /ERROR: not a git checkout/);
});

// ---- project facts ---------------------------------------------------------------------------

function factsFor(files) {
  const repo = checkout();
  for (const [file, text] of Object.entries(files)) repo.write(file, typeof text === 'string' ? text : JSON.stringify(text));
  const result = gate(repo.dir, '--facts');
  fs.rmSync(repo.dir, { recursive: true, force: true });
  return result;
}

const laravelPest = (extra = {}) => ({
  require: { 'laravel/framework': '^13.0', 'livewire/flux': '^2.0' },
  'require-dev': { 'pestphp/pest': '^5.0', ...extra },
});

test('facts: --facts needs no diff and reports the stack', () => {
  const { status, text } = factsFor({
    'composer.json': laravelPest(),
    'package.json': { devDependencies: { tailwindcss: '^4.0', '@tailwindcss/vite': '^4.0' } },
  });
  assert.equal(status, 0);
  assert.doesNotMatch(text, /RESULT:/);
  assert.match(text, /react +no/);
  assert.match(text, /component libraries +Flux without Flux Pro \(<flux:\.\.\.>\)/);
  assert.match(text, /-> how Flux takes names, labels and errors: .*references\/flux\.md$/m);
  assert.match(text, /tailwind +yes/);

  const pro = factsFor({ 'composer.json': { require: { 'laravel/framework': '^13.0', 'livewire/flux': '^2.0', 'livewire/flux-pro': '^2.0' } } });
  assert.match(pro.text, /component libraries +Flux with Flux Pro \(<flux:\.\.\.>\)/);

  const react = factsFor({ 'package.json': { dependencies: { react: '^19', '@radix-ui/react-dialog': '^1', '@radix-ui/react-tabs': '^1' } } });
  assert.match(react.text, /react +yes/);
  assert.match(react.text, /component libraries +@radix-ui:/);
  assert.doesNotMatch(react.text, /flux\.md/);
});

test('facts: dark mode is read from what would switch it on', () => {
  const layout = (bodyClass) => `<html><head>@fluxAppearance</head><body class="${bodyClass}">{{ $slot }}</body></html>\n`;

  const none = factsFor({ 'composer.json': laravelPest(), 'resources/views/welcome.blade.php': '<p>Hello</p>\n' });
  assert.match(none.text, /dark mode +no sign of one\n {2}accessibility tests/);

  // Flux follows the system and the page around it never does: the trap worth naming.
  const fluxOnly = factsFor({
    'composer.json': laravelPest(),
    'resources/views/components/layouts/app.blade.php': layout('bg-white'),
    // A published library view is not the project's own styling, and neither is a dependency.
    'resources/views/flux/button.blade.php': '<button class="dark:text-white"></button>\n',
    'vendor/acme/ui/card.blade.php': '<div class="dark:bg-black"></div>\n',
  });
  assert.match(fluxOnly.text, /dark mode +yes, in Flux only: @fluxAppearance in resources\/views\/components\/layouts\/app\.blade\.php turns Flux dark/);
  assert.match(fluxOnly.text, /-> Flux elements go dark while the page around them stays light: a project decision/);

  const both = factsFor({
    'composer.json': laravelPest(),
    'resources/views/components/layouts/app.blade.php': layout('bg-white dark:bg-zinc-800'),
    'resources/views/projects/index.blade.php': '<p class="text-zinc-900 dark:text-white">Projects</p>\n',
  });
  assert.match(both.text, /dark mode +yes: @fluxAppearance in .*; dark: styles in 2 templates of the project's own/);
  assert.match(both.text, /-> hand-written markup in the change needs its dark styles too/);

  const css = factsFor({ 'resources/css/app.css': '@media (prefers-color-scheme: dark) { body { background: #111 } }\n' });
  assert.match(css.text, /dark mode +yes: prefers-color-scheme in resources\/css\/app\.css/);
});

test('facts: each state of the accessibility tests gets its own next step', () => {
  const noPlugin = factsFor({ 'composer.json': laravelPest() });
  assert.match(noPlugin.text, /accessibility tests +none-no-plugin: Pest is in composer\.json without its browser plugin/);
  assert.match(noPlugin.text, /-> ask the user once/);

  const plugin = factsFor({ 'composer.json': laravelPest({ 'pestphp/pest-plugin-browser': '^5.2' }) });
  assert.match(plugin.text, /accessibility tests +none: Pest and its browser plugin are in composer\.json/);
  assert.match(plugin.text, /-> ask the user once/);

  const present = factsFor({
    'composer.json': laravelPest({ 'pestphp/pest-plugin-browser': '^5.2' }),
    'tests/Browser/ProjectsTest.php': "<?php\nvisit('/projects')->assertNoAccessibilityIssues();\nvisit('/')->assertNoAccessibilityIssues();\n",
  });
  assert.match(present.text, /present: 2 assertNoAccessibilityIssues\(\) calls in 1 file \(tests\/Browser\/ProjectsTest\.php\)/);
  assert.match(present.text, /-> add an assertion for each page or page state this change adds or alters/);

  const optedOut = factsFor({
    'composer.json': laravelPest({ 'pestphp/pest-plugin-browser': '^5.2' }),
    '.claude/skip-a11y-tests': 'Tells the ui-review skill not to suggest accessibility tests here.\n',
  });
  assert.match(optedOut.text, /accessibility tests +opted-out: this project said never \(\.claude\/skip-a11y-tests\)/);
  assert.match(optedOut.text, /-> nothing to do/);

  const playwright = factsFor({ 'package.json': { devDependencies: { '@playwright/test': '^1.60' } } });
  assert.match(playwright.text, /accessibility tests +none-playwright: the browser tests use @playwright\/test/);
  assert.doesNotMatch(playwright.text, /ask the user/);

  const axe = factsFor({ 'package.json': { devDependencies: { '@playwright/test': '^1.60', '@axe-core/playwright': '^4' } } });
  assert.match(axe.text, /present: @axe-core\/playwright in package\.json/);

  const neither = factsFor({ 'composer.json': { require: { 'laravel/framework': '^13.0' } } });
  assert.match(neither.text, /accessibility tests +not-applicable: /);
  assert.match(neither.text, /-> nothing to do/);
});
