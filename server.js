import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  exchangeNpssoForAccessCode, exchangeAccessCodeForAuthTokens,
  getUserTitles, getTitleTrophies, getUserTrophiesEarnedForTitle
} from "psn-api";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) { console.error("Set ADMIN_PASSWORD first. Example: ADMIN_PASSWORD=mysecret npm start"); process.exit(1); }

const FILE = path.join(__dirname, "data", "games.json");
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return []; } };
const save = (g) => fs.writeFileSync(FILE, JSON.stringify(g, null, 2));
const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const cookies = (req) => Object.fromEntries((req.headers.cookie || "").split(";").map(c => c.trim().split("=")).filter(c => c[0]).map(([k, ...v]) => [k, v.join("=")]));
const setCookie = (res, name, val, maxAge) => res.append("Set-Cookie", `${name}=${val}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`);

const users = new Map();   // sid -> { auth, expires }
const admins = new Map();  // token -> expires
const app = express();
app.use(express.json({ limit: "1mb" }));

// ---------- PSN user session ----------
function requireUser(req, res, next) {
  const s = users.get(cookies(req).sid);
  if (!s || s.expires < Date.now()) return res.status(401).json({ error: "Please sign in again." });
  req.auth = s.auth; next();
}
app.post("/api/login", async (req, res) => {
  try {
    const npsso = String(req.body.npsso || "").trim();
    if (npsso.length < 32) return res.status(400).json({ error: "That does not look like an NPSSO code." });
    const code = await exchangeNpssoForAccessCode(npsso);
    const auth = await exchangeAccessCodeForAuthTokens(code);
    const sid = crypto.randomBytes(24).toString("hex");
    const ttl = Math.max(60, (auth.expiresIn || 3600) - 60);
    users.set(sid, { auth: { accessToken: auth.accessToken }, expires: Date.now() + ttl * 1000 });
    setCookie(res, "sid", sid, ttl);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: "PSN sign-in failed. Get a fresh NPSSO code and try again." }); }
});
app.post("/api/logout", (req, res) => { users.delete(cookies(req).sid); setCookie(res, "sid", "", 0); res.json({ ok: true }); });


// ---------- Public catalog ----------
const TIERS = ["platinum", "gold", "silver", "bronze"];
const count = (g) => Object.fromEntries(TIERS.map(t => [t, g.trophies.filter(x => x.tier === t).length]));
app.get("/api/catalog", (req, res) => res.json({ games: load().map(g => ({ id: g.id, name: g.name, image: g.image, counts: count(g), guides: g.trophies.filter(t => t.guide).length })) }));
app.get("/api/catalog/:id", (req, res) => { const g = load().find(x => x.id === req.params.id); g ? res.json(g) : res.status(404).json({ error: "Game not found." }); });

// ---------- PSN progress (matched to the catalog by name) ----------
async function findTitle(auth, name) {
  const r = await getUserTitles(auth, "me", { limit: 800 });
  return (r.trophyTitles || []).filter(t => norm(t.trophyTitleName) === norm(name)).sort((a, b) => b.progress - a.progress)[0];
}
app.get("/api/progress", requireUser, async (req, res) => {
  try {
    const r = await getUserTitles(req.auth, "me", { limit: 800 }), m = {};
    for (const t of r.trophyTitles || []) { const k = norm(t.trophyTitleName); if (!m[k] || t.progress > m[k]) m[k] = t.progress; }
    res.json({ titles: m });
  } catch (e) { res.status(502).json({ error: "Could not load your progress from PSN." }); }
});
app.get("/api/progress/:id", requireUser, async (req, res) => {
  const game = load().find(x => x.id === req.params.id); if (!game) return res.status(404).json({ error: "Game not found." });
  try {
    const t = await findTitle(req.auth, game.name); if (!t) return res.json({ owned: false });
    const opts = { npServiceName: t.npServiceName === "trophy" ? "trophy" : undefined };
    const [defs, mine] = await Promise.all([getTitleTrophies(req.auth, t.npCommunicationId, "all", opts), getUserTrophiesEarnedForTitle(req.auth, "me", t.npCommunicationId, "all", opts)]);
    const names = new Map((defs.trophies || []).map(d => [d.trophyId, d.trophyName]));
    res.json({ owned: true, progress: t.progress, earned: (mine.trophies || []).filter(e => e.earned).map(e => norm(names.get(e.trophyId))) });
  } catch (e) { res.status(502).json({ error: "Could not load trophies from PSN." }); }
});

// ---------- Admin ----------
function requireAdmin(req, res, next) {
  const exp = admins.get(cookies(req).adm);
  if (!exp || exp < Date.now()) return res.status(401).json({ error: "Admin sign-in required." });
  next();
}
app.post("/api/admin/login", (req, res) => {
  const a = Buffer.from(String(req.body.password || "")), b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: "Wrong password." });
  const t = crypto.randomBytes(24).toString("hex");
  admins.set(t, Date.now() + 8 * 3600 * 1000); setCookie(res, "adm", t, 8 * 3600);
  res.json({ ok: true });
});
const mk = () => crypto.randomBytes(5).toString("hex");
const cleanImage = (v) => { v = String(v || ""); if (/^https?:\/\//.test(v) && v.length < 500) return v; if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length < 600000) return v; return ""; };
function parseLists(l) {
  const out = [];
  for (const tier of TIERS) String((l || {})[tier] || "").split("\n").map(s => s.trim()).filter(Boolean).slice(0, 200).forEach(line => {
    const [n, ...d] = line.split("|"), name = n.trim().slice(0, 120);
    if (name) out.push({ tier, name, detail: d.join("|").trim().slice(0, 300) });
  });
  return out;
}
function build(body, old) {
  const name = String(body.name || "").trim().slice(0, 120); if (!name) return null;
  const prev = new Map(((old && old.trophies) || []).map(t => [t.tier + norm(t.name), t]));
  const trophies = parseLists(body.lists).map(t => { const p = prev.get(t.tier + norm(t.name)); return { id: p ? p.id : mk(), ...t, guide: p ? p.guide : null }; });
  return { id: old ? old.id : mk(), name, image: cleanImage(body.image), trophies };
}
app.get("/api/admin/games", requireAdmin, (req, res) => res.json({ games: load() }));
app.post("/api/admin/games", requireAdmin, (req, res) => {
  const g = build(req.body, null); if (!g) return res.status(400).json({ error: "Add a game name." });
  const all = load(); all.unshift(g); save(all); res.json(g);
});
app.put("/api/admin/games/:id", requireAdmin, (req, res) => {
  const all = load(), i = all.findIndex(x => x.id === req.params.id); if (i < 0) return res.status(404).json({ error: "Not found." });
  const g = build(req.body, all[i]); if (!g) return res.status(400).json({ error: "Add a game name." });
  all[i] = g; save(all); res.json(g);
});
app.delete("/api/admin/games/:id", requireAdmin, (req, res) => { save(load().filter(x => x.id !== req.params.id)); res.json({ ok: true }); });
app.put("/api/admin/games/:id/trophies/:tid/guide", requireAdmin, (req, res) => {
  const all = load(), g = all.find(x => x.id === req.params.id), t = g && g.trophies.find(x => x.id === req.params.tid);
  if (!t) return res.status(404).json({ error: "Not found." });
  const s = (v, n) => String(v || "").trim().slice(0, n), link = s(req.body.link, 500);
  const guide = { credit: s(req.body.credit, 80), source: s(req.body.source, 60) || "Other", link: /^https?:\/\//.test(link) ? link : "", body: s(req.body.body, 30000) };
  if (!guide.credit || !guide.body) return res.status(400).json({ error: "Add the author and the guide text." });
  t.guide = guide; save(all); res.json(t);
});
app.delete("/api/admin/games/:id/trophies/:tid/guide", requireAdmin, (req, res) => {
  const all = load(), g = all.find(x => x.id === req.params.id), t = g && g.trophies.find(x => x.id === req.params.tid);
  if (!t) return res.status(404).json({ error: "Not found." }); t.guide = null; save(all); res.json({ ok: true });
});

app.use("/admin", express.static(path.join(__dirname, "public", "admin")));
app.use("/", express.static(path.join(__dirname, "public", "site")));
app.listen(PORT, () => console.log(`Site:  http://localhost:${PORT}/\nAdmin: http://localhost:${PORT}/admin/`));
