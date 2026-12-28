/**
 * Device link (#t=token&g=gistId) handling on startup.
 *
 * Loads the real index.html + app.js in Chromium; only the GitHub API is
 * stubbed.
 */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const STORAGE_KEY = "youtube-keep:v2";
const SYNC_KEY = "youtube-keep:sync";

const SAVED_TOKEN = "gho_SAVEDTOKENPLACEHOLDER000000";
const LINK_TOKEN = "gho_LINKTOKENPLACEHOLDER0000000";
const SAVED_GIST = "savedgist0000000000000000000001";
const LINK_GIST = "linkgist00000000000000000000001";

const VIDEO_URL = "https://www.youtube.com/watch?v=localvideo1";
const NOTE_TEXT = "local-note-text";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function localLibrary() {
  const at = "2020-01-02T00:00:00.000Z";
  return {
    version: 2,
    links: [
      {
        id: "link-1",
        createdAt: at,
        updatedAt: at,
        url: VIDEO_URL,
        videoId: "localvideo1",
        title: "Saved video",
        note: "",
        categoryId: "cat-1",
        tags: [],
        color: "default",
        pinned: false,
      },
    ],
    categories: [{ id: "cat-1", name: "Saved", color: "#c2410c", parentId: null }],
    notes: [
      { id: "note-1", folderId: null, title: "Note", text: NOTE_TEXT, createdAt: at, updatedAt: at, voices: [] },
    ],
  };
}

let server;
let origin;
let browser;

before(async () => {
  server = http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (rel === "/") rel = "/index.html";
    const filePath = path.normalize(path.join(ROOT, rel));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403).end();
      return;
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
      res.end(buf);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function openApp({ saved, hash }) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));

  await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
  await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
  await page.route("https://api.github.com/**", async (route) => {
    const req = route.request();
    const body = req.postData() || "";
    requests.push({
      method: req.method(),
      url: req.url(),
      auth: req.headers()["authorization"] || "",
      hasLibrary: body.includes(VIDEO_URL) || body.includes(NOTE_TEXT),
    });
    const id = (req.url().match(/\/gists\/([^/?]+)/) || [])[1] || "newgist";
    const content = JSON.stringify({ version: 4, links: [], categories: [], notes: [], noteFolders: [] });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ id, files: { "youtube-keep.json": { content } } }),
    });
  });

  await page.addInitScript(
    ({ storageKey, syncKey, library, sync }) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem(storageKey, JSON.stringify(library));
      if (sync) localStorage.setItem(syncKey, JSON.stringify(sync));
      else localStorage.removeItem(syncKey);
    },
    {
      storageKey: STORAGE_KEY,
      syncKey: SYNC_KEY,
      library: localLibrary(),
      sync: saved ? { token: SAVED_TOKEN, gistId: SAVED_GIST, auto: true, lastSync: "2020-01-03T00:00:00.000Z" } : null,
    }
  );

  await page.goto(`${origin}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.documentElement.getAttribute("data-ytk"));

  return {
    page,
    requests,
    errors,
    savedSync: () =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "null"), SYNC_KEY),
    close: () => context.close(),
  };
}

function usedLinkToken(requests) {
  return requests.filter((r) => r.auth === `Bearer ${LINK_TOKEN}` || r.url.includes(LINK_GIST));
}

async function waitForSavedPush(app) {
  const pushed = () =>
    app.requests.some((r) => r.method === "PATCH" && r.url.endsWith(`/gists/${SAVED_GIST}`) && r.hasLibrary);
  const deadline = Date.now() + 20000;
  while (!pushed()) {
    if (Date.now() > deadline) throw new Error("saved library was not pushed to the saved gist");
    await app.page.waitForTimeout(200);
  }
}

for (const [name, hash] of [
  ["t/g", `#t=${LINK_TOKEN}&g=${LINK_GIST}`],
  ["token/gist", `#token=${LINK_TOKEN}&gist=${LINK_GIST}`],
  ["token only", `#t=${LINK_TOKEN}`],
  ["gist only", `#g=${LINK_GIST}`],
]) {
  test(`device link (${name}) is ignored when cloud credentials are already saved`, async () => {
    const app = await openApp({ saved: true, hash });
    try {
      await waitForSavedPush(app);
      assert.deepEqual(app.errors, []);
      assert.deepEqual(await app.savedSync().then((s) => [s.token, s.gistId]), [SAVED_TOKEN, SAVED_GIST]);
      assert.deepEqual(usedLinkToken(app.requests), []);
      assert.equal(await app.page.evaluate(() => window.location.hash), "");
      assert.equal(await app.page.locator("#modal-confirm").isHidden(), true);
    } finally {
      await app.close();
    }
  });
}

test("device link on an unconnected device asks before connecting and sends nothing", async () => {
  const app = await openApp({ saved: false, hash: `#t=${LINK_TOKEN}&g=${LINK_GIST}` });
  try {
    await app.page.locator("#modal-confirm").waitFor({ state: "visible" });
    assert.match(await app.page.locator("#confirm-text").innerText(), new RegExp(LINK_GIST));
    assert.equal(await app.page.locator("#confirm-ok").innerText(), "Подключить");
    await app.page.waitForTimeout(3000);

    assert.deepEqual(app.errors, []);
    assert.equal((await app.savedSync())?.token || "", "");
    assert.deepEqual(usedLinkToken(app.requests), []);
    assert.equal(await app.page.evaluate(() => window.location.hash), "");

    await app.page.reload({ waitUntil: "domcontentloaded" });
    await app.page.waitForFunction(() => document.documentElement.getAttribute("data-ytk"));
    await app.page.waitForTimeout(1000);
    assert.equal(await app.page.locator("#modal-confirm").isHidden(), true);
    assert.deepEqual(usedLinkToken(app.requests), []);
  } finally {
    await app.close();
  }
});

test("confirming a device link saves it and only downloads in that step", async () => {
  const app = await openApp({ saved: false, hash: `#t=${LINK_TOKEN}&g=${LINK_GIST}` });
  try {
    await app.page.locator("#confirm-ok").click();
    await app.page.waitForFunction((key) => JSON.parse(localStorage.getItem(key) || "{}").token, SYNC_KEY);
    await app.page.waitForTimeout(3000);

    assert.deepEqual(app.errors, []);
    assert.deepEqual(await app.savedSync().then((s) => [s.token, s.gistId]), [LINK_TOKEN, LINK_GIST]);
    const sent = usedLinkToken(app.requests);
    assert.ok(sent.some((r) => r.method === "GET"), "cloud library was not downloaded");
    assert.deepEqual(sent.filter((r) => r.method !== "GET"), []);
  } finally {
    await app.close();
  }
});
