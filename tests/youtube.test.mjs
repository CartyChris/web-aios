import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  parseYoutubeUrl, youtubeUrlFor, embedUrl, thumbUrl, watchUrl, searchUrlFor, lengthLabel, viewsLabel, videosFromHtml, videosFromData,
  channelHeadFromData, playabilityOf, decideEmbed, embedErrorMessage, cuesFromTranscript, readYtResult, cleanQuery, validVideoId,
  validChannelPath, STARTER_TOPICS,
} from "../.test-build/youtube.js";
import { embeddedJson } from "../.test-build/webread.js";

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const ID = "dQw4w9WgXcQ";

test("every YouTube address shape means the right native view", () => {
  assert.deepEqual(parseYoutubeUrl("https://youtube.com"), { kind: "home" });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/"), { kind: "home" });
  assert.deepEqual(parseYoutubeUrl("https://m.youtube.com/feed/trending"), { kind: "home" });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/results?search_query=lofi+beats"), { kind: "search", q: "lofi beats" });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/results?search_query="), { kind: "home" });
  for (const u of [`https://www.youtube.com/watch?v=${ID}`, `https://youtu.be/${ID}`, `https://youtu.be/${ID}?si=abc`, `https://www.youtube.com/shorts/${ID}`, `https://www.youtube.com/embed/${ID}`, `https://www.youtube-nocookie.com/embed/${ID}?x=1`, `https://www.youtube.com/live/${ID}`, `https://m.youtube.com/watch?v=${ID}&list=PLabcdefghij`]) {
    assert.deepEqual(parseYoutubeUrl(u), { kind: "watch", id: ID, start: 0 }, u);
  }
  assert.deepEqual(parseYoutubeUrl(`https://youtu.be/${ID}?t=90`), { kind: "watch", id: ID, start: 90 });
  assert.deepEqual(parseYoutubeUrl(`https://www.youtube.com/watch?v=${ID}&t=42s`), { kind: "watch", id: ID, start: 42 });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/@NASA"), { kind: "channel", path: "@NASA" });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/@NASA/videos"), { kind: "channel", path: "@NASA" });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/channel/UCLA_DiR1FfKNvjuUpBHmylQ"), { kind: "channel", path: "channel/UCLA_DiR1FfKNvjuUpBHmylQ" });
  assert.deepEqual(parseYoutubeUrl("https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf"), { kind: "playlist", list: "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf" });
});

test("what is not YouTube, or not a shape the view shows, is null so the other modes can try it", () => {
  for (const u of ["https://example.com/watch?v=" + ID, "https://notyoutube.com/", "https://music.youtube.com/", "https://www.youtube.com/watch?v=short", "https://www.youtube.com/account", "https://www.youtube.com/premium", "https://www.youtube.com/@a/../../x", "javascript:alert(1)", "ftp://youtube.com/", "not a url", "", "https://www.youtube.com/playlist?list=x"]) {
    assert.equal(parseYoutubeUrl(u), null, u);
  }
});

test("canonical addresses round-trip and carry no raw user text", () => {
  for (const t of [{ kind: "home" }, { kind: "search", q: "a b&c=d" }, { kind: "watch", id: ID, start: 0 }, { kind: "watch", id: ID, start: 61 }, { kind: "channel", path: "@NASA" }, { kind: "playlist", list: "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf" }]) {
    assert.deepEqual(parseYoutubeUrl(youtubeUrlFor(t)), t, JSON.stringify(t));
  }
  assert.equal(searchUrlFor("  lofi   beats "), "https://www.youtube.com/results?search_query=lofi+beats");
  assert.equal(searchUrlFor("a&b"), "https://www.youtube.com/results?search_query=a%26b");
  assert.equal(watchUrl(ID), `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(cleanQuery("x".repeat(500)).length, 200);
});

test("the player is YouTube's official embed, privacy host, with the flags a phone needs", () => {
  const u = new URL(embedUrl(ID, { start: 30, origin: "https://web-aios.vercel.app" }));
  assert.equal(u.origin, "https://www.youtube-nocookie.com");
  assert.equal(u.pathname, `/embed/${ID}`);
  assert.equal(u.searchParams.get("playsinline"), "1");
  assert.equal(u.searchParams.get("rel"), "0");
  assert.equal(u.searchParams.get("enablejsapi"), "1");
  assert.equal(u.searchParams.get("autoplay"), "1");
  assert.equal(u.searchParams.get("start"), "30");
  assert.equal(u.searchParams.get("origin"), "https://web-aios.vercel.app");
  assert.equal(new URL(embedUrl(ID, { autoplay: false })).searchParams.get("autoplay"), null);
  assert.equal(new URL(embedUrl(ID, { origin: "javascript:alert(1)" })).searchParams.get("origin"), null);
  assert.equal(embedUrl("x\"onload=alert(1)"), "");
  assert.equal(thumbUrl(ID), `https://i.ytimg.com/vi/${ID}/mqdefault.jpg`);
  assert.equal(thumbUrl("../../etc"), "https://i.ytimg.com/vi/invalid/mqdefault.jpg");
  assert.ok(validVideoId(ID) && !validVideoId("short") && !validVideoId(`${ID}x`));
  assert.ok(validChannelPath("@NASA") && !validChannelPath("@a/b") && !validChannelPath("channel/x"));
});

test("a saved live results page: title, channel, length, views, age; a live stream says LIVE; Shorts skipped", () => {
  const v = videosFromHtml(fx("browser-yt-results.html"));
  assert.deepEqual(v[0], { id: "inmtIsvuLQ0", title: "cozy winter music \u2744\uFE0F lofi beats to study / relax to", channel: "Lofi Girl", length: "1:05:48", views: "516,896 views", published: "6d ago" });
  assert.equal(v.length, 3);
  assert.equal(v[1].length, "8:00:00");
  assert.equal(v[2].id, "rFZHOHl-L8A");
  assert.equal(v[2].length, "LIVE");
  assert.match(v[2].views, /watching/);
  assert.ok(!v.some((x) => x.id === "DVFl0xzj8sY"), "the Shorts shelf item is not a result");
});

test("a saved live watch page: suggestions are read from lockupViewModel, views come without a unit", () => {
  const html = fx("browser-yt-watch.html");
  const v = videosFromHtml(html);
  assert.equal(v.length, 3);
  assert.deepEqual(v[0], { id: "yPYZpwSpKmA", title: "Rick Astley - Together Forever (Official Video) [4K Remaster]", channel: "Rick Astley", length: "3:24", views: "210M", published: "17y ago" });
  assert.equal(v[2].length, "2:13:12");
  assert.equal(viewsLabel(v[0].views), "210M views");
  assert.equal(videosFromHtml(html, 24, "yPYZpwSpKmA").length, 2, "the video being watched is skipped");
  assert.equal(videosFromHtml(html, 2).length, 2, "capped");
});

test("a saved live channel page: header and videos", () => {
  const html = fx("browser-yt-channel.html");
  const data = embeddedJson(html, "ytInitialData");
  const head = channelHeadFromData(data);
  assert.equal(head.title, "NASA");
  assert.equal(head.id, "UCLA_DiR1FfKNvjuUpBHmylQ");
  assert.match(head.avatar, /^https:\/\/yt3\.(ggpht|googleusercontent)\.com\//);
  const v = videosFromData(data);
  assert.deepEqual(v.map((x) => x.id), ["Lbnb_HZP9io", "TQUqnOtUC_M", "224QFgY9PTM"]);
  assert.ok(v.every((x) => x.title && x.length && x.published), "title, length and age on every channel video");
  assert.equal(v[1].views, "95K");
});

test("hostile page data is dropped, not trusted", () => {
  const evil = { contents: [{ videoRenderer: { videoId: "x\"><script>alert(1)</script>", title: { simpleText: "bad" } } }, { videoRenderer: { videoId: ID, title: { simpleText: "<img src=x onerror=alert(1)>" }, ownerText: { runs: [{ text: "c".repeat(500) }] } } }] };
  const v = videosFromData(evil);
  assert.equal(v.length, 1);
  assert.equal(v[0].id, ID);
  assert.equal(v[0].channel.length, 100);
  assert.equal(channelHeadFromData({ metadata: { channelMetadataRenderer: { title: "t", avatar: { thumbnails: [{ url: "https://evil.example/a.png" }] } } } }).avatar, "");
  assert.equal(videosFromData(null).length, 0);
  assert.equal(videosFromHtml("<html>no data</html>").length, 0);
});

test("numbers read the way people say them", () => {
  assert.equal(lengthLabel(212), "3:32");
  assert.equal(lengthLabel(3725), "1:02:05");
  assert.equal(lengthLabel(0), "");
  assert.equal(viewsLabel("1234567"), "1,234,567 views");
  assert.equal(viewsLabel("516,768 views"), "516,768 views");
  assert.equal(viewsLabel("2.1M"), "2.1M views");
  assert.equal(viewsLabel(""), "");
  assert.ok(STARTER_TOPICS.length >= 8 && STARTER_TOPICS.every((t) => t.label && t.q));
});

test("a video whose owner forbids embedding is told so, never shown a broken player", () => {
  const ok = playabilityOf({ playabilityStatus: { status: "OK", playableInEmbed: true } });
  assert.deepEqual(ok, { ok: true, embeddable: true, status: "OK", reason: "" });
  assert.deepEqual(decideEmbed(200, ok), { embeddable: true, problem: "", message: "" });
  assert.equal(decideEmbed(401, ok).problem, "no-embed");
  assert.equal(decideEmbed(401, null).embeddable, false);
  assert.equal(decideEmbed(404, ok).problem, "gone");
  const blocked = playabilityOf({ playabilityStatus: { status: "OK", playableInEmbed: false } });
  assert.equal(decideEmbed(200, blocked).problem, "no-embed");
  const login = playabilityOf({ playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm your age" } });
  assert.equal(decideEmbed(200, login).problem, "unavailable");
  assert.match(decideEmbed(200, login).message, /age/);
  assert.equal(decideEmbed(500, null).embeddable, null);
  assert.match(embedErrorMessage(150), /does not allow/);
  assert.match(embedErrorMessage(100), /private, removed/);
});

test("transcript lines become cues the player can seek to", () => {
  const cues = cuesFromTranscript("[0:00] We're no strangers\n[0:18] to love\n[1:02:05] late line\nnoise\n[3:xx] bad");
  assert.deepEqual(cues, [{ t: 0, text: "We're no strangers" }, { t: 18, text: "to love" }, { t: 3725, text: "late line" }]);
  assert.equal(cuesFromTranscript("").length, 0);
});

test("the client validates what /api/yt sends back", () => {
  assert.equal(readYtResult(null), null);
  assert.equal(readYtResult({ kind: "nope" }), null);
  const s = readYtResult({ kind: "search", q: "lofi", videos: [{ id: ID, title: "t", channel: "c", length: "1:00", views: "5 views", published: "1d ago" }, { id: "bad id", title: "x" }, 7, null] });
  assert.equal(s.videos.length, 1);
  const w = readYtResult({ kind: "watch", watch: { id: ID, title: "T", channel: "C", channelPath: "@C", views: "1", seconds: 212.9, description: "d".repeat(5000), embeddable: false, embedProblem: "no-embed", embedMessage: "m", cues: [{ t: 3.7, text: "hi" }, { t: "x", text: "no" }], transcriptWhy: "", related: [{ id: ID, title: "r" }] } });
  assert.equal(w.watch.seconds, 212);
  assert.equal(w.watch.description.length, 3000);
  assert.equal(w.watch.embeddable, false);
  assert.equal(w.watch.embedProblem, "no-embed");
  assert.deepEqual(w.watch.cues, [{ t: 3, text: "hi" }]);
  assert.equal(readYtResult({ kind: "watch", watch: { id: "../x" } }), null);
  assert.equal(readYtResult({ kind: "watch", watch: { id: ID, channelPath: "evil/path", embedProblem: "<script>" } }).watch.channelPath, "");
  assert.equal(readYtResult({ kind: "watch", watch: { id: ID, embedProblem: "<script>" } }).watch.embedProblem, "");
  assert.equal(readYtResult({ kind: "channel", path: "@NASA", title: "N", avatar: "https://evil.example/x.png", videos: [] }).avatar, "");
});

test("a channel's own list: the view count is the first part, a bare number beside a play icon", () => {
  // The shape of youtube.com/@NASA/videos as served on 2026-12-24.
  const lockup = (contentId, rows) => ({ lockupViewModel: {
    contentId, contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
    metadata: { lockupMetadataViewModel: { title: { content: "A channel video" }, metadata: { contentMetadataViewModel: { metadataRows: rows, delimiter: " " } } } },
  } });
  const part = (content, accessibilityLabel, icon) => ({ text: { content }, accessibilityLabel, ...(icon ? { leadingIcon: { name: icon, height: 12, width: 12 } } : {}) });
  const v = videosFromData({ contents: [
    lockup(ID, [{ metadataParts: [part("10M", "10 million views", "PLAY_ARROW_OUTLINED"), part("2d ago", "2 days ago")] }]),
    lockup("aaaaaaaaaaa", [{ metadataParts: [part("987", "987 views", "PLAY_ARROW_OUTLINED"), part("1y ago", "1 year ago")] }]),
  ] });
  assert.deepEqual(v.map((x) => [x.views, x.published, x.channel]), [["10M", "2d ago", ""], ["987", "1y ago", ""]]);
  assert.equal(viewsLabel(v[0].views), "10M views");
});
