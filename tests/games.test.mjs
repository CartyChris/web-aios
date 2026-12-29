/* The games' rules, against answers that are not ours: perft counts, a published sudoku, and
   games played to the end by a machine. */
import test from "node:test";
import assert from "node:assert/strict";
import * as S from "../.test-build/games/solitaire.js";
import * as C from "../.test-build/games/chess.js";
import * as D from "../.test-build/games/sudoku.js";
import * as B from "../.test-build/games/blocks.js";
import * as L from "../.test-build/games/words.js";
import * as F from "../.test-build/games/starfall.js";

const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

test("chess: the move generator matches the published perft counts", () => {
  const p = C.fromFen(C.START);
  assert.deepEqual([1, 2, 3, 4].map((d) => C.perft(p, d)), [20, 400, 8902, 197281]);
  // Positions picked by chess programmers because they break castling, pins, en passant and promotion.
  for (const [fen, want] of [
    ["r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", [48, 2039, 97862]],
    ["8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812, 43238]],
    ["r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264, 9467]],
    ["rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486, 62379]],
  ]) assert.deepEqual(want.map((_, i) => C.perft(C.fromFen(fen), i + 1)), want, fen);
});
test("chess: endings, notation and the opponent", () => {
  const mate = C.fromFen("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3");
  assert.equal(C.result(mate), "checkmate");
  assert.equal(C.result(C.fromFen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1")), "stalemate");
  assert.equal(C.result(C.fromFen("7k/8/6K1/8/8/8/5N2/8 b - - 0 1")), "material");
  assert.equal(C.result(C.fromFen("7k/8/6K1/8/8/8/5R2/8 b - - 100 80")), "fifty");
  const start = C.fromFen(C.START);
  assert.equal(C.result(start, [C.key(start), C.key(start), C.key(start)]), "repetition");
  assert.equal(C.toFen(start), C.START);
  const two = C.fromFen("k7/8/8/8/8/8/8/KR5R w - - 0 1");
  assert.equal(C.san(two, { from: C.parseSq("b1"), to: C.parseSq("e1") }), "Rbe1");
  assert.equal(C.san(C.fromFen("6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1"), { from: C.parseSq("e1"), to: C.parseSq("e8") }), "Re8#");
  // It finds mate in one, mate in two, and does not leave its queen to be taken.
  const uci = (m) => C.sq(m.from) + C.sq(m.to);
  assert.equal(uci(C.think(C.fromFen("6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1"), C.LEVELS[2]).move), "e1e8");
  const two2 = C.think(C.fromFen("kbK5/pp6/1P6/8/8/8/8/R7 w - - 0 1"), C.LEVELS[2]);
  assert.equal(uci(two2.move), "a1a6"); assert.ok(two2.score > 90000);
  assert.equal(uci(C.think(C.fromFen("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1"), C.LEVELS[1]).move), "e4d5");
});
test("chess: a stronger level beats a weaker one", () => {
  let score = 0;
  for (const strong of [1, -1]) {
    let p = C.fromFen(C.START); const r = rng(strong + 5), seen = [];
    for (let i = 0; i < 160; i++) {
      seen.push(C.key(p)); const end = C.result(p, seen); if (end) { if (end === "checkmate") score += p.turn === strong ? -1 : 1; break; }
      const l = C.LEVELS[p.turn === strong ? 2 : 0]; p = C.make(p, C.think(p, { ...l, nodes: Math.min(l.nodes, 30000), seen, rand: r }).move);
    }
  }
  assert.ok(score >= 1, `score ${score}`);
});
test("solitaire: 52 cards always, illegal moves refused, and hints can win a deal", () => {
  const count = (g) => [...g.stock, ...g.waste, ...g.home.flat(), ...g.cols.flatMap((c) => c.cards)].sort((a, b) => a - b);
  let wins = 0;
  for (let seed = 1; seed <= 60; seed++) {
    let g = S.deal(rng(seed)), idle = 0;
    assert.deepEqual(g.cols.map((c) => [c.cards.length, c.down]), [[1, 0], [2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [7, 6]]);
    for (let i = 0; i < 900 && !S.won(g) && idle < 60; i++) { const h = S.hint(g); if (!h) break; idle = h === "turn" ? idle + 1 : 0; const n = h === "turn" ? S.turn(g) : S.play(g, h); assert.ok(n, "a hint is always legal"); g = n; }
    assert.deepEqual(count(g), Array.from({ length: 52 }, (_, i) => i));
    if (S.won(g)) wins++;
  }
  assert.ok(wins >= 5, `won ${wins} of 60`);
  const g = { ...S.deal(rng(1)), cols: [{ cards: [12 + 13, 11], down: 0 }, { cards: [10 + 26], down: 0 }, { cards: [], down: 0 }, { cards: [5], down: 0 }, { cards: [], down: 0 }, { cards: [], down: 0 }, { cards: [], down: 0 }] };
  assert.ok(S.play(g, { from: "c0", to: "c2", count: 2 }), "king and queen to an empty column");
  assert.ok(S.play(g, { from: "c1", to: "c0", count: 1 }), "red jack on black queen");
  assert.equal(S.play(g, { from: "c3", to: "c2", count: 1 }), null, "only a king starts a column");
  assert.equal(S.play(g, { from: "c3", to: "f0", count: 1 }), null, "an ace starts a foundation");
});
test("sudoku: a published puzzle, and every generated one has exactly one answer", () => {
  const row = (s) => [...s].map(Number);
  const [a] = D.solve(row("530070000600195000098000060800060003400803001700020006060000280000419005000080079"));
  assert.equal(a.join(""), "534678912672195348198342567859761423426853791713924856961537284287419635345286179");
  for (let seed = 1; seed <= 12; seed++) {
    const { clues } = D.LEVELS[seed % 3], { puzzle, answer } = D.generate(rng(seed), clues);
    const all = D.solve(puzzle, 2);
    assert.equal(all.length, 1); assert.deepEqual(all[0], answer); assert.equal(D.conflicts(answer).size, 0);
    const n = puzzle.filter(Boolean).length; assert.ok(n >= clues - 1 && n <= clues + 8, `${n} clues for ${clues}`);
  }
  assert.deepEqual([...D.conflicts([5, 5, ...new Array(79).fill(0)])], [0, 1]);
});
test("blocks: the bag is fair, lines clear, scores add up, and the well stays whole", () => {
  let g = B.start(rng(3)); const seen = [g.now.kind, ...g.bag];
  assert.deepEqual([...seen.slice(0, 7)].sort(), [1, 2, 3, 4, 5, 6, 7]);
  const well = new Array(B.W * B.H).fill(0); for (let x = 0; x < 10; x++) for (const y of [18, 19, 20, 21]) if (x !== 9) well[y * 10 + x] = 2;
  g = { ...g, well, now: { kind: 1, rot: 1, x: 7, y: 4 } };
  const d = B.drop(g); assert.equal(d.lines, 4); assert.deepEqual(d.cleared, [18, 19, 20, 21]); assert.equal(d.score, 800 + 2 * 14); assert.ok(d.well.every((v) => !v));
  // A flat I against the wall still turns, by kicking off it.
  const wall = { ...B.start(rng(1)), now: { kind: 1, rot: 1, x: 7, y: 8 } }; const r = B.rotate(wall); assert.notEqual(r, wall); assert.ok(B.fits(r.well, r.now));
  assert.equal(B.hold(B.hold(g)).held, true); assert.equal(B.hold(B.hold(g)).hold, 1, "one hold per piece");
  const rand = rng(9); let p = B.start(rng(8)), pieces = 0;
  while (!p.over && pieces < 500) { for (let i = 0; i < 4; i++) p = rand() < 0.5 ? B.shift(p, rand() < 0.5 ? -1 : 1) : B.rotate(p, rand() < 0.5 ? 1 : -1); p = B.drop(p); pieces++; assert.equal(p.well.length, 220); }
  assert.ok(p.over && pieces > 8);
  assert.ok(B.speed(1) === 1000 && B.speed(10) < B.speed(5) && B.speed(40) >= 45);
});
test("words: repeated letters are credited once, and a year has no repeats", () => {
  assert.deepEqual(L.mark("speed", "erase"), [1, 0, 1, 1, 0]);
  assert.deepEqual(L.mark("allow", "llama"), [1, 2, 1, 0, 0]);
  assert.deepEqual(L.mark("geese", "erase"), [0, 1, 0, 2, 2], "the third e has no match left");
  assert.deepEqual(L.mark("crane", "crane"), [2, 2, 2, 2, 2]);
  assert.equal(new Set(L.WORDS).size, L.WORDS.length); assert.ok(L.WORDS.every((w) => /^[a-z]{5}$/.test(w)));
  const d = L.dayNumber(2026, 11, 15); assert.equal(new Set(Array.from({ length: 365 }, (_, i) => L.wordOfDay(d + i))).size, 365);
  assert.equal(L.keyboard(["speed"], "erase").e, 1);
});
test("starfall: it can be lost, a moving ship outlasts a still one, and frame rate does not decide", () => {
  const run = (seed, move, dt = 1 / 60) => { const g = F.begin(rng(seed)); let t = 0; while (!g.over && t < 240) { const near = g.foes.concat(g.shots.filter((s) => !s.mine)).filter((f) => Math.abs(f.x - g.x) < 34 && f.y > g.y - 150 && f.y < g.y + 10)[0]; F.step(g, { dx: move && near ? (near.x > g.x ? -1 : 1) * (g.x < 30 || g.x > 330 ? -1 : 1) : 0, dy: 0 }, dt); t += dt; assert.ok(g.x >= 12 && g.x <= 348 && Number.isFinite(g.score)); } return { t, g }; };
  const avg = (m) => [1, 2, 3, 4, 5, 6].reduce((a, s) => a + run(s, m).t, 0) / 6;
  const still = avg(false), moving = avg(true);
  assert.ok(still < 240 && moving > still, `still ${still}, moving ${moving}`);
  const g = F.begin(rng(1)); F.step(g, { dx: 1, dy: 0 }, 0.2); const h = F.begin(rng(1)); for (let i = 0; i < 12; i++) F.step(h, { dx: 1, dy: 0 }, 0.2 / 12); assert.ok(Math.abs(g.x - h.x) < 1);
});
import * as G from "../.test-build/games/chess-game.js";
test("chess: an en passant square nobody can use does not hide a threefold repetition", () => {
  const line = ["e2e4", "g8f6", "g1f3", "f6g8", "f3g1", "g8f6", "g1f3", "f6g8", "f3g1"], plies = G.replay(line);
  assert.equal(C.result(plies.at(-1).pos, plies.map((p) => C.key(p.pos))), "repetition", "the position after 1.e4, for the third time");
  // Here black can take on d3, so the square is part of the position.
  assert.match(C.key(C.fromFen("4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1")), / d3$/);
});
test("chess: a promotion picked after Undo is refused instead of losing the game", () => {
  const line = ["a2a4", "b7b5", "a4b5", "a7a6", "b5a6", "h7h6", "a6a7", "h6h5"], picked = C.moves(G.replay(line).at(-1).pos).find((m) => m.promo);
  const undone = line.slice(0, -2);
  assert.equal(G.addMove(undone, G.replay(undone).at(-1).pos, picked), null);
  assert.ok(G.replay(G.addMove(line, G.replay(line).at(-1).pos, picked)));
});
test("chess: PGN goes out and comes back, and other programs' files open", () => {
  // Every kind of move, from machine-made games.
  for (let seed = 1; seed <= 12; seed++) {
    const r = rng(seed), line = []; let p = C.fromFen(C.START);
    for (let i = 0; i < 120; i++) { const all = C.moves(p); if (!all.length) break; const m = all[Math.floor(r() * all.length)]; line.push(G.uci(m)); p = C.make(p, m); }
    const pgn = G.toPgn(G.replay(line), null, { white: 'A "B"\n[x]', black: "C", date: "2026.12.29" });
    assert.deepEqual(G.fromPgn(pgn).line, line); assert.ok(pgn.split("\n").every((l) => l.length < 80));
  }
  const g = G.fromPgn('[Event "?"]\n[White "Morphy, Paul"]\n[Black "?"]\n\n1.e4 {best (by test)} e5 2. Ng1f3! d6 ; a comment\n(2... Nc6 3. Bb5 (3. Bc4)) 3.d4 $1 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7 8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.0-0-0 Rd8 13.Rxd7 Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8# 1-0\n\n[Event "second"]\n1. d4 *');
  assert.equal(g.line.length, 33); assert.equal(g.white, "Morphy, Paul");
  const end = G.replay(g.line), mate = C.result(end.at(-1).pos);
  assert.equal(mate, "checkmate"); assert.match(G.toPgn(end, mate, { white: "a", black: "b", date: "?" }), /17\. Rd8# 1-0\n$/);
  assert.match(G.fromPgn("1. e4 e5 2. Ke3").error, /Move 2 \(Ke3\)/);
  assert.match(G.fromPgn('[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n1. e4').error, /set-up/);
  for (const bad of ["", "hello world", "{", "((((", "[", "}".repeat(5000), "(".repeat(100000)]) assert.ok(G.fromPgn(bad).error, bad.slice(0, 9));
});
test("sudoku: nothing can be filled in while the clock is stopped, and P starts it again", () => {
  for (const k of ["5", "0", "Backspace", "n", "u", "ArrowUp"]) { assert.ok(D.keyMove(k, false), k); assert.equal(D.keyMove(k, true), null, k); }
  assert.equal(D.keyMove("p", true), "pause"); assert.equal(D.keyMove("P", false), "pause");
  assert.deepEqual([D.keyMove("ArrowDown", false), D.keyMove("7", false), D.keyMove("Delete", false), D.keyMove("x", false)], [{ step: 9 }, { put: 7 }, { put: 0 }, null]);
});
test("solitaire: a saved game comes back, a damaged one does not, and a win counts once", () => {
  let t = { g: S.deal(rng(4), 3), past: [], scored: false };
  for (let i = 0; i < 90; i++) { const h = S.hint(t.g); if (!h) break; t = S.advance(t, h === "turn" ? S.turn(t.g) : S.play(t.g, h)).table; }
  const back = S.readTable(JSON.parse(JSON.stringify(t)));
  assert.deepEqual(back.g, t.g); assert.deepEqual(back.past, t.past.slice(-S.KEEP)); assert.equal(back.g.draw, 3);
  const g = JSON.parse(JSON.stringify(t.g));
  for (const bad of [null, 3, {}, { ...g, stock: [...g.stock, 0] }, { ...g, cols: g.cols.map((c) => ({ ...c, down: 60 })) }, { ...g, home: [[5], [], [], []] }, { ...g, waste: ["1"] }, { ...g, moves: null }]) assert.equal(S.readTable({ g: bad }), null);
  const suits = (n) => [0, 1, 2, 3].map((s) => Array.from({ length: s ? 13 : n }, (_, i) => s * 13 + i));
  const near = { stock: [], waste: [], home: suits(12), cols: [{ cards: [12], down: 0 }, ...Array.from({ length: 6 }, () => ({ cards: [], down: 0 }))], draw: 1, moves: 9, score: 500 };
  const last = S.play(near, { from: "c0", to: "f0", count: 1 }), one = S.advance({ g: near, past: [], scored: false }, last);
  assert.equal(one.win, true);
  const undone = { ...one.table, g: one.table.past.at(-1), past: [] };
  assert.equal(S.advance(undone, last).win, false, "undo and finish again");
});
