const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { setImmediate } = require("node:timers/promises");
const { JSDOM } = require("jsdom");

const app = path.join(__dirname, "../../lazy_anki_language_cards");
const html = readFileSync(path.join(app, "templates/index.html"), "utf8");
const script = readFileSync(path.join(app, "static/app.js"), "utf8");

// Exercise the actual shortcut handler without exposing private app functions.
// Only the transport and layout measurements are fake; selections use DOM Ranges.
async function openCard(t, sentence, { words = [], fallback = false } = {}) {
  const { window } = new JSDOM(html, {
    url: "https://example.test/",
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const { document } = window;
  if (fallback) window.Intl.Segmenter = undefined;
  else assert.equal(typeof window.Intl.Segmenter, "function");

  const posts = [];
  window.EventSource = window.EventTarget;
  window.Range.prototype.getClientRects = () => [];
  window.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0 });
  window.fetch = async (url, options) => {
    if (options.method === "GET" && url === "/api/records") {
      const records = [{ id: 1, sentence, words, image_path: "", image_url: null }];
      return { ok: true, json: async () => ({ session: "test", version: 1, records }) };
    }
    posts.push([options.method, url, JSON.parse(options.body)]);
    return { ok: true, json: async () => ({ added: true }) };
  };
  window.eval(script);
  await setImmediate();

  const el = document.querySelector(".sentence");
  assert.equal(el.textContent, sentence);

  function annotate(start, from, end = start, to = from) {
    const range = document.createRange();
    range.setStart(start, from);
    range.setEnd(end, to);
    window.getSelection().addRange(range);
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "A", bubbles: true }));
    return posts;
  }
  return { el, annotate };
}

const expected = (word) => [["POST", "/api/records/1/words", { word }]];

test("trim a selection spanning two marked words", async (t) => {
  const { el, annotate } = await openCard(t, "🦊  red and blue  fox", {
    words: ["red", "blue"],
  });
  assert.deepEqual(annotate(el.firstChild, 2, el.lastChild, 2), expected("red and blue"));
});

test("use the text offsets inside a highlight", async (t) => {
  const { el, annotate } = await openCard(t, "A sunbeam.", { words: ["sunbeam"] });
  const marked = el.querySelector("mark").firstChild;
  assert.deepEqual(annotate(marked, 3, marked, 7), expected("beam"));
});

test("overlapping and repeated marks preserve the original sentence", async (t) => {
  const { el } = await openCard(t, "banana bandana", { words: ["ana", "ban"] });
  assert.deepEqual(Array.from(el.querySelectorAll("mark"), (m) => m.textContent),
    ["banana", "ban", "ana"]);
});

test("clamp the selection to the start of the sentence", async (t) => {
  const { el, annotate } = await openCard(t, "  red fox");
  assert.deepEqual(annotate(el.parentNode, 0, el.firstChild, 6), expected("red"));
});

test("clamp the selection to the end of the sentence", async (t) => {
  const { el, annotate } = await openCard(t, "red fox  ");
  const parent = el.parentNode;
  assert.deepEqual(annotate(el.firstChild, 3, parent, parent.childNodes.length), expected("fox"));
});

test("do not post a whitespace-only selection", async (t) => {
  const { el, annotate } = await openCard(t, "a  b");
  assert.deepEqual(annotate(el.firstChild, 1, el.firstChild, 3), []);
});

for (const fallback of [false, true]) {
  const mode = fallback ? "fallback" : "Intl.Segmenter";
  for (const [sentence, offset, word] of [
    ["Hello, world!", 8, "world"],
    ["Hello, world!", 5, "Hello"],
    ["東京です。", 1, fallback ? "東京です" : "東京"],
    ["red-blue!", 5, fallback ? "red-blue" : "blue"],
  ]) {
    test(`${mode}: caret at ${offset} in ${sentence}`, async (t) => {
      const { el, annotate } = await openCard(t, sentence, { fallback });
      assert.deepEqual(annotate(el.firstChild, offset), expected(word));
    });
  }
}
