"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const TOKEN = "ghp_placeholderplaceholderplaceholder";
const CONFIG_GIST_ID = "config-gist-id";
const NOTE_TEXT = "fixture-note-text";
const LINK_NOTE = "fixture-video-note";
const CLIP_BYTES = "fixture-voice-clip-bytes";

function readShippedConfig() {
  const text = fs.readFileSync(path.join(ROOT, "config.json"), "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(text);
}

function jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

/** In-memory Gist API: reads need no token (as on GitHub), writes do. */
function createGistApi(config) {
  const gists = new Map();
  let created = 0;

  async function fetch(url, init = {}) {
    const method = init.method || "GET";
    if (url === "config.json") return jsonResponse(200, config);
    const target = new URL(url);
    const match = target.pathname.match(/^\/gists\/([^/]+)$/);
    if (match && method === "GET") {
      const gist = gists.get(decodeURIComponent(match[1]));
      return gist ? jsonResponse(200, gist) : jsonResponse(404, { message: "Not Found" });
    }
    const auth = (init.headers && init.headers.Authorization) || "";
    if (!/^Bearer \S+/.test(auth)) return jsonResponse(401, { message: "Requires authentication" });
    let id;
    if (match && method === "PATCH") {
      id = decodeURIComponent(match[1]);
      if (!gists.has(id)) return jsonResponse(404, { message: "Not Found" });
    } else if (target.pathname === "/gists" && method === "POST") {
      id = "created-" + ++created;
    } else {
      return jsonResponse(404, { message: "Not Found" });
    }
    const body = JSON.parse(init.body || "{}");
    const files = Object.assign({}, gists.has(id) ? gists.get(id).files : {});
    for (const [name, file] of Object.entries(body.files || {})) {
      if (file == null) delete files[name];
      else files[name] = { filename: name, content: String(file.content || "") };
    }
    const gist = { id, public: body.public === true, files };
    gists.set(id, gist);
    return jsonResponse(method === "POST" ? 201 : 200, gist);
  }

  // An existing gist under the config id, so a PATCH to it would succeed.
  gists.set(CONFIG_GIST_ID, { id: CONFIG_GIST_ID, public: false, files: {} });
  return { fetch, gists };
}

function element() {
  return {
    hidden: false,
    value: "",
    textContent: "",
    innerHTML: "",
    checked: false,
    href: "",
    dataset: {},
    style: {},
    options: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    removeChild() {},
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    select() {},
    click() {},
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getAttribute: () => null,
    contains: () => false,
  };
}

function bootApp(fetch, { hash = "" } = {}) {
  const elements = new Map();
  const storage = new Map();
  const context = {
    console,
    crypto,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    fetch,
    navigator: { userAgent: "node", clipboard: { writeText: () => Promise.resolve() } },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    document: {
      visibilityState: "visible",
      body: element(),
      documentElement: element(),
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, element());
        return elements.get(id);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: element,
    },
  };
  context.window = context;
  context.globalThis = context;
  context.location = { hash, origin: "https://example.test", pathname: "/", search: "" };
  context.history = { replaceState() {} };
  context.matchMedia = () => ({ matches: false, addEventListener() {} });
  context.addEventListener = () => {};
  vm.createContext(context);
  const source =
    fs.readFileSync(path.join(ROOT, "app.js"), "utf8") +
    "\nglobalThis.__app = { state, loadAppConfig, syncPush, isCloudReady, applyHashCredentials, deviceLink };\n";
  vm.runInContext(source, context, { filename: "app.js" });
  return context.__app;
}

function seedLibrary(state) {
  state.links = [
    {
      id: "link-1",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      videoId: "dQw4w9WgXcQ",
      title: "Saved video",
      note: LINK_NOTE,
      tags: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    },
  ];
  state.notes = [
    {
      id: "note-1",
      folderId: null,
      title: "Note",
      text: NOTE_TEXT,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      voices: [{ id: "clip1", ref: "clip1", name: "voice.webm", mime: "audio/webm", data: CLIP_BYTES }],
    },
  ];
}

test("shipped config.json does not name a sync gist", () => {
  assert.equal(readShippedConfig().gistId, undefined);
});

test("gist id from config.json is not used as the sync target", async () => {
  const api = createGistApi({ gistId: CONFIG_GIST_ID });
  const app = bootApp(api.fetch);
  await app.loadAppConfig();

  assert.equal(app.state.sync.gistId, "");
  app.state.sync.token = TOKEN;
  assert.equal(app.isCloudReady(), false);

  seedLibrary(app.state);
  await app.syncPush({ silent: true, skipStatus: true });

  assert.equal(app.state.sync.gistId, "created-1");
  const res = await api.fetch("https://api.github.com/gists/" + CONFIG_GIST_ID, {});
  const published = await res.text();
  for (const secret of [LINK_NOTE, NOTE_TEXT, CLIP_BYTES]) {
    assert.ok(!published.includes(secret), "config gist received " + secret);
  }
  const own = JSON.stringify(api.gists.get("created-1"));
  assert.ok(own.includes(NOTE_TEXT) && own.includes(CLIP_BYTES));
});

test("device link without a gist id does not fall back to config.json", async () => {
  const api = createGistApi({ gistId: CONFIG_GIST_ID });
  const app = bootApp(api.fetch, { hash: "#t=" + TOKEN });
  await app.loadAppConfig();

  assert.equal(app.applyHashCredentials(), true);
  assert.equal(app.state.sync.token, TOKEN);
  assert.equal(app.state.sync.gistId, "");
  assert.ok(!app.deviceLink().includes(CONFIG_GIST_ID));
});
