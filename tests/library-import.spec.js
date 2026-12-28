const { test, expect } = require("@playwright/test");

const STORAGE_KEY = "youtube-keep:v2";
const SYNC_KEY = "youtube-keep:sync";
const AUDIO = "data:audio/webm;codecs=opus;base64,GkXfo0AAAAAAAAA=";
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// Attribute breakout that records `label` in window.__markupRuns if the browser parses it as markup.
function markup(label) {
  return 'x"><img alt="" src="/missing/' + label + '.png" onerror="window.__markupRuns.push(\'' + label + "')\">";
}

async function openLibrary(page, { stored, gist } = {}) {
  await page.addInitScript(
    ({ stored, storageKey, syncKey, withSync }) => {
      if (!sessionStorage.getItem("seeded")) {
        if (stored) localStorage.setItem(storageKey, JSON.stringify(stored));
        if (withSync) {
          localStorage.setItem(
            syncKey,
            JSON.stringify({ token: "PLACEHOLDER_TOKEN", gistId: "placeholder-gist", auto: false })
          );
        }
        sessionStorage.setItem("seeded", "1");
      }
      window.__markupRuns = [];
    },
    { stored, storageKey: STORAGE_KEY, syncKey: SYNC_KEY, withSync: !!gist }
  );
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.includes("/sw.js")) {
      await route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    } else if (url.includes("api.github.com")) {
      const files = { "youtube-keep.json": { content: JSON.stringify(gist || {}) } };
      for (const clip of (gist && gist.voiceClips) || []) {
        files["clip_" + String(clip.id).replace(/[^a-zA-Z0-9_-]/g, "")] = { content: JSON.stringify(clip) };
      }
      await route.fulfill({
        status: route.request().method() === "GET" ? 200 : 403,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
        body: JSON.stringify({ files }),
      });
    } else if (url.startsWith("http://127.0.0.1:4173")) {
      await route.continue();
    } else {
      await route.abort();
    }
  });
  const pulled = gist && page.waitForResponse((r) => r.url().includes("api.github.com/gists/"));
  await page.goto("/");
  await pulled;
  await expect(page.locator("#page-title")).toHaveText("Все ссылки");
}

async function expectNoMarkupRuns(page) {
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__markupRuns)).toEqual([]);
}

async function openNote(page, title) {
  await page.locator("article.keep-card", { hasText: title }).getByRole("button", { name: "Редактировать" }).click();
  await expect(page.locator("#modal-note-store")).toBeVisible();
}

async function closeNote(page) {
  await page.locator("#modal-note-store .modal-head [data-close]").click();
}

async function showNotes(page) {
  await page.getByRole("button", { name: "Все заметки" }).click();
  await expect(page.locator("#page-title")).toHaveText("Все заметки");
}

test("import keeps link ids and category fields out of the page markup", async ({ page }) => {
  await openLibrary(page);
  const categoryId = markup("category-id");
  await page.setInputFiles("#import-file", {
    name: "library.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        links: [
          { id: markup("link-id"), url: "https://example.invalid/a", title: markup("title"), categoryId },
          { id: "kept-link", url: "https://example.invalid/b", title: "Kept", categoryId: "kept-cat", color: "sage" },
        ],
        categories: [
          { id: categoryId, name: "Odd folder", color: markup("category-color"), parentId: null },
          { id: "kept-cat", name: "Kept folder", color: "#1D4ED8", parentId: null },
          { id: "recoloured", name: "Recoloured", color: 'red;"><b>', parentId: null },
        ],
      })
    ),
  });
  await expect(page.locator("#toast")).toContainText("Данные импортированы");
  expect(await page.evaluate(() => state.links.map((l) => l.id))).toEqual(["kept-link"]);
  expect(await page.evaluate(() => state.categories.map((c) => [c.id, c.color]))).toEqual([
    ["kept-cat", "#1d4ed8"],
    ["recoloured", "#c2410c"],
  ]);
  await expectNoMarkupRuns(page);
});

test("merged backup keeps note ids and voice data out of the page markup", async ({ page }) => {
  await openLibrary(page);
  await page.setInputFiles("#import-full-file", {
    name: "full.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        notes: [
          { id: "voice-note", title: "Voice note", text: markup("note-text"), color: markup("note-color") },
          { id: markup("note-id"), title: "Id note", text: "plain" },
        ],
        links: [{ id: markup("merged-link-id"), url: "https://example.invalid/m", title: "Merged" }],
        voiceClips: [
          { id: "clip-ok", noteTitle: "Voice note", name: markup("voice-name"), data: AUDIO },
          { id: "clip-bad", noteTitle: "Voice note", data: markup("voice-data") },
          { id: "clip-html", noteTitle: "Voice note", data: "data:text/html;base64,PGI+" },
        ],
      })
    ),
  });
  await expect(page.locator("#toast")).toContainText("Объединено");
  await showNotes(page);
  await openNote(page, "Voice note");
  await expect(page.locator("#voice-player audio")).toHaveCount(1);
  await expect(page.locator("#voice-player audio")).toHaveAttribute("src", AUDIO);
  await expectNoMarkupRuns(page);
});

test("cloud pull keeps synced ids, colours, voice and file data out of the page markup", async ({ page }) => {
  const categoryId = markup("category-id");
  const gist = {
    version: 3,
    links: [{ id: markup("link-id"), url: "https://example.invalid/s", title: "Synced", categoryId }],
    categories: [{ id: categoryId, name: "Synced folder", color: markup("category-color"), parentId: null }],
    notes: [
      { id: "voice-note", title: "Voice note", text: "v", voices: [{ id: "clip-1", ref: "clip-1", data: "" }] },
      {
        id: "file-note",
        title: "File note",
        text: "attachment",
        files: [
          { id: "file-ok", name: "pixel.png", type: "image/png", data: PNG },
          { id: "file-bad", name: markup("file-name"), type: "image/png", data: markup("file-data") },
        ],
      },
      { id: markup("note-id"), title: "Id note", text: "plain" },
    ],
    voiceClips: [{ id: "clip-1", noteId: "voice-note", noteTitle: "Voice note", data: markup("voice-data") }],
  };
  await openLibrary(page, { gist });
  await expect.poll(() => page.evaluate(() => state.notes.map((n) => n.id).sort())).toEqual([
    "file-note",
    "voice-note",
  ]);
  expect(await page.evaluate(() => state.links.length)).toBe(0);
  await showNotes(page);
  await openNote(page, "File note");
  await expect(page.locator("#file-player img.file-img")).toHaveCount(1);
  await expect(page.locator("#file-player img.file-img")).toHaveAttribute("src", PNG);
  await closeNote(page);
  await openNote(page, "Voice note");
  await expectNoMarkupRuns(page);
});

test("records already in local storage render without running their markup", async ({ page }) => {
  const categoryId = markup("category-id");
  await openLibrary(page, {
    stored: {
      version: 2,
      links: [
        {
          id: markup("link-id"),
          url: "javascript:window.__markupRuns.push('link-url')",
          title: "Stored",
          categoryId,
        },
      ],
      categories: [
        { id: categoryId, name: "Stored folder", color: markup("category-color"), parentId: null },
        { id: "child", name: "Child", color: markup("child-color"), parentId: categoryId },
      ],
      notes: [
        { id: markup("note-id"), title: "Id note", text: "x" },
        { id: "voice-note", title: "Voice note", text: "v", voices: [{ id: "c1", data: markup("voice-data") }] },
      ],
    },
  });
  await expect(page.locator("a.card-link").first()).toHaveAttribute("href", "#");
  await page.locator("[data-category-id]").first().click();
  await showNotes(page);
  await page.locator("article.keep-card", { hasText: "Voice note" }).locator(".keep-card-head").click();
  await openNote(page, "Voice note");
  await expectNoMarkupRuns(page);
});
