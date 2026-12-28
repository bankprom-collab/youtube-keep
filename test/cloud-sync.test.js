const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const PAGE_URL = "http://127.0.0.1:8756/index.html";
const TOKEN = "ghp_PlaceholderTokenValueForTestOnly";
const GIST_ID = "placeholder-gist-id";

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function installBrowserShims(window, sink) {
  window.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });

  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText(text) {
        sink.clipboard.push(String(text));
        return Promise.resolve();
      },
    },
  });

  window.fetch = async (url, opts = {}) => {
    const href = String(url);
    const headers = opts.headers || {};
    sink.requests.push({
      url: href,
      method: (opts.method || "GET").toUpperCase(),
      authorization: headers.Authorization || "",
    });
    if (href.includes("config.json")) {
      return jsonResponse(JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")));
    }
    if (href.startsWith("https://api.github.com/gists")) {
      const content = JSON.stringify({ version: 4, links: [], categories: [], notes: [], noteFolders: [] });
      return jsonResponse({ id: GIST_ID, files: { "youtube-keep.json": { content } } });
    }
    return jsonResponse({});
  };
}

async function waitFor(fn, ms = 2500) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out waiting for app");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function boot(url) {
  const sink = { clipboard: [], requests: [] };
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, "index.html"), "utf8"), {
    url,
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const { window } = dom;
  installBrowserShims(window, sink);
  const script = window.document.createElement("script");
  script.textContent = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  window.document.body.appendChild(script);
  await waitFor(() => typeof window.connectCloud === "function");
  return { window, sink };
}

async function connectFromSyncDialog({ window, sink }) {
  window.document.getElementById("btn-sync-settings").click();
  window.document.getElementById("sync-token").value = TOKEN;
  const before = sink.requests.length;
  window.document.getElementById("btn-connect-cloud").click();
  await waitFor(() =>
    sink.requests
      .slice(before)
      .some((r) => r.url.startsWith("https://api.github.com/gists") && ["POST", "PATCH"].includes(r.method))
  );
  await sleep(500);
  window.document.getElementById("btn-sync-settings").click();
}

function visibleOutsideTokenField({ window, sink }) {
  const values = [...window.document.querySelectorAll("input, textarea")]
    .filter((input) => input.id !== "sync-token")
    .map((input) => input.value || "");
  values.push(window.document.getElementById("modal-sync").textContent || "");
  values.push(window.location.href);
  values.push(...sink.clipboard);
  return values;
}

function containsToken(value) {
  return value.includes(TOKEN) || value.includes(encodeURIComponent(TOKEN));
}

function sentToken(sink) {
  return sink.requests.some(
    (r) => r.url.startsWith("https://api.github.com/gists") && r.authorization.includes(TOKEN)
  );
}

test("connecting cloud sync keeps the token out of the dialog, address bar, and clipboard", async () => {
  const app = await boot(PAGE_URL);
  try {
    await connectFromSyncDialog(app);
    assert.ok(sentToken(app.sink), "connect should authorize gist requests with the pasted token");
    assert.equal(visibleOutsideTokenField(app).some(containsToken), false);
  } finally {
    app.window.close();
  }
});

test("links shown after connecting do not sign gist requests on another device", async () => {
  const app = await boot(PAGE_URL);
  try {
    await connectFromSyncDialog(app);
    const urls = new Set(
      visibleOutsideTokenField(app).flatMap((text) => text.match(/https?:\/\/[^\s"'<>]+/g) || [])
    );
    for (const url of urls) {
      const other = await boot(url);
      try {
        await sleep(300);
        assert.equal(sentToken(other.sink), false, `opening ${url} sent the token to the Gist API`);
      } finally {
        other.window.close();
      }
    }
  } finally {
    app.window.close();
  }
});

for (const fragment of [
  `#t=${encodeURIComponent(TOKEN)}&g=${GIST_ID}`,
  `#token=${encodeURIComponent(TOKEN)}&gist=${GIST_ID}`,
]) {
  test(`legacy device link ${fragment.split("=")[0]}=… is discarded without connecting`, async () => {
    const app = await boot(PAGE_URL + fragment);
    try {
      await waitFor(() => app.window.location.hash === "");
      await sleep(300);
      assert.equal(sentToken(app.sink), false);
      assert.equal(containsToken(app.window.localStorage.getItem("youtube-keep:sync") || ""), false);
      assert.equal(containsToken(app.window.location.href), false);
    } finally {
      app.window.close();
    }
  });
}
