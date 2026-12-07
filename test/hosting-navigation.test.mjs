import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(
  new URL("../hosting/worker.js", import.meta.url),
  "utf8",
);

function navigate(path, fetch) {
  const origin = "https://me-zol.web.app", handlers = {};
  const stored = new Response("<html>offline release</html>");
  runInNewContext(source, {
    self: {
      location: { origin },
      addEventListener: (name, fn) => {
        handlers[name] = fn;
      },
    },
    __ASSETS__: ["/index.html"],
    URL,
    Response,
    AbortSignal,
    fetch,
    caches: {
      open: async () => ({
        match: async (key) => key === "/index.html" ? stored : undefined,
      }),
    },
  });
  let result;
  handlers.fetch({
    request: { method: "GET", mode: "navigate", url: origin + path },
    respondWith: (p) => {
      result = p;
    },
  });
  return result;
}
test("opening Home delivers the online release to a returning installation", async () => {
  const response = await navigate(
    "/?example=family",
    async () => new Response("<html>new release</html>"),
  );
  assert.equal(await response.text(), "<html>new release</html>");
});
test("offline navigation reopens the installed shell from either entry", async () => {
  for (const path of ["/", "/live/"]) {
    const response = await navigate(path, async () => {
      throw Error("offline");
    });
    assert.equal(await response.text(), "<html>offline release</html>");
  }
});
test("a Hosting error falls back to the complete local application", async () => {
  const response = await navigate(
    "/index.html",
    async () => new Response("", { status: 503 }),
  );
  assert.equal(await response.text(), "<html>offline release</html>");
});
