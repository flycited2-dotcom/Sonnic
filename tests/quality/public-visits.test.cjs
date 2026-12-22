const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const code = fs.readFileSync(path.join(__dirname, "../../deploy/journal/visits.js"), "utf8");

function load(url, referrer = "") {
  const sources = [];
  const context = {
    location: new URL(url, "https://sonrazbor.ru"),
    window: {},
    document: {
      referrer,
      createElement: () => ({}),
      head: {appendChild(tag) { sources.push(tag.src); }},
    },
  };
  vm.runInNewContext(code, context);
  vm.runInNewContext(code, context);
  return {sources, calls: Array.from(context.window.ym?.a ?? [], args => Array.from(args))};
}

test("only one public page view, no interaction recording", () => {
  for (const url of ["/", "/metod", "/sny", "/sny/voda"]) {
    const {sources, calls} = load(url, "https://example.com/");
    assert.deepEqual(sources, ["https://mc.yandex.ru/metrika/tag.js"]);
    assert.equal(calls.length, 1);
    const [counter, method, flags] = calls[0];
    assert.equal(counter, 114113725);
    assert.equal(method, "init");
    for (const flag of ["clickmap", "webvisor", "trackLinks", "sendTitle"])
      assert.equal(flags[flag], false);
  }
});

test("exclude private, noncanonical and parameterized links before loading a tracker", () => {
  for (const url of ["/bridge", "/api/", "/info", "/?job=test", "/sny?utm_source=other",
    "/metod#test", "https://example.com/", "/sny/voda/?secret=value"]) {
    assert.equal(load(url).sources.length, 0);
  }
  assert.equal(load("/", "https://sonrazbor.ru/bridge?job=test").sources.length, 0);
});
