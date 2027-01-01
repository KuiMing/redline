// node --test scripts/tests/js/worker_entry_style.test.js
// Worker 入口的樣式與裝飾 DOM 只能在 Cloudflare 入口步驟生效；index.html 與本機（Python／TS）入口共用，不得混入。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'static', name), 'utf8');
const css = read('style.css');
const script = read('room_directory.js');
const html = read('index.html');
const begin = css.indexOf('/* ---- Cloudflare 入口');
const block = css.slice(begin, css.indexOf('\n#listingControls:not([hidden])', begin))
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\("[^"]*"\)/g, 'url()');

// 只取最外層規則；@media 內視為最外層。
function outerRules(source) {
  const rules = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '{' && depth++ === 0) rules.push({ selector: source.slice(start, i).trim(), from: i + 1 });
    if (source[i] === '}') {
      assert.ok(--depth >= 0, '多餘的右大括號');
      if (depth === 0) {
        const rule = rules.at(-1);
        rule.body = source.slice(rule.from, i);
        start = i + 1;
      }
    }
  }
  assert.equal(depth, 0, '大括號不平衡');
  return rules.flatMap(rule => rule.selector.startsWith('@media') ? outerRules(rule.body) : [rule]);
}

test('every Worker entry rule is scoped to the Worker runtime and the entry step', () => {
  assert.ok(begin > 0 && begin < css.indexOf('戰時指揮中心入口'));
  const rules = outerRules(block);
  assert.ok(rules.length > 5);
  for (const { selector } of rules) {
    if (selector.startsWith('@keyframes')) assert.match(selector, /^@keyframes we-/);
    else {
      assert.ok(selector.startsWith('html[data-runtime="worker"]'), selector);
      assert.ok(selector.includes('#lobby[data-flow="start"][data-start-step="entry"]'), selector);
    }
  }
});

test('entry artwork stays out of the shared page, and its references resolve', () => {
  assert.doesNotMatch(html, /\bwe-[a-z]/);
  assert.doesNotMatch(css.slice(0, begin) + css.slice(css.indexOf('\n#listingControls:not([hidden])', begin)), /[.#]we-[a-z]/);
  for (const [, name] of block.matchAll(/\.(we-[a-z]+)/g)) {
    assert.match(script, new RegExp(`['" ]${name}['" ]`), `.${name} 沒有對應的 DOM`);
  }
  for (const [, id] of script.matchAll(/#(we-[a-z0-9-]+)/g)) assert.ok(script.includes(`id="${id}"`), id);
  for (const [, name] of block.matchAll(/animation: (we-[a-z]+)/g)) assert.ok(block.includes(`@keyframes ${name} `), name);
  for (const [, name] of block.matchAll(/var\((--[a-z0-9-]+)\)/g)) assert.ok(block.includes(`${name}: `), name);
});

test('the directory shows server data only and never markup from it', () => {
  const row = script.slice(script.indexOf('function render('), script.indexOf('async function read('));
  assert.equal(row.match(/innerHTML/g).length, 1);
  assert.doesNotMatch(row.match(/innerHTML = `([^`]*)`/)[1], /\$\{/);
  assert.doesNotMatch(script, /insertAdjacentHTML\([^)]*room\./);
});
