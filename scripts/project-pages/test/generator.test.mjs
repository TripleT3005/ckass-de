import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkRobots, checkSite, checkSiteIcons, checkSitemap } from "../check.mjs";
import { checkImage, generateProject } from "../generate.mjs";
import { decodeEntities, renderHtml, stripTags } from "../html.mjs";
import { parseBlocks, renderBlocks, renderInline } from "../markdown.mjs";
import { acceptLanguagePattern, SITE, SITE_NAME, SOCIAL_LINKS, ZOOM_SCRIPT } from "../page.mjs";
import { codeBlockLines, findSkippedLines, githubSlug, headingIds } from "../readme.mjs";
import { buildRobots, buildSitemap } from "../sitemap.mjs";
import {
  homeAbout,
  homeDescription,
  homeEntries,
  loadProjects,
  readIndex,
  renderHome,
  renderLegal,
  SITE_ICONS,
  updateHtaccess,
  updateIndex,
} from "../sync.mjs";

// Helpers

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

const SITE_PATTERN = escapeRegExp(SITE);
const SITE_NAME_PATTERN = escapeRegExp(SITE_NAME);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>');

function memorySource(files) {
  const tree = new Map();
  for (const file of Object.keys(files)) {
    const parts = file.split("/");
    for (let i = 1; i < parts.length; i++) tree.set(parts.slice(0, i).join("/"), "tree");
    tree.set(file, "blob");
  }
  return {
    commit: null,
    tree,
    read: (file) => {
      if (!(file in files)) throw new Error(`missing ${file}`);
      return Buffer.isBuffer(files[file]) ? files[file] : Buffer.from(files[file]);
    },
  };
}

const PROJECT = { repo: "owner/demo", slug: "demo", branch: "main", download: true, changelog: "app/CHANGELOG.md" };

const README = `# <img src="assets/logo.svg" alt="" width="40" align="center"> Demo

<!-- web:skip -->
[English](#english) · [Deutsch](#deutsch)
<!-- /web:skip -->

## English

Demo is a tool. It does things.

<p>
  <img src="assets/a.png" alt="A" width="49%">
  <img src="assets/b.png" alt="B" width="49%">
</p>

### Firmware
See [Firmware](#firmware), [Deutsch](#deutsch), [changelog](app/CHANGELOG.md), [docs](docs), [releases](../../releases), [issues](../../issues) and [Building](#building).

<!-- web:skip -->

### Building
#### Firmware
Build it.

<!-- /web:skip -->

### License
[MIT](LICENSE)

## Deutsch

Demo ist ein Werkzeug.

### Firmware
Siehe [Firmware](#firmware-2) und [Bauen](#bauen).

<!-- web:skip -->

### Bauen
#### Firmware
Bauen.

<!-- /web:skip -->
`;

function demoFiles(readme = README) {
  return {
    "README.md": readme,
    "assets/logo.svg": SVG,
    "assets/a.png": PNG,
    "assets/b.png": PNG,
    "app/CHANGELOG.md": "# Changelog",
    "docs/protocol.md": "# Protocol",
    LICENSE: "MIT",
  };
}

// Skip markers

test("skip markers remove the marked lines including the markers", () => {
  const lines = ["a", "<!-- web:skip -->", "b", "<!-- /web:skip -->", "c"];
  assert.deepEqual([...findSkippedLines(lines)].sort(), [1, 2, 3]);
});

test("an unclosed skip marker is an error", () => {
  assert.throws(() => findSkippedLines(["a", "<!-- web:skip -->", "b"]), /never closed/);
});

test("a stray or nested skip marker is an error", () => {
  assert.throws(() => findSkippedLines(["<!-- /web:skip -->"]), /without matching/);
  assert.throws(() => findSkippedLines(["<!-- web:skip -->", "<!-- web:skip -->", "<!-- /web:skip -->"]), /nested/);
});

test("skip markers inside code blocks are ignored", () => {
  assert.deepEqual([...findSkippedLines(["```", "<!-- web:skip -->", "```"])], []);
});

test("code blocks end only at a matching fence and run to the end when left open", () => {
  const lines = ["text", "````md", "```", "~~~", "````", "# Heading", "~~~", "# in code"];
  assert.deepEqual([...codeBlockLines(lines)], [1, 2, 3, 4, 6, 7]);
  assert.deepEqual([...headingIds(lines)], [[5, "heading"]]);
});

test("a line with backticks in the info string is text for the anchors and the renderer alike", () => {
  const lines = ["```npm ci``` installs it", "", "## Usage", "<!-- web:skip -->", "hidden", "<!-- /web:skip -->"];
  assert.deepEqual([...codeBlockLines(lines)], []);
  assert.deepEqual([...headingIds(lines)], [[2, "usage"]]);
  assert.deepEqual([...findSkippedLines(lines)].sort(), [3, 4, 5]);
  assert.deepEqual(
    parseBlocks(lines.slice(0, 3)).map((b) => b.type),
    ["paragraph", "heading"],
  );
});

// Heading anchors

test("anchors follow GitHub and number duplicates across the whole README", () => {
  const ids = headingIds([
    "# Firmware",
    "## How it works",
    "```",
    "# Firmware",
    "```",
    "## Firmware",
    "### Firmware",
    "## Installer-Parameter",
    "## Über `code`!",
  ]);
  assert.deepEqual([...ids.values()], ["firmware", "how-it-works", "firmware-1", "firmware-2", "installer-parameter", "über-code"]);
  assert.equal(githubSlug(" FlexPad"), "-flexpad");
});

// Markdown

test("renders lists, nested lists, tables and code", () => {
  const md = "1. One\n2. Two:\n   - **A**: a\n   - B\n\n| A | B |\n|---|---|\n| `x\\|y` | *z* |\n\n```\n<b>\n```";
  const html = renderBlocks(parseBlocks(md.split("\n")), { link: () => null, image: () => null, warn: () => {}, headingId: () => null });
  assert.match(html, /<ol>\n<li>One<\/li>\n<li>Two:\n<ul>\n<li><strong>A<\/strong>: a<\/li>\n<li>B<\/li>\n<\/ul><\/li>\n<\/ol>/);
  assert.match(html, /<td><code>x\|y<\/code><\/td><td><em>z<\/em><\/td>/);
  assert.match(html, /<pre><code>&lt;b&gt;<\/code><\/pre>/);
});

test("raw HTML is limited to p, img and br", () => {
  const warnings = [];
  const ctx = { image: (src) => src, warn: (w) => warnings.push(w) };
  const html = renderHtml(
    '<p onclick="x"><img src="a.png" onerror="alert(1)" alt="x" width="49%" style="x"><script>alert(1)</script><a href="javascript:x">y</a></p>',
    ctx,
  );
  assert.equal(
    html,
    '<p><img src="a.png" alt="x" width="49%" loading="lazy" decoding="async">&lt;script&gt;alert(1)&lt;/script&gt;&lt;a href=&quot;javascript:x&quot;&gt;y&lt;/a&gt;</p>',
  );
  assert.equal(warnings.length, 4);
});

test("stripTags leaves no tag openers behind", () => {
  assert.equal(stripTags("<b>A</b> &amp; <i>B</i>"), "A & B");
  assert.equal(stripTags("<<b>script>x<scr<i>ipt"), "script>xipt");
  assert.equal(stripTags("a <script"), "a ");
  assert.equal(stripTags("x &lt;b&gt;"), "x <b>");
});

test("unsafe link schemes are dropped", () => {
  const ctx = { link: (url) => (/^https?:/i.test(url) ? { href: url } : null), image: () => null, warn: () => {} };
  assert.equal(renderInline("[x](javascript:alert(1)) [y](https://a.b)", ctx), 'x <a href="https://a.b">y</a>');
});

// Project pages

test("generates one page per language with rewritten links and skipped sections removed", () => {
  const { files, title, logo } = generateProject(PROJECT, memorySource(demoFiles()));
  assert.equal(title, "Demo");
  assert.equal(logo, "assets/logo.svg");
  assert.deepEqual([...files.keys()].sort(), [".htaccess", "assets/a.png", "assets/b.png", "assets/logo.svg", "de/index.html", "en/index.html", "index.html"]);
  const en = files.get("en/index.html");
  const de = files.get("de/index.html");
  for (const html of [en, de]) {
    assert.doesNotMatch(
      html.replace(ZOOM_SCRIPT, ""),
      /Build it|Bauen\.|id="building"|id="bauen"|id="firmware-1"|id="firmware-3"|<script(?! type="application\/ld\+json")/,
    );
    assert.match(html, /href="https:\/\/github.com\/owner\/demo\/releases\/latest"[^>]*>Download</);
    assert.match(html, /href="https:\/\/github.com\/owner\/demo\/blob\/main\/app\/CHANGELOG.md"[^>]*>Changelog</);
    assert.match(html, new RegExp(`<link rel="alternate" hreflang="de" href="${SITE_PATTERN}/demo/de/">`));
    assert.match(html, /<img src="..\/assets\/logo.svg" alt="" width="64" height="64">/);
  }
  assert.ok(en.includes(ZOOM_SCRIPT));
  assert.ok(!de.includes(ZOOM_SCRIPT));
  assert.match(en, /<html lang="en">/);
  assert.match(en, /<section id="english">/);
  assert.doesNotMatch(en, /Demo ist ein Werkzeug|<h2/);
  assert.match(en, /<h3 id="firmware">Firmware<\/h3>/);
  assert.match(en, /href="#firmware"/);
  assert.match(en, /href="..\/de\/#deutsch"/);
  assert.match(en, /href="https:\/\/github.com\/owner\/demo\/blob\/main\/README.md#building"/);
  assert.match(en, /href="https:\/\/github.com\/owner\/demo\/blob\/main\/app\/CHANGELOG.md"/);
  assert.match(en, /href="https:\/\/github.com\/owner\/demo\/tree\/main\/docs"/);
  assert.match(en, /href="https:\/\/github.com\/owner\/demo\/releases"/);
  assert.match(en, /href="https:\/\/github.com\/owner\/demo\/issues"/);
  assert.match(en, /href="https:\/\/github.com\/owner\/demo\/blob\/main\/LICENSE"/);
  assert.match(en, /<img src="..\/assets\/a.png" alt="A" width="49%"/);
  assert.match(en, /<a href="..\/en\/" hreflang="en" lang="en" aria-current="page"/);
  assert.match(en, /<a href="..\/de\/" hreflang="de" lang="de" aria-label="Deutsch"/);
  assert.match(de, /<html lang="de">/);
  assert.match(de, /<section id="deutsch">/);
  assert.match(de, /<h3 id="firmware-2">Firmware<\/h3>/);
  assert.match(de, /href="#firmware-2"/);
  assert.match(de, />Quellcode</);
  assert.match(de, /href="https:\/\/github.com\/owner\/demo\/blob\/main\/README.md#bauen"/);
  assert.doesNotMatch(de, /Demo is a tool/);
  const fallback = files.get("index.html");
  assert.match(fallback, new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/demo/en/">`));
  assert.match(fallback, /<a href="de\/" hreflang="de"/);
  assert.match(fallback, /<img src="assets\/a.png"/);
  assert.match(files.get(".htaccess"), /RewriteRule \^\(index\\.html\)\?\$ \/demo\/de\/ \[R=302,L,E=LANGUAGE_REDIRECT:1\]/);
  assert.match(en, new RegExp(`<footer><a href="/en/">${SITE_NAME_PATTERN}</a>`));
  assert.match(de, new RegExp(`<footer><a href="/de/">${SITE_NAME_PATTERN}</a>`));
});

test("a README with one language becomes a single page", () => {
  const readme = "# Demo\n\n## English\n\nDemo is a tool.\n\n### Usage\nSee [usage](#usage).\n";
  const { files } = generateProject(PROJECT, memorySource({ ...demoFiles(), "README.md": readme }));
  assert.deepEqual([...files.keys()], ["index.html"]);
  assert.match(files.get("index.html"), /<h2 id="english">English<\/h2>/);
  assert.doesNotMatch(files.get("index.html"), /class="switch"|<script(?! type="application\/ld\+json")/);
});

function structuredData(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g)].map((m) => JSON.parse(m[1]));
}

test("project pages describe the project as free software with breadcrumbs", () => {
  const { files } = generateProject(PROJECT, memorySource(demoFiles()));
  const [data] = structuredData(files.get("de/index.html"));
  const [app, breadcrumbs] = data["@graph"];
  assert.equal(app["@type"], "SoftwareApplication");
  assert.equal(app.name, "Demo");
  assert.equal(app.description, "Demo ist ein Werkzeug.");
  assert.equal(app.url, `${SITE}/demo/de/`);
  assert.equal(app.inLanguage, "de");
  assert.equal(app.downloadUrl, "https://github.com/owner/demo/releases/latest");
  assert.equal(app.sameAs, "https://github.com/owner/demo");
  assert.deepEqual(app.offers, { "@type": "Offer", price: "0", priceCurrency: "EUR" });
  assert.deepEqual(
    breadcrumbs.itemListElement.map((i) => i.item),
    [`${SITE}/de/`, `${SITE}/demo/de/`],
  );
  const single = generateProject({ ...PROJECT, download: false }, memorySource({ ...demoFiles(), "README.md": "# Demo\n\nDemo is a tool.\n" })).files.get(
    "index.html",
  );
  const [singleApp, singleCrumbs] = structuredData(single)[0]["@graph"];
  assert.equal(singleApp.downloadUrl, undefined);
  assert.equal(singleCrumbs.itemListElement[0].item, `${SITE}/`);
});

test("an SVG logo is announced as SVG icon whatever the case of its extension", () => {
  const readme = README.replace("assets/logo.svg", "assets/Logo.SVG");
  const { files } = generateProject(PROJECT, memorySource({ ...demoFiles(readme), "assets/Logo.SVG": SVG }));
  assert.match(files.get("en/index.html"), /<link rel="icon" href="..\/assets\/Logo.SVG" type="image\/svg\+xml">/);
});

test("structured data cannot close its script element", () => {
  const readme = "# Demo </script><script>alert(1)</script>\n\nDemo is a tool.\n";
  const html = generateProject(PROJECT, memorySource({ ...demoFiles(), "README.md": readme })).files.get("index.html");
  const block = /<script type="application\/ld\+json">[\s\S]*?<\/script>/.exec(html)[0];
  assert.doesNotMatch(block.slice(1, -"</script>".length), /</);
});

test("the redirect picks the first supported browser language", () => {
  const pattern = new RegExp(acceptLanguagePattern("de", ["en", "de"]), "i");
  const cases = {
    "de-DE,de;q=0.9,en;q=0.8": true,
    de: true,
    "DE-AT": true,
    "fr-FR,fr;q=0.9,de;q=0.8,en;q=0.7": true,
    "en-US,en;q=0.9,de;q=0.8": false,
    "en-GB,de": false,
    "fr-FR,it": false,
    dense: false,
    "": false,
    " , fr , de": true,
    "fr, en, de": false,
    " en,de": false,
  };
  for (const [header, german] of Object.entries(cases)) assert.equal(pattern.test(header), german, header);
});

test("the redirect handles a long header with many empty entries quickly", () => {
  const empty = Array(2000).fill("   ").join(",");
  const script = 'const pattern = new RegExp(process.argv[1], "i"); process.stdout.write(process.argv.slice(2).map((h) => pattern.test(h)).join());';
  const run = spawnSync(process.execPath, ["-e", script, acceptLanguagePattern("de", ["en", "de"]), `${empty},xde`, `${empty},de`], {
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(run.error, undefined, "matching took longer than 5 seconds");
  assert.equal(run.stdout, "false,true");
});

test("the link check finds missing anchors and active content", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pages-"));
  const { files } = generateProject(PROJECT, memorySource(demoFiles()));
  for (const [file, data] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, "demo", file)), { recursive: true });
    fs.writeFileSync(path.join(dir, "demo", file), data);
  }
  for (const page of ["en", "de", "imprint/en", "imprint/de", "privacy/en", "privacy/de"]) {
    fs.mkdirSync(path.join(dir, page), { recursive: true });
    fs.writeFileSync(path.join(dir, page, "index.html"), "<p>page</p>");
  }
  fs.writeFileSync(path.join(dir, "index.html"), '<a href="/demo/de/#firmware-2">x</a>');
  assert.deepEqual(checkSite(dir).problems, []);
  fs.writeFileSync(path.join(dir, "index.html"), '<a href="/demo/en/#firmware-2">x</a>');
  assert.match(checkSite(dir).problems.join(), /missing anchor/);
  fs.writeFileSync(path.join(dir, "demo", "de", "index.html"), files.get("de/index.html").replace("</main>", "<script>alert(1)</script></main>"));
  assert.match(checkSite(dir).problems.join(), /active content/);
  fs.writeFileSync(
    path.join(dir, "demo", "de", "index.html"),
    files.get("de/index.html").replace("</head>", '<script type="application/ld+json">{oops</script></head>'),
  );
  assert.match(checkSite(dir).problems.join(), /invalid structured data/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("broken links and missing images stop the generator", () => {
  const readme = "# Demo\n\n## English\n\nText [x](missing.md) [y](#nowhere) ![z](assets/none.png)\n";
  assert.throws(
    () => generateProject(PROJECT, memorySource({ ...demoFiles(), "README.md": readme })),
    (error) => {
      assert.equal(error.problems.length, 3);
      return true;
    },
  );
});

test("images must be safe files of the declared type", () => {
  assert.equal(checkImage("a.png", PNG), null);
  assert.match(checkImage("a.png", SVG), /does not match/);
  assert.match(checkImage("a.svg", Buffer.from('<svg onload="x"></svg>')), /scripts/);
  assert.equal(checkImage("a.svg", Buffer.from(`<?xml version="1.0"?>\n<!-- a --> <!-- b -->\n${SVG}`)), null);
  assert.match(checkImage("a.svg", Buffer.from("<!-- a <svg>")), /does not match/);
  assert.match(checkImage("a.svg", Buffer.from(`<!--${"<!--".repeat(100000)}`)), /does not match/);
  assert.match(checkImage("a.svg", Buffer.from('<svg><image href="https://x/y.png"/></svg>')), /external/);
  assert.match(checkImage("a.exe", PNG), /unsupported/);
});

test("SVG references to a fragment in the same file pass, quoted or not", () => {
  const svg = (body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}</svg>`);
  const fragments = [
    '<use href="#a"/>',
    "<use xlink:href='#a'/>",
    '<use href = "#a"/>',
    "<rect fill=\"url('#g')\"/>",
    "<rect style='fill:url(\"#g\")'/>",
    '<rect fill="url(#g)"/>',
    "<rect fill=\"url( '#g' )\"/>",
  ];
  for (const body of fragments) assert.equal(checkImage("a.svg", svg(body)), null, body);
  const external = [
    '<image href="https://x/y.png"/>',
    "<image xlink:href='data:image/png;base64,AA'/>",
    '<use href="other.svg#a"/>',
    '<use href=" #a"/>',
    "<use href = x.svg/>",
    "<rect fill=\"url('https://x/y.png')\"/>",
    '<rect fill="url(x.svg#g)"/>',
    '<rect fill="url( x.svg)"/>',
    '<rect fill="url(&quot;#g&quot;)"/>',
  ];
  for (const body of external) assert.match(checkImage("a.svg", svg(body)) ?? "", /external references/, body);
});

test("project list on the home page links to the page in the same language", () => {
  const html = "<ul>\n    <li>old</li>\n    <!-- generated:projects -->\n    <li>stale</li>\n    <!-- /generated:projects -->\n</ul>";
  const results = [
    { project: { slug: "demo" }, title: "Demo", logo: "assets/logo.svg", languages: ["en", "de"] },
    { project: { slug: "solo" }, title: "Solo", logo: null, languages: ["en"] },
  ];
  assert.equal(
    updateIndex(html, results, "de"),
    '<ul>\n    <li>old</li>\n    <!-- generated:projects -->\n    <li><a href="/demo/de/"><img src="/demo/assets/logo.svg" alt="" width="20" height="20">Demo</a></li>\n    <li><a href="/solo/">Solo</a></li>\n    <!-- /generated:projects -->\n</ul>',
  );
});

test("building single projects keeps the other projects on the home page", () => {
  const html = "<ul>\n    <!-- generated:projects -->\n    <!-- /generated:projects -->\n</ul>";
  const projects = [{ slug: "demo" }, { slug: "solo" }, { slug: "plain" }, { slug: "new" }];
  const written = [
    { project: projects[0], title: "Demo & Co", logo: "assets/logo one.svg", languages: ["en", "de"] },
    { project: projects[1], title: "Solo", logo: null, languages: ["de"] },
    { project: projects[2], title: "Plain", logo: null, languages: [] },
  ];
  const homes = { en: updateIndex(html, written, "en"), de: updateIndex(html, written, "de") };
  const rebuilt = { project: projects[1], title: "Solo 2", logo: "icon.png", languages: ["en"] };
  const entries = homeEntries(projects, [rebuilt], readIndex(homes));
  assert.deepEqual(
    entries.map((e) => e.project.slug),
    ["demo", "solo", "plain"],
  );
  assert.equal(entries[1], rebuilt);
  for (const lang of ["en", "de"]) {
    assert.equal(updateIndex(html, entries, lang), updateIndex(html, [written[0], rebuilt, written[2]], lang));
  }
  assert.equal(homeDescription(entries, "en"), "Open-source projects by TripleT3005: Demo & Co, Solo 2 and Plain.");
});

test("home pages get the language, flags and alternates", () => {
  const template =
    '<html lang="{{lang}}">\n<head>{{head}}\n<style>{{switchStyle}}</style></head>\n<body>\n{{switch}}\n<ul>\n<!-- generated:projects -->\n<!-- /generated:projects -->\n</ul>';
  const results = [{ project: { slug: "demo" }, title: "Demo", logo: null, languages: ["en", "de"] }];
  const de = renderHome(template, results, "de", "/de/");
  assert.match(de, /<html lang="de">/);
  assert.match(de, new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/de/">`));
  assert.match(de, new RegExp(`<meta property="og:url" content="${SITE_PATTERN}/de/">`));
  assert.match(de, new RegExp(`<meta property="og:site_name" content="${SITE_NAME_PATTERN}">`));
  assert.match(de, /<meta property="og:locale" content="de_DE">/);
  const [website, author, profile] = structuredData(de)[0]["@graph"];
  assert.equal(website["@type"], "WebSite");
  assert.equal(website.inLanguage, "de");
  assert.deepEqual(author.sameAs, [SOCIAL_LINKS.github, SOCIAL_LINKS.twitch]);
  assert.equal(profile.url, `${SITE}/de/`);
  assert.match(de, new RegExp(`<link rel="alternate" hreflang="en" href="${SITE_PATTERN}/en/">`));
  assert.match(de, /\.switch a\[aria-current="page"\]/);
  assert.match(de, /\n<nav class="switch" aria-label="Language \/ Sprache">\n {2}<a href="\/en\/" hreflang="en"/);
  assert.match(de, /<a href="\/de\/" hreflang="de" lang="de" aria-current="page"/);
  assert.match(de, /<li><a href="\/demo\/de\/">Demo<\/a><\/li>/);
  assert.doesNotMatch(de, /\{\{/);
  assert.match(renderHome(template, results, "en", "/en/"), new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/en/">`));
});

test("the home page links the social profiles from one place", () => {
  const template = fs.readFileSync(new URL("../../../templates/home.html", import.meta.url), "utf8");
  const html = renderHome(template, [], "en", "/en/");
  for (const link of Object.values(SOCIAL_LINKS)) {
    assert.ok(!template.includes(link), `templates/home.html contains ${link} instead of a placeholder`);
    assert.match(html, new RegExp(`<a href="${escapeRegExp(link)}" target="_blank"`));
  }
  assert.doesNotMatch(html, /\{\{/);
});

test("the home about text follows the page language", () => {
  assert.match(homeAbout("de"), /^Hi, ich bin Christoph Kaß, online TripleT3005\..* erreichst du mich auf Discord\.$/);
  assert.match(homeAbout("en"), /^Hi, I'm Christoph Kaß, known online as TripleT3005\..* Discord is the quickest way to reach me\.$/);
  assert.doesNotMatch(homeAbout("de"), /<a /);
  assert.equal(homeAbout("fr"), homeAbout("en"));
});

test("the home description lists the projects in the page language", () => {
  const results = ["A", "B", "C"].map((title) => ({ title }));
  assert.equal(homeDescription(results, "en"), "Open-source projects by TripleT3005: A, B and C.");
  assert.equal(homeDescription(results.slice(0, 1), "de"), "Open-Source-Projekte von TripleT3005: A.");
  assert.equal(homeDescription([], "en"), "Open-source projects by TripleT3005.");
});

test("project pages point to themselves as canonical and carry Open Graph tags", () => {
  const { files } = generateProject(PROJECT, memorySource(demoFiles()));
  assert.match(files.get("en/index.html"), new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/demo/en/">`));
  assert.match(files.get("de/index.html"), new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/demo/de/">`));
  assert.match(files.get("de/index.html"), /<meta property="og:title" content="Demo">/);
  assert.match(files.get("de/index.html"), /<meta property="og:description" content="Demo · Demo ist ein Werkzeug\.">/);
  const single = generateProject(PROJECT, memorySource({ ...demoFiles(), "README.md": "# Demo\n\nDemo is a tool.\n" })).files.get("index.html");
  assert.match(single, new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/demo/">`));
});

test("the sitemap lists indexable pages under their canonical address only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sitemap-"));
  const page = (file, head) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), `<head>${head}</head>`);
  };
  page("index.html", `<link rel="canonical" href="${SITE}/en/">`);
  page("en/index.html", `<link rel="canonical" href="${SITE}/en/">`);
  page("demo/de/index.html", `<link rel="canonical" href="${SITE}/demo/de/">`);
  page("solo/index.html", "");
  page("404.html", '<meta name="robots" content="noindex, nofollow">');
  assert.equal(
    buildSitemap(dir),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${SITE}/demo/de/</loc></url>\n  <url><loc>${SITE}/en/</loc></url>\n  <url><loc>${SITE}/solo/</loc></url>\n</urlset>\n`,
  );
  assert.deepEqual(checkSitemap(dir), ["sitemap.xml is missing"]);
  fs.writeFileSync(path.join(dir, "sitemap.xml"), buildSitemap(dir));
  assert.deepEqual(checkSitemap(dir), []);
  page("new/index.html", "");
  assert.match(checkSitemap(dir).join(), /out of date/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("robots.txt points to the sitemap at the site address and must be up to date", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "robots-"));
  assert.equal(buildRobots(), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
  assert.deepEqual(checkRobots(dir), ["robots.txt is missing"]);
  fs.writeFileSync(path.join(dir, "robots.txt"), buildRobots());
  assert.deepEqual(checkRobots(dir), []);
  fs.writeFileSync(path.join(dir, "robots.txt"), "Sitemap: https://old.example/sitemap.xml\n");
  assert.match(checkRobots(dir).join(), /out of date/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the site address comes from the homepage field in package.json", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  assert.equal(SITE, new URL(manifest.homepage).origin);
  assert.equal(SITE_NAME, new URL(manifest.homepage).host);
});

test("legal pages fill in the contact block in the page language and stay out of search results", () => {
  const templates = {
    contact: "<p>Name<br>{{country}}</p>\n<p>{{email}}: x</p>\n",
    "imprint.de": "<h2>Angaben</h2>\n{{contact}}\n",
    "imprint.en": "<h2>Information</h2>\n{{contact}}\n",
  };
  const de = renderLegal(templates, "imprint", "de", "/imprint/de/");
  assert.match(de, /<html lang="de">/);
  assert.match(de, /<title>Impressum · ckass<\/title>/);
  assert.match(de, /<meta name="robots" content="noindex">/);
  assert.match(de, new RegExp(`<link rel="canonical" href="${SITE_PATTERN}/imprint/de/">`));
  assert.match(de, /<p>Name<br>Deutschland<\/p>\n<p>E-Mail: x<\/p>/);
  assert.match(de, /<a href="\/imprint\/en\/" hreflang="en"/);
  assert.match(
    de,
    new RegExp(`<footer><a href="/de/">${SITE_NAME_PATTERN}</a> · <a href="/imprint/de/">Impressum</a> · <a href="/privacy/de/">Datenschutz</a></footer>`),
  );
  assert.match(renderLegal(templates, "imprint", "en", "/imprint/en/"), /<p>Name<br>Germany<\/p>\n<p>Email: x<\/p>/);
  assert.doesNotMatch(de, /\{\{/);
  assert.throws(() => renderLegal(templates, "privacy", "de", "/privacy/de/"), /privacy\.de\.html is missing/);
});

test("email addresses on legal pages are written as character references", () => {
  const templates = { contact: '<p>{{country}} {{email}}: <a href="mailto:a.b@example.org">a.b@example.org</a></p>', "imprint.de": "{{contact}}" };
  const html = renderLegal(templates, "imprint", "de", "/imprint/de/");
  assert.doesNotMatch(html, /a\.b@example\.org|mailto:/);
  const href = /<a href="([^"]*)">([^<]*)<\/a><\/p>/.exec(html);
  assert.equal(decodeEntities(href[1]), "mailto:a.b@example.org");
  assert.equal(decodeEntities(href[2]), "a.b@example.org");
});

test("every page links to the legal pages in its own language", () => {
  const template =
    '<html lang="{{lang}}">\n<head>{{head}}</head>\n<body>\n{{switch}}\n<ul>\n<!-- generated:projects -->\n<!-- /generated:projects -->\n</ul>\n<footer>{{legal}}</footer>';
  assert.match(
    renderHome(template, [], "de", "/de/"),
    /<footer><a href="\/imprint\/de\/">Impressum<\/a> · <a href="\/privacy\/de\/">Datenschutz<\/a><\/footer>/,
  );
  assert.match(
    renderHome(template, [], "en", "/en/"),
    /<footer><a href="\/imprint\/en\/">Legal notice<\/a> · <a href="\/privacy\/en\/">Privacy<\/a><\/footer>/,
  );
  const { files } = generateProject(PROJECT, memorySource(demoFiles()));
  assert.match(files.get("de/index.html"), /<a href="\/imprint\/de\/">Impressum<\/a> · <a href="\/privacy\/de\/">Datenschutz<\/a><\/footer>/);
  const single = generateProject(PROJECT, memorySource({ ...demoFiles(), "README.md": "# Demo\n\nDemo is a tool.\n" })).files.get("index.html");
  assert.match(single, /<a href="\/imprint\/en\/">Legal notice<\/a>/);
});

test("legal page slugs cannot be used by projects", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "projects-")), "projects.json");
  fs.writeFileSync(file, JSON.stringify([{ repo: "owner/x", slug: "privacy", branch: "main" }]));
  assert.throws(() => loadProjects(file), /reserved for a legal page/);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("the root .htaccess keeps its own lines and gets one redirect block", () => {
  const base = "ErrorDocument 404 /404.html\nOptions -Indexes\n";
  const once = updateHtaccess(base);
  assert.ok(once.startsWith(base));
  assert.match(once, /RewriteRule \^\(index\\.html\)\?\$ \/de\/ \[R=302,L,E=LANGUAGE_REDIRECT:1\]/);
  assert.equal(updateHtaccess(once), once);
  assert.equal(updateHtaccess(once.replace("/de/ [R", "/old/ [R")), once);
});

test("project pages use assets/icons/icon-256.png as preview image when the repository has it", () => {
  const without = generateProject(PROJECT, memorySource(demoFiles())).files.get("en/index.html");
  assert.doesNotMatch(without, /og:image/);
  const { files } = generateProject(PROJECT, memorySource({ ...demoFiles(), "assets/icons/icon-256.png": PNG }));
  assert.ok(files.get("assets/icons/icon-256.png").equals(PNG));
  const page = files.get("de/index.html");
  assert.match(page, new RegExp(`<meta property="og:image" content="${SITE_PATTERN}/demo/assets/icons/icon-256\\.png">`));
  assert.match(page, /<meta property="og:image:width" content="256">/);
  assert.equal(structuredData(page)[0]["@graph"][0].image, `${SITE}/demo/assets/icons/icon-256.png`);
});

test("the site icons in public must match assets/icons", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "icons-"));
  const icons = path.join(dir, "icons");
  const site = path.join(dir, "public");
  fs.mkdirSync(icons);
  fs.mkdirSync(site);
  for (const [source, target] of SITE_ICONS) {
    fs.writeFileSync(path.join(icons, source), source);
    fs.writeFileSync(path.join(site, target), source);
  }
  assert.deepEqual(checkSiteIcons(site, icons), []);
  fs.writeFileSync(path.join(site, "favicon.svg"), "old");
  assert.match(checkSiteIcons(site, icons).join(), /favicon.svg does not match assets\/icons\/icon.svg/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Contrast

function luminance(hex) {
  const [r, g, b] = hex.match(/[0-9a-f]{2}/gi).map((pair) => {
    const value = Number.parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

function palettes(html) {
  const colors = (block) => Object.fromEntries([...block.matchAll(/--([a-z]+):(#[0-9A-Fa-f]{6})/g)].map(([, name, value]) => [name, value]));
  return {
    light: colors(/:root\{([^}]*)\}/.exec(html)[1]),
    dark: colors(/prefers-color-scheme:dark\)\{:root\{([^}]*)\}/.exec(html)[1]),
  };
}

test("text colors reach a contrast of at least 4.5:1 in light and dark mode", () => {
  const pages = {
    "generated pages": renderLegal({ contact: "", "imprint.en": "<p>x</p>" }, "imprint", "en", "/imprint/en/"),
    "templates/home.html": fs.readFileSync(new URL("../../../templates/home.html", import.meta.url), "utf8"),
    "public/404.html": fs.readFileSync(new URL("../../../public/404.html", import.meta.url), "utf8"),
  };
  for (const [page, html] of Object.entries(pages)) {
    for (const [mode, colors] of Object.entries(palettes(html))) {
      for (const background of ["bg", "code"].filter((name) => colors[name])) {
        for (const text of ["ink", "muted", "accent"].filter((name) => colors[name])) {
          const ratio = contrast(colors[text], colors[background]);
          assert.ok(ratio >= 4.5, `${page}, ${mode} mode: --${text} on --${background} has ${ratio.toFixed(2)}:1`);
        }
      }
    }
  }
});
