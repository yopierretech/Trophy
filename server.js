import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  exchangeAccessCodeForAuthTokens, exchangeRefreshTokenForAuthTokens,
  getUserTitles, getTitleTrophies, getUserTrophiesEarnedForTitle,
  getUserTrophyProfileSummary, getProfileFromAccountId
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
// The sign-in code comes from the Android app. The refresh token is kept encrypted in a cookie,
// so people stay signed in for weeks even when a free server restarts.
const KEY = crypto.createHash("sha256").update(process.env.SESSION_SECRET || ADMIN_PASSWORD + ":trophy-hub").digest();
const enc = (t) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", KEY, iv), d = Buffer.concat([c.update(t, "utf8"), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString("base64url"); };
const dec = (v) => { try { const b = Buffer.from(v, "base64url"), d = crypto.createDecipheriv("aes-256-gcm", KEY, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"); } catch { return null; } };
function startSession(res, auth) {
  const sid = crypto.randomBytes(24).toString("hex"), ttl = Math.max(60, (auth.expiresIn || 3600) - 60);
  users.set(sid, { auth: { accessToken: auth.accessToken }, expires: Date.now() + ttl * 1000 });
  setCookie(res, "sid", sid, 60 * 60 * 24 * 60);
  if (auth.refreshToken) setCookie(res, "rt", enc(auth.refreshToken), Math.max(3600, (auth.refreshTokenExpiresIn || 5184000) - 3600));
}
async function requireUser(req, res, next) {
  const c = cookies(req), s = users.get(c.sid);
  if (s && s.expires > Date.now()) { req.auth = s.auth; return next(); }
  const rt = c.rt ? dec(c.rt) : null;
  if (rt) { try { const a = await exchangeRefreshTokenForAuthTokens(rt); startSession(res, a); req.auth = { accessToken: a.accessToken }; return next(); } catch (e) {} }
  res.status(401).json({ error: "Please sign in again." });
}
app.post("/api/login-code", async (req, res) => {
  try {
    const code = String(req.body.code || "").trim();
    if (code.length < 4 || code.length > 100) return res.status(400).json({ error: "Missing sign-in code." });
    startSession(res, await exchangeAccessCodeForAuthTokens(code));
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: "PlayStation sign-in failed. Please try again." }); }
});
app.post("/api/logout", (req, res) => { users.delete(cookies(req).sid); setCookie(res, "sid", "", 0); setCookie(res, "rt", "", 0); res.json({ ok: true }); });

// ---------- Account (after PSN sign-in) ----------
const BIG = ["xl", "l", "m", "s"]; // avatar sizes, largest first
app.get("/api/me", requireUser, async (req, res) => {
  try {
    const sum = await getUserTrophyProfileSummary(req.auth, "me");
    let p = {};
    try { const r = await getProfileFromAccountId(req.auth, sum.accountId); p = r.profile || r || {}; } catch (e) {}
    const av = (p.avatars || p.avatarUrls || []).slice().sort((a, b) => BIG.indexOf(a.size) - BIG.indexOf(b.size))[0];
    const d = p.personalDetail || {}; // real name, only when Sony returns it
    res.json({
      onlineId: p.onlineId || "", name: [d.firstName, d.lastName].filter(Boolean).join(" "), avatar: av ? av.url || av.avatarUrl : "", level: sum.trophyLevel, progress: sum.progress, tier: sum.tier,
      earned: sum.earnedTrophies
    });
  } catch (e) { res.status(502).json({ error: "Could not load your profile from PlayStation." }); }
});
app.get("/api/my/games", requireUser, async (req, res) => {
  try {
    const cat = load(), r = await getUserTitles(req.auth, "me", { limit: 800 });
    res.json({ games: (r.trophyTitles || []).map(t => {
      const c = cat.find(g => norm(g.name) === norm(t.trophyTitleName));
      return { npid: t.npCommunicationId, name: t.trophyTitleName, icon: t.trophyTitleIconUrl, platform: t.trophyTitlePlatform, service: t.npServiceName, progress: t.progress, defined: t.definedTrophies, earned: t.earnedTrophies, updated: t.lastUpdatedDateTime, catalogId: c ? c.id : null };
    }) });
  } catch (e) { res.status(502).json({ error: "Could not load your games from PlayStation." }); }
});
app.get("/api/my/games/:npid", requireUser, async (req, res) => {
  try {
    const opts = { npServiceName: req.query.service === "trophy" ? "trophy" : undefined };
    const [defs, mine] = await Promise.all([getTitleTrophies(req.auth, req.params.npid, "all", opts), getUserTrophiesEarnedForTitle(req.auth, "me", req.params.npid, "all", opts)]);
    const e = new Map((mine.trophies || []).map(t => [t.trophyId, t]));
    res.json({ trophies: (defs.trophies || []).map(t => ({ id: t.trophyId, type: t.trophyType, name: t.trophyName, detail: t.trophyDetail, icon: t.trophyIconUrl, earned: !!(e.get(t.trophyId) || {}).earned, earnedAt: (e.get(t.trophyId) || {}).earnedDateTime || "" })) });
  } catch (err) { res.status(502).json({ error: "Could not load trophies from PlayStation." }); }
});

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
  return { id: old ? old.id : mk(), name, note: String(body.note || "").trim().slice(0, 2000), image: cleanImage(body.image), trophies };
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
// Adds a game from the PSN account to the catalog, so its trophies can get guides.
app.post("/api/admin/import", requireAdmin, (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 120);
  const list = (Array.isArray(req.body.trophies) ? req.body.trophies : []).slice(0, 800)
    .map(t => ({ tier: String((t || {}).tier), name: String((t || {}).name || "").trim().slice(0, 120), detail: String((t || {}).detail || "").trim().slice(0, 300) }))
    .filter(t => TIERS.includes(t.tier) && t.name);
  if (!name || !list.length) return res.status(400).json({ error: "Missing game details." });
  const all = load();
  let g = all.find(x => norm(x.name) === norm(name));
  if (!g) { g = { id: mk(), name, note: "", image: cleanImage(req.body.image), trophies: [] }; all.unshift(g); }
  for (const t of list) if (!g.trophies.some(x => x.tier === t.tier && norm(x.name) === norm(t.name))) g.trophies.push({ id: mk(), ...t, guide: null });
  save(all); res.json(g);
});
app.put("/api/admin/games/:id/trophies/:tid/guide", requireAdmin, (req, res) => {
  const all = load(), g = all.find(x => x.id === req.params.id), t = g && g.trophies.find(x => x.id === req.params.tid);
  if (!t) return res.status(404).json({ error: "Not found." });
  const link = String(req.body.link || "").trim().slice(0, 500), body = String(req.body.body || "").trim().slice(0, 30000);
  if (!body) return res.status(400).json({ error: "Add the guide text." });
  t.guide = { source: "PSNProfiles", link: /^https?:\/\//.test(link) ? link : "", body }; save(all); res.json(t);
});
app.delete("/api/admin/games/:id/trophies/:tid/guide", requireAdmin, (req, res) => {
  const all = load(), g = all.find(x => x.id === req.params.id), t = g && g.trophies.find(x => x.id === req.params.tid);
  if (!t) return res.status(404).json({ error: "Not found." }); t.guide = null; save(all); res.json({ ok: true });
});

app.use("/admin", express.static(path.join(__dirname, "public", "admin")));
app.use("/", express.static(path.join(__dirname, "public", "site")));
app.listen(PORT, () => console.log(`Site:  http://localhost:${PORT}/\nAdmin: http://localhost:${PORT}/admin/`));
