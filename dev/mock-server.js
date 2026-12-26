// dev/mock-server.js — local test server for AURA with fake data and no Google sign-in.
//
//   node dev/mock-server.js            (or preview_start "aura-demo")  →  http://localhost:8124
//
// It serves the app's files like `python -m http.server`, plus a stand-in for the Firebase Realtime
// Database REST API at /__mockdb/<path>.json (GET / PUT / PATCH / POST / DELETE, shallow=true,
// print=silent, orderBy="$key" with startAt/endAt). app.js turns on demo mode when it is opened on
// port 8124 of localhost / 127.0.0.1 (see AURA_DEMO there): it skips the sign-in gate with a fake
// account and points getFirebaseDbUrl() here, so nothing reaches the real database.
//
// The data starts from dev/seed.json (made by dev/make_seed.py, which this runs once if the file is
// missing) and lives in memory only: restart the server, or POST /__mock/reset, to get the seed back.
// Every write is logged to the console, so preview_logs shows exactly what the app wrote.
//
// Partners: http://localhost:8124 signs in as partner A, http://127.0.0.1:8124 as partner B. They are
// different origins, so each keeps its own localStorage / IndexedDB, like two phones. ?as=A|B overrides.
//
// POST /__mock/expire?token=<t> makes every request carrying that ID token fail with 401, like a phone that
// comes back after the token ran out (the demo account's token is "demo-token"). /__mock/reset undoes it.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const PORT = parseInt(process.env.PORT || process.argv[2] || "8124", 10);
const ROOT = path.resolve(__dirname, "..");
const SEED = path.join(__dirname, "seed.json");

// Never served even though they sit in the app folder.
const BLOCKED = [/^secrets(\/|$)/i, /^API 모음\.txt$/i, /^\.git(\/|$)/, /^\.env/i, /^\.hosting-dist(\/|$)/, /^\.firebase(\/|$)/];

const MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
    ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
    ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".txt": "text/plain; charset=utf-8", ".wasm": "application/wasm"
};

function loadSeed() {
    if (!fs.existsSync(SEED)) {
        console.log("[mock] dev/seed.json is missing — running dev/make_seed.py once…");
        const r = spawnSync("python", [path.join(__dirname, "make_seed.py")], { stdio: "inherit" });
        if (r.status !== 0 || !fs.existsSync(SEED)) {
            console.error("[mock] could not build the seed. Run `python dev/make_seed.py` (needs Pillow) and start again.");
            process.exit(1);
        }
    }
    return JSON.parse(fs.readFileSync(SEED, "utf8"));
}

let data = loadSeed();

// ── tiny Realtime Database ────────────────────────────────────────────────────────────────────────
function splitPath(p) { return p.split("/").filter(Boolean).map(decodeURIComponent); }

function getAt(parts) {
    let node = data;
    for (const k of parts) {
        if (node === null || typeof node !== "object" || !(k in node)) return null;
        node = node[k];
    }
    return node === undefined ? null : node;
}

// Firebase drops empty objects and nulls; mirror that so reads look the same.
function prune(v) {
    if (v === null || typeof v !== "object") return v;
    const out = Array.isArray(v) ? {} : {};
    const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v);
    for (const [k, x] of entries) {
        const p = prune(x);
        if (p !== null && p !== undefined) out[k] = p;
    }
    if (!Object.keys(out).length) return null;
    // Arrays round-trip as arrays when their keys are 0..n-1 (Firebase returns arrays for dense numeric keys).
    const keys = Object.keys(out);
    if (keys.every((k, i) => k === String(i))) return keys.map(k => out[k]);
    return out;
}

function setAt(parts, value) {
    value = prune(value);
    if (!parts.length) { data = value && typeof value === "object" ? value : {}; return; }
    let node = data;
    for (let i = 0; i < parts.length - 1; i++) {
        const k = parts[i];
        if (node[k] === null || typeof node[k] !== "object") {
            if (value === null) return;   // deleting under a path that doesn't exist
            node[k] = {};
        }
        node = node[k];
    }
    const last = parts[parts.length - 1];
    if (value === null) delete node[last];
    else node[last] = value;
    cleanupEmpty(parts.slice(0, -1));
}

// Removing the last child removes the parent too, as in Firebase.
function cleanupEmpty(parts) {
    for (let n = parts.length; n > 0; n--) {
        const parent = getAt(parts.slice(0, n - 1));
        const k = parts[n - 1];
        if (parent && typeof parent === "object" && parent[k] && typeof parent[k] === "object" && !Object.keys(parent[k]).length) delete parent[k];
        else break;
    }
}

let pushCounter = 0;
function pushId() {
    const chars = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
    let t = Date.now(), s = "";
    for (let i = 0; i < 8; i++) { s = chars[t % 64] + s; t = Math.floor(t / 64); }
    let c = ++pushCounter;
    for (let i = 0; i < 12; i++) { s += chars[c % 64]; c = Math.floor(c / 64); }
    return s;
}

function parseJsonParam(v) { try { return JSON.parse(v); } catch (_) { return v; } }

function queryView(value, q) {
    if (q.get("shallow") === "true") {
        if (value && typeof value === "object") {
            const out = {};
            for (const k of Object.keys(value)) out[k] = true;
            return out;
        }
        return value;
    }
    if (q.get("orderBy") && value && typeof value === "object" && !Array.isArray(value)) {
        const by = parseJsonParam(q.get("orderBy"));
        if (by === "$key") {
            const start = q.has("startAt") ? String(parseJsonParam(q.get("startAt"))) : null;
            const end = q.has("endAt") ? String(parseJsonParam(q.get("endAt"))) : null;
            const out = {};
            for (const k of Object.keys(value).sort()) {
                if (start !== null && k < start) continue;
                if (end !== null && k > end) continue;
                out[k] = value[k];
            }
            return out;
        }
    }
    return value;
}

function sizeOf(v) { const s = JSON.stringify(v); return s ? s.length : 0; }
function short(v) {
    const s = JSON.stringify(v);
    if (!s) return String(v);
    return s.length > 160 ? `${s.slice(0, 120).replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, "data:image…")}… (${Math.round(s.length / 1024)}KB)` : s;
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", c => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

// Tokens that POST /__mock/expire?token=<t> marked as expired: requests carrying one get Firebase's 401.
const expiredTokens = new Set();

async function handleDb(req, res, dbPath, q) {
    const parts = splitPath(dbPath.replace(/\.json$/, ""));
    const silent = q.get("print") === "silent";
    const send = (status, value) => {
        if (silent && req.method !== "GET") { res.writeHead(204); res.end(); return; }
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(value === undefined ? null : value));
    };
    const label = "/" + parts.join("/");
    if (expiredTokens.has(q.get("auth"))) {
        res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end('{"error":"Auth token is expired"}');
        return;
    }
    try {
        if (req.method === "GET") return send(200, queryView(getAt(parts), q));
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : null;
        if (req.method === "PUT") {
            setAt(parts, body);
            console.log(`[mock] PUT    ${label}  ${short(body)}`);
            return send(200, body);
        }
        if (req.method === "PATCH") {
            if (!body || typeof body !== "object") return send(400, { error: "PATCH needs an object" });
            for (const [k, v] of Object.entries(body)) setAt(parts.concat(splitPath(k)), v);
            console.log(`[mock] PATCH  ${label}  ${short(body)}`);
            return send(200, body);
        }
        if (req.method === "POST") {
            const id = pushId();
            setAt(parts.concat(id), body);
            console.log(`[mock] POST   ${label}/${id}  ${short(body)}`);
            return send(200, { name: id });
        }
        if (req.method === "DELETE") {
            setAt(parts, null);
            console.log(`[mock] DELETE ${label}`);
            return send(200, null);
        }
        send(405, { error: "method not allowed" });
    } catch (e) {
        console.error(`[mock] ${req.method} ${label} failed:`, e.message);
        send(400, { error: e.message });
    }
}

function serveFile(req, res, urlPath) {
    let rel = decodeURIComponent(urlPath).replace(/^\/+/, "");
    if (!rel) rel = "index.html";
    if (BLOCKED.some(r => r.test(rel))) { res.writeHead(404); res.end("not found"); return; }
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); res.end(); return; }
    fs.stat(file, (err, st) => {
        if (!err && st.isDirectory()) return serveFile(req, res, "/" + rel.replace(/\/?$/, "/") + "index.html");
        if (err) { res.writeHead(404); res.end("not found"); return; }
        res.writeHead(200, {
            "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
            "Content-Length": st.size,
            "Cache-Control": "no-cache"
        });
        if (req.method === "HEAD") { res.end(); return; }
        fs.createReadStream(file).pipe(res);
    });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/__mockdb/") || url.pathname === "/__mockdb") {
        return handleDb(req, res, url.pathname.slice("/__mockdb".length), url.searchParams);
    }
    if (url.pathname === "/__mock/reset" && req.method === "POST") {
        data = loadSeed();
        expiredTokens.clear();
        console.log("[mock] reset to dev/seed.json");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
        return;
    }
    if (url.pathname === "/__mock/expire" && req.method === "POST") {
        expiredTokens.add(url.searchParams.get("token"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
        return;
    }
    if (url.pathname === "/__mock/dump") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(data));
        return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); res.end(); return; }
    serveFile(req, res, url.pathname);
});

server.listen(PORT, () => {
    console.log(`[mock] AURA demo on http://localhost:${PORT} (partner A) and http://127.0.0.1:${PORT} (partner B)`);
    console.log(`[mock] seed: ${Math.round(sizeOf(data) / 1024)}KB, rooms: ${Object.keys(data["aura-rooms"] || {}).join(", ")}`);
});
