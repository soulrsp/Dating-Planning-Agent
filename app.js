/* -------------------------------------------------------------
 * AURA - Lovelier Couple Planner Logic System
 * Naver Maps JS SDK v3 Integration, Firebase Real-Time Sync,
 * Canvas Photo Compression
 * ------------------------------------------------------------- */

// Boot milestones for the ?debug=1 on-screen panel (see index.html). No-ops otherwise.
window.auraDbg("app.js 시작 (Dexie=" + typeof Dexie + ", firebase=" + typeof firebase + ", lucide=" + typeof lucide + ", indexedDB=" + !!window.indexedDB + ")");

// Extra ?debug=1 probes for "the page just sits there" reports (nothing throws, so there's no error
// to show): which service worker controls the page, whether IndexedDB can even be opened here, and
// a notice if Firebase never reports a sign-in state (set by onIdTokenChanged below).
if (window.auraDebugOn) {
    const swc = navigator.serviceWorker && navigator.serviceWorker.controller;
    window.auraDbg("서비스워커 제어: " + (swc ? swc.scriptURL.split("/").pop() : "없음"));
    const probeStart = Date.now();
    try {
        const probe = indexedDB.open("aura-probe");
        probe.onsuccess = () => {
            probe.result.close();
            indexedDB.deleteDatabase("aura-probe");
            window.auraDbg("IndexedDB 열기 OK (" + (Date.now() - probeStart) + "ms)");
        };
        probe.onerror = () => window.auraDbg("IndexedDB 열기 실패: " + (probe.error && probe.error.message));
        probe.onblocked = () => window.auraDbg("IndexedDB 차단됨");
    } catch (e) {
        window.auraDbg("IndexedDB 예외: " + e.message);
    }
    setTimeout(() => {
        if (!window.__auraAuthSeen) window.auraDbg("⚠ 6초가 지나도 로그인 상태 응답이 없음 (Firebase Auth 초기화 대기 중)");
    }, 6000);
}

// Demo mode — local testing only. dev/mock-server.js serves the app on port 8124 together with a fake
// Realtime Database at /__mockdb, seeded with an invented couple (dev/make_seed.py). Opened there, the
// app signs in as a made-up account without Google (localhost = partner A, 127.0.0.1 = partner B, ?as=A|B
// overrides), opens room "demo" and reads and writes only the mock server (getFirebaseDbUrl). It never
// turns on for any other host or port, so the deployed app can't enter it; and even if it somehow did,
// the real database would still refuse the fake token.
const AURA_DEMO = (() => {
    if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname) || location.port !== "8124") return null;
    const asParam = (new URLSearchParams(location.search).get("as") || "").toUpperCase();
    const who = asParam === "A" || asParam === "B" ? asParam : (location.hostname === "127.0.0.1" ? "B" : "A");
    return { who, email: `demo-${who.toLowerCase()}@aura.test`, dbUrl: location.origin + "/__mockdb", room: "demo" };
})();
if (AURA_DEMO && window.firebase && firebase.auth) {
    const realAuth = firebase.auth;
    const demoError = () => Promise.reject({ code: "demo", message: "데모 모드에서는 할 수 없어요" });
    const user = {
        uid: "demo-" + AURA_DEMO.who, email: AURA_DEMO.email, displayName: "데모 " + AURA_DEMO.who,
        providerData: [{ providerId: "google.com", email: AURA_DEMO.email }],
        getIdToken: async () => "demo-token",
        linkWithCredential: demoError
    };
    const stub = {
        currentUser: user,
        setPersistence: async () => { },
        getRedirectResult: async () => ({ user: null }),
        onIdTokenChanged(cb) { setTimeout(() => cb(user), 0); return () => { }; },
        onAuthStateChanged(cb) { setTimeout(() => cb(user), 0); return () => { }; },
        signOut: async () => { alert("데모 모드는 로그아웃이 없어요. 상대방으로 보려면 http://127.0.0.1:8124 를 여세요."); },
        signInWithPopup: demoError, signInWithRedirect: demoError,
        signInWithEmailAndPassword: demoError, sendPasswordResetEmail: demoError
    };
    const demoAuth = () => stub;
    ["Auth", "GoogleAuthProvider", "EmailAuthProvider"].forEach(k => { demoAuth[k] = realAuth[k]; });
    firebase.auth = demoAuth;
    document.title = "[데모 " + AURA_DEMO.who + "] " + document.title;
    document.addEventListener("DOMContentLoaded", () => {
        const tag = document.createElement("div");
        tag.textContent = "데모 · " + AURA_DEMO.who;
        tag.style.cssText = "position:fixed;left:6px;top:6px;z-index:99999;padding:2px 8px;border-radius:9px;"
            + "background:#ff4d8d;color:#fff;font:700 11px/1.6 sans-serif;opacity:.85;pointer-events:none";
        document.body.appendChild(tag);
    });
}

// ?recover=1 opens a recovery screen instead of the app: nothing is pulled from the cloud, nothing on
// this device is cleaned up or overwritten, and the person can push what THIS device still has back to
// the cloud, place by place. See runRecoveryMode() at the end of the file. It exists because every
// normal launch syncs down from the cloud within seconds — so a device that still holds the only good
// copy of something the cloud lost would otherwise destroy that copy the moment it's opened.
const RECOVER_MODE = /[?&]recover=1(&|$)/.test(location.search);

// Photos are stored inline as base64 (~200KB each; the couple's room has 400+, ~80MB). Putting every
// one into the page as <img src="data:..."> up front made each render parse and decode all of it,
// which is what made the app crawl on a phone. Instead each <img> starts as a 1px placeholder and
// gets its real source only when it's about to scroll into view. The sources live in a WeakMap, not
// in the HTML, so building a few hundred of these is cheap.
const LAZY_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const lazyPhotoSources = new WeakMap();
const lazyPhotoObserver = ("IntersectionObserver" in window)
    ? new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            const img = entry.target;
            lazyPhotoObserver.unobserve(img);
            const src = lazyPhotoSources.get(img);
            if (src) img.src = src;
        });
    }, { rootMargin: "400px" })
    : null;
function setLazyPhoto(img, src) {
    if (!lazyPhotoObserver) {
        img.src = src;
        return;
    }
    lazyPhotoSources.set(img, src);
    img.src = LAZY_PIXEL;
    lazyPhotoObserver.observe(img);
}

// 1. Initialize Dexie Database
const db = new Dexie("AuraDatePlannerDB");
db.version(2).stores({
    places: "++id, name, category, url, lat, lng, priority, notes, isVisited, rating, review, expense, payer, peopleCount, photo, createdAt"
});
// v3 adds the "꾸민 사진" album (collages / filtered photos — section 16). Rows carry their room id,
// since unlike places this table isn't emptied wholesale on a room switch.
db.version(3).stores({
    places: "++id, name, category, url, lat, lng, priority, notes, isVisited, rating, review, expense, payer, peopleCount, photo, createdAt",
    creations: "id, room, createdAt"
});

// Every row carries its photos inline (base64, ~200KB each — 80MB+ for the couple's room), so each
// db.places.toArray() copies ALL of that out of IndexedDB (~130ms on a desktop, far more on a phone).
// App startup alone did that 8-9 times: stats, list, calendar, map, widget, sync diffing... all asking
// for the same table that nothing had changed in between. getPlaces() hands them one shared read
// instead, and any write to the table (hooks) or change from another tab drops it so the next call
// reads fresh. It returns a copy of the array (callers sort/filter freely) but NOT of the rows, so
// treat the rows as read-only; anything that needs to edit a row should db.places.update() it, which
// also invalidates this.
let placesSnapshot = null;
function invalidatePlacesSnapshot() { placesSnapshot = null; }
function getPlaces() {
    if (!placesSnapshot) {
        const read = db.places.toArray();
        placesSnapshot = read;
        read.catch(() => { if (placesSnapshot === read) placesSnapshot = null; });
    }
    return placesSnapshot.then(rows => rows.slice());
}
db.places.hook("creating", invalidatePlacesSnapshot);
db.places.hook("updating", invalidatePlacesSnapshot);
db.places.hook("deleting", invalidatePlacesSnapshot);
// Table.clear() doesn't run the per-row hooks above, and other tabs write to the same database.
if (Dexie.on && typeof Dexie.on === "function") Dexie.on("storagemutated", invalidatePlacesSnapshot);

// 2. State & Settings Variables
let map = null;
let leafletMarkersGroup = null;
let naverMarkers = [];
let naverSearchMarkers = [];
let activeInfoWindow = null;
let isNaverMapActive = false;

let currentActiveTab = "dashboard";
let currentPlacesFilter = "wishlist"; 

// Couple Info & Settings (LocalStorage)
//
// naverClientId / kakaoApiKey are PUBLIC client-side keys — they are meant to ship in the page and are
// protected by the domain allowlist configured in the Ncloud / Kakao Developers consoles.
// No real secret is stored client-side any more: the Naver Search API (which needed one) was removed
// because its endpoints cannot be called from a browser at all. See docs in secrets/README.md.
let geminiApiKey = localStorage.getItem("aura_gemini_key") || "";
let naverClientId = localStorage.getItem("aura_naver_client_id") || "xaxinl85gc";

// Earlier builds hardcoded a Naver Search secret AND force-wrote it into localStorage. The Search API
// is gone now, but the leaked value still has to be purged from browsers that ran those builds.
const LEAKED_NAVER_SECRETS = [
    "oIG5ArjuqTMzfbXwQsy6OlWcORrWxX08x3fmuMbB",
    "olG5ArjuqTMzfbXwQsy6OIWcORrWxX08x3fmuMbB"
];
if (localStorage.getItem("aura_naver_search_secret") !== null) {
    const wasLeaked = LEAKED_NAVER_SECRETS.includes(localStorage.getItem("aura_naver_search_secret"));
    localStorage.removeItem("aura_naver_search_secret");
    localStorage.removeItem("aura_naver_search_id");
    if (wasLeaked) {
        console.warn("[Security] 유출된 네이버 시크릿을 localStorage에서 제거했습니다. Ncloud 콘솔에서 키를 재발급하세요.");
    }
}

let kakaoApiKey = localStorage.getItem("aura_kakao_key") || "132caa45ef567c45aca49b350fc0178f";

// Rooms whose public map keys are fixed in code. For these the keys are ALWAYS these values: never
// taken from this phone's storage, never written to or read from the room cloud. Before v426 every
// phone pushed its own naverClientId into the room on start-up and the others adopted it, so one
// phone holding a different id (the iPhone home-screen app that first opened the empty room 0 with the
// default id) switched the map for both phones to an id not registered for this domain —
// "네이버 지도 Open API 인증이 실패했습니다".
const PINNED_MAP_KEYS = {
    "77": { naverClientId: "stouz9nm0e", kakaoApiKey: "132caa45ef567c45aca49b350fc0178f" }
};
let isKakaoPlacesActive = false;

// TourAPI key is a personal, quota-limited data.go.kr credential (unlike naverClientId/kakaoApiKey
// above) — like geminiApiKey, it stays local-only and is never synced through room settings, so one
// person's daily quota never leaks to or gets burned by other couples using this app.
let tourApiKey = localStorage.getItem("aura_tourapi_key") || "";

// Map Search Performance Layer: in-session result cache and stale-result cancellation
const mapSearchResultCache = new Map(); // normalizedQuery -> { results, timestamp }
const MAP_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
let mapSearchGeneration = 0; // bumped on every new search; stale async chains check this before rendering
let partnerAName = localStorage.getItem("aura_partner_a_name") || "SH";
let partnerBName = localStorage.getItem("aura_partner_b_name") || "SA";
// Resolved from the URL immediately (not deferred to DOMContentLoaded) because room-scoped state
// below (memory photos) needs the correct room before it initializes, not after.
// Room ids come from links people tap (?room=...) and end up in cloud paths and on screen, so only
// letters (incl. Korean), digits, "_" and "-" are kept. Anything else — markup, quotes, or the
// . $ # [ ] / characters Firebase forbids in keys — is dropped.
function sanitizeRoomId(value) {
    return String(value || "").normalize("NFC").replace(/[^\p{L}\p{N}_-]/gu, "").slice(0, 64);
}
let syncRoomId = sanitizeRoomId(new URLSearchParams(window.location.search).get("room"))
    || (AURA_DEMO ? AURA_DEMO.room : sanitizeRoomId(localStorage.getItem("aura_sync_room_id"))) || "0";
// True when neither the link nor this device named a room, so "0" is just the fallback. That happens on
// a freshly added iPhone home-screen icon: it keeps its own storage apart from Safari, so the room
// Safari remembered isn't there. Shown as a "우리 방 번호" prompt on the dashboard (auraRoomPrompt).
// A stored "0" counts too: the settings form saves whatever room is showing, fallback included.
const ROOM_IS_FALLBACK = !AURA_DEMO && !sanitizeRoomId(new URLSearchParams(window.location.search).get("room"))
    && ["", "0"].includes(sanitizeRoomId(localStorage.getItem("aura_sync_room_id")));
// Keep the room in the address bar, so "홈 화면에 추가" made from any page of the app captures it.
(function keepRoomInUrl() {
    try {
        const u = new URL(window.location.href);
        if (!ROOM_IS_FALLBACK && !u.searchParams.get("room")) {
            u.searchParams.set("room", syncRoomId);
            history.replaceState(history.state, "", u.toString());
        }
    } catch (_) {}
})();
function auraRoomPrompt() {
    if (!ROOM_IS_FALLBACK || document.getElementById("room-prompt")) return;
    const host = document.getElementById("tab-dashboard");
    if (!host) return;
    const box = document.createElement("div");
    box.id = "room-prompt";
    box.className = "card room-prompt";
    box.innerHTML = `<div class="room-prompt-title">🔑 우리 방 번호를 알려주세요</div>
        <div class="room-prompt-text">방 번호 없이 열려서 빈 화면이 보이고 있어요. 홈 화면 아이콘으로 처음 열면 이럴 수 있어요. 한 번만 넣으면 이 기기가 기억해요.</div>
        <div class="room-prompt-row"><input type="text" id="room-prompt-input" inputmode="numeric" placeholder="방 번호 (예: 77)" maxlength="64">
        <button type="button" class="btn btn-primary" id="room-prompt-go">열기</button></div>`;
    host.prepend(box);
    const go = () => {
        const id = sanitizeRoomId(document.getElementById("room-prompt-input").value);
        if (!id) return;
        try { localStorage.setItem("aura_sync_room_id", id); } catch (_) {}
        const u = new URL(window.location.href);
        u.searchParams.set("room", id);
        window.location.replace(u.toString());
    };
    document.getElementById("room-prompt-go").addEventListener("click", go);
    document.getElementById("room-prompt-input").addEventListener("keydown", e => { if (e.key === "Enter") go(); });
}
document.addEventListener("DOMContentLoaded", auraRoomPrompt);
// Every request to this URL carries the signed-in user's ID token (patchFetchForAuth), so a custom
// database URL may only be a Firebase Realtime Database origin — never an arbitrary server that
// would receive the token. Returns the normalized origin, or "" when the value isn't one.
function normalizeFirebaseDbUrl(value) {
    const v = String(value || "").trim();
    if (!v) return "";
    try {
        const u = new URL(v);
        const okHost = /^[a-z0-9-]+\.firebaseio\.com$/i.test(u.hostname) ||
                       /^[a-z0-9-]+\.[a-z0-9-]+\.firebasedatabase\.app$/i.test(u.hostname);
        if (u.protocol !== "https:" || !okHost || u.port || u.username || u.password) return "";
        return u.origin;
    } catch (e) {
        return "";
    }
}
let customFirebaseUrl = normalizeFirebaseDbUrl(localStorage.getItem("aura_firebase_url"));
let coupleDates = loadCoupleDates(); // anniversary + birthdays for this room — see section 11a

// Cloud Sync Engine variables
const DEFAULT_FIREBASE_DB_URL = 'https://dating-planning-agent-default-rtdb.asia-southeast1.firebasedatabase.app';
function getFirebaseDbUrl() {
    if (AURA_DEMO) return AURA_DEMO.dbUrl;
    return customFirebaseUrl || DEFAULT_FIREBASE_DB_URL;
}

// --- Auth Gate ---------------------------------------------------------------------------------
// Requires Google sign-in before the app (or any Firebase read/write) runs. This client-side gate
// only checks "is this a signed-in Google account" — it does NOT decide which room a person may
// read/write. That's enforced server-side, per room, by the Realtime Database security rules
// (configured in the Firebase console): each room's rule lists the specific two emails allowed
// into that room, so multiple couples can each have their own private ?room=xxx under one project
// without this file needing to know who's invited to which room. The fetch() patch further down is
// what actually lets a signed-in request reach those rules — it can still be denied there.
let currentIdToken = null;
let resolveAuthGate = null;
const authGateReady = new Promise(resolve => { resolveAuthGate = resolve; });
function waitForAuthGate() { return authGateReady; }

(function setupAuthGate() {
    // The main DOMContentLoaded handler calls lucide.createIcons() too, but only after
    // waitForAuthGate() resolves — the gate's own icons (shown *before* that) need it now.
    if (window.lucide) lucide.createIcons();

    const gateEl = document.getElementById("auth-gate");
    const appEl = document.getElementById("app-container");
    const errorEl = document.getElementById("auth-gate-error");
    const messageEl = document.getElementById("auth-gate-message");
    const signInBtn = document.getElementById("btn-google-signin");
    const signOutBtn = document.getElementById("btn-google-signout");
    const emailLabel = document.getElementById("auth-current-email");

    function showGateError(msg) {
        if (errorEl) { errorEl.textContent = msg; errorEl.style.display = "block"; }
    }

    // Explicit, rather than relying on the SDK default — and logged, because "signed in but asked to
    // log in again every time the app is reopened" on iOS home-screen apps usually means IndexedDB
    // (what LOCAL persistence is backed by) isn't actually surviving app termination in that
    // WKWebView, which the SDK doesn't surface anywhere unless you look for it.
    firebase.auth().setPersistence(firebase.auth.Auth.Persistence.LOCAL)
        .catch((e) => console.error('[Auth] setPersistence failed — session will not survive reload:', e));

    // Installed PWAs (opened from a home-screen icon, "standalone" display mode) generally can't
    // complete signInWithPopup() — there's no browser chrome for a popup to open into.
    // signInWithRedirect() works around that on Android, but on iOS it doesn't: the WKWebView behind
    // an "Add to Home Screen" icon hangs forever on Google's "Continue to the app..." page and never
    // returns (confirmed — this is what broke sign-in after reinstalling). That's an iOS/WebKit
    // limitation, not something fixable here. Modern iOS shares site storage between Safari and the
    // home-screen icon for the same origin, so signing in via a normal Safari tab once is the actual
    // fix — onIdTokenChanged below picks that up automatically the next time the icon is reopened.
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const isIOS = /iP(hone|od|ad)/.test(navigator.platform) || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1);
    // Mobile browsers (not just installed/standalone ones) handle signInWithPopup() poorly — the
    // popup window either never opens cleanly or hangs without rejecting. Each such attempt still
    // spins up a real WKWebView/browser context that doesn't always get torn down promptly, and
    // repeated taps (because nothing visibly happened) stack more of them up — this is what was
    // making the whole phone sluggish, not just this page. Firebase's own guidance is to skip
    // popup and go straight to redirect on mobile web for exactly this reason.
    const isMobileDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

    // Google actively refuses OAuth sign-in inside embedded app webviews (Naver, KakaoTalk,
    // Instagram, Facebook, Line, ...) — "disallowed_useragent" — no matter which flow (popup/
    // redirect) is used. That's a Google policy check on the user agent string itself, not
    // something we can work around client-side; the only fix is opening the link in a real
    // browser (Safari/Chrome) via the in-app browser's own "다른 브라우저로 열기" menu.
    const isInAppBrowser = /NAVER\(inapp|KAKAOTALK|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent);

    // Email + password sign-in (same Firebase account: the password is linked to the Google account in
    // Settings, see auraSetPassword). It's the way in where Google sign-in can't run — app webviews and
    // the iOS home-screen icon — so there the form opens straight away instead of behind a link.
    const emailBox = document.getElementById("auth-email-box");
    const emailForm = document.getElementById("auth-email-form");
    const emailToggle = document.getElementById("btn-email-toggle");
    const emailInput = document.getElementById("auth-email");
    const passwordInput = document.getElementById("auth-password");
    function openEmailForm() {
        if (emailForm) emailForm.style.display = "flex";
        if (emailToggle) emailToggle.style.display = "none";
    }
    if (emailToggle) emailToggle.addEventListener("click", openEmailForm);
    try { if (emailInput) emailInput.value = localStorage.getItem("aura_last_email") || ""; } catch (_) {}

    if (isInAppBrowser && signInBtn) {
        signInBtn.style.display = "none";
        openEmailForm();
        if (messageEl) {
            messageEl.textContent = "네이버, 카카오톡 앱 안에서는 구글 로그인이 막혀 있어요. 설정 탭에서 만든 비밀번호로 아래에서 로그인하거나, 오른쪽 메뉴의 '다른 브라우저로 열기'(사파리·크롬)로 열어주세요.";
        }
    } else if (isStandalone && isIOS && signInBtn) {
        signInBtn.style.display = "none";
        openEmailForm();
        if (messageEl) {
            messageEl.textContent = "iOS 홈 화면 앱에서는 구글 로그인이 끝까지 진행되지 않아요. 설정 탭에서 만든 비밀번호로 아래에서 로그인하거나, 사파리에서 이 주소로 한 번 구글 로그인해주세요 — 그 다음부터는 이 아이콘으로도 자동으로 로그인됩니다.";
        }
    }

    function emailAuthErrorText(e) {
        const c = (e && e.code) || "";
        if (c === "auth/invalid-credential" || c === "auth/wrong-password" || c === "auth/user-not-found" || c === "auth/invalid-login-credentials")
            return "메일 주소나 비밀번호가 맞지 않아요. 비밀번호를 아직 안 만들었다면, 사파리·크롬에서 구글로 로그인한 뒤 설정 탭에서 먼저 만들어주세요.";
        if (c === "auth/invalid-email") return "메일 주소 형식이 맞지 않아요.";
        if (c === "auth/too-many-requests") return "시도가 너무 많았어요. 잠시 후 다시 해주세요.";
        if (c === "auth/network-request-failed") return "인터넷 연결을 확인해주세요.";
        if (c === "auth/operation-not-allowed") return "이메일 로그인이 아직 켜져 있지 않아요 (Firebase 콘솔 설정).";
        return "로그인에 실패했습니다: " + ((e && e.message) || c);
    }
    if (emailForm) {
        emailForm.addEventListener("submit", async (ev) => {
            ev.preventDefault();
            if (errorEl) errorEl.style.display = "none";
            const email = (emailInput.value || "").trim();
            const btn = document.getElementById("btn-email-signin");
            if (btn) btn.disabled = true;
            try {
                await firebase.auth().signInWithEmailAndPassword(email, passwordInput.value);
                try { localStorage.setItem("aura_last_email", email); } catch (_) {}
                passwordInput.value = "";
            } catch (e) {
                console.warn("[Auth] email sign-in failed:", e.code);
                showGateError(emailAuthErrorText(e));
            } finally {
                if (btn) btn.disabled = false;
            }
        });
    }
    const resetBtn = document.getElementById("btn-email-reset");
    if (resetBtn) {
        resetBtn.addEventListener("click", async () => {
            const email = (emailInput.value || "").trim();
            if (!email) { showGateError("메일 주소를 먼저 적어주세요."); return; }
            try {
                await firebase.auth().sendPasswordResetEmail(email);
                showGateError(`${email}로 비밀번호 재설정 메일을 보냈어요 (스팸함도 확인해주세요). 메일의 링크에서 새 비밀번호를 정한 뒤 여기서 로그인하면 돼요.`);
            } catch (e) {
                showGateError(emailAuthErrorText(e));
            }
        });
    }

    // A normal iOS Safari tab (not the home-screen icon, not an in-app browser). Redirect sign-in
    // breaks here: the app lives on github.io but Firebase keeps the sign-in state on firebaseapp.com,
    // and Safari blocks that cross-site storage, so after Google sends the user back,
    // getRedirectResult() finds nothing and the login screen just reappears (white flash, then the
    // same login screen, forever). Popup sign-in doesn't depend on that returning-page lookup, so try
    // it first; fall back to redirect only if the popup itself is blocked/unsupported.
    // Not needed once the app is served from Firebase Hosting itself: then the app and the sign-in
    // helper share one origin, there's no cross-site storage to block, and plain redirect (the
    // mobile default below) works reliably.
    const isSameOriginAuth = location.hostname === "dating-planning-agent.firebaseapp.com";
    const isIOSSafariTab = isIOS && !isStandalone && !isInAppBrowser && !isSameOriginAuth;

    async function startSignIn() {
        signInBtn.disabled = true;
        if (errorEl) errorEl.style.display = "none";
        const provider = new firebase.auth.GoogleAuthProvider();
        if (isIOSSafariTab) {
            try {
                await firebase.auth().signInWithPopup(provider);
            } catch (e) {
                console.warn('[Auth] iOS Safari popup sign-in failed:', e.code, e.message);
                // The user closing the popup themselves isn't a failure to work around.
                if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') {
                    signInBtn.disabled = false;
                    return;
                }
                try {
                    await firebase.auth().signInWithRedirect(provider);
                } catch (e2) {
                    showGateError("로그인에 실패했습니다: " + e2.message);
                    signInBtn.disabled = false;
                }
            }
            return;
        }
        if (isStandalone || isMobileDevice) {
            try {
                await firebase.auth().signInWithRedirect(provider);
            } catch (e) {
                showGateError("로그인에 실패했습니다: " + e.message);
                signInBtn.disabled = false;
            }
            return;
        }
        try {
            await firebase.auth().signInWithPopup(provider);
        } catch (e) {
            // auth/popup-blocked, auth/operation-not-supported-in-this-environment, etc. — retry via
            // redirect instead of just failing outright.
            try {
                await firebase.auth().signInWithRedirect(provider);
            } catch (e2) {
                showGateError("로그인에 실패했습니다: " + e2.message);
                signInBtn.disabled = false;
            }
        }
    }

    // Firebase takes a moment (sometimes 6+ seconds on a phone) to work out whether anyone is signed in.
    // Until it answers, the gate used to show a live "Google로 로그인" button — which looks exactly like
    // "you're logged out", invites a tap, and starts a second sign-in on top of a login that was fine.
    // Show "확인 중" instead, and only offer the button once Firebase says nobody is signed in (or has
    // been silent for a long while).
    const originalGateMessage = messageEl ? messageEl.textContent : "";
    let authAnswered = false;
    let checkingTimer = null;
    function setGateChecking(on, lateNotice) {
        if (emailBox) emailBox.style.visibility = on ? "hidden" : "";
        if (!signInBtn || signInBtn.style.display === "none") return;   // the in-app/iOS-home-screen cases hide it for good
        signInBtn.style.visibility = on ? "hidden" : "";
        if (messageEl) messageEl.textContent = on ? "로그인 상태를 확인하는 중이에요…" : (lateNotice || originalGateMessage);
    }
    setGateChecking(true);
    checkingTimer = setTimeout(() => {
        if (!authAnswered) setGateChecking(false, "로그인 확인이 평소보다 오래 걸리고 있어요. 계속 안 되면 아래 버튼으로 직접 로그인해주세요.");
    }, 20000);

    if (signInBtn) {
        signInBtn.addEventListener("click", startSignIn);
    }

    // Surface any error from a signInWithRedirect() that just completed (e.g. after returning from
    // the Google login page) — otherwise a failure there has nowhere to report to.
    firebase.auth().getRedirectResult().then((r) => {
        window.auraDbg("redirect 결과: " + (r && r.user ? "로그인 성공" : "없음"));
    }).catch((e) => {
        window.auraDbg("redirect 오류: " + (e.code || "") + " " + e.message);
        showGateError("로그인에 실패했습니다: " + e.message);
        if (signInBtn) signInBtn.disabled = false;
    });

    if (signOutBtn) {
        signOutBtn.addEventListener("click", () => {
            localStorage.removeItem("aura_signed_in_hint");
            firebase.auth().signOut();
        });
    }

    firebase.auth().onIdTokenChanged(async (user) => {
        window.__auraAuthSeen = true;
        window.auraDbg("auth 상태: " + (user ? "로그인됨" : "로그아웃"));
        authAnswered = true;
        clearTimeout(checkingTimer);
        setGateChecking(false);
        // Remembered so the NEXT launch can show this device's saved data without waiting on Firebase.
        if (user) localStorage.setItem("aura_signed_in_hint", "1");
        else localStorage.removeItem("aura_signed_in_hint");
        if (!user) {
            currentIdToken = null;
            if (gateEl) gateEl.style.display = "flex";
            if (appEl) appEl.style.display = "none";
            if (signInBtn) signInBtn.disabled = false;
            return;
        }

        // Any signed-in Google account gets past this gate — whether they can actually read/write
        // a given ?room=xxx is decided by that room's own database rule, not here (see comment above).
        currentIdToken = await user.getIdToken();
        if (emailLabel) emailLabel.textContent = user.email;
        auraRenderPasswordStatus(user);
        if (gateEl) gateEl.style.display = "none";
        if (appEl) appEl.style.display = RECOVER_MODE ? "none" : "";
        if (resolveAuthGate) { resolveAuthGate(); resolveAuthGate = null; }
    });
})();

// Settings → "네이버·카톡 앱에서 열기용 비밀번호". Links an email/password credential to the account that
// is signed in now (normally the Google one), so signing in later with that email + password lands in
// the SAME Firebase user — same email in the ID token, so the room's database rule still lets it in.
// If a password is already linked, this changes it.
function auraHasPassword(user) {
    return !!user && (user.providerData || []).some(p => p && p.providerId === "password");
}
function auraRenderPasswordStatus(user) {
    const el = document.getElementById("auth-password-status");
    const btn = document.getElementById("btn-set-password");
    if (!el || !user) return;
    if (auraHasPassword(user)) {
        el.textContent = `✅ 비밀번호가 만들어져 있어요. 네이버·카카오톡 앱 안에서는 로그인 화면의 '이메일·비밀번호로 로그인'에 ${user.email} 과 이 비밀번호를 넣으면 돼요. 바꾸려면 아래에 새로 적어주세요.`;
        if (btn) btn.textContent = "비밀번호 바꾸기";
    }
}
window.auraSetPassword = async function() {
    const user = firebase.auth().currentUser;
    const p1 = document.getElementById("auth-new-password");
    const p2 = document.getElementById("auth-new-password2");
    if (!user || !p1 || !p2) return;
    if (!user.email) { showToast("이 계정에는 메일 주소가 없어서 비밀번호를 만들 수 없어요.", "danger"); return; }
    if (p1.value.length < 6) { showToast("비밀번호는 6자 이상이어야 해요.", "warning"); return; }
    if (p1.value !== p2.value) { showToast("두 비밀번호가 서로 달라요.", "warning"); return; }
    try {
        if (auraHasPassword(user)) {
            await user.updatePassword(p1.value);
        } else {
            await user.linkWithCredential(firebase.auth.EmailAuthProvider.credential(user.email, p1.value));
        }
        await user.reload();
        p1.value = ""; p2.value = "";
        auraRenderPasswordStatus(firebase.auth().currentUser);
        try { localStorage.setItem("aura_last_email", user.email); } catch (_) {}
        showToast("비밀번호를 저장했어요. 이제 네이버·카톡 앱 안에서도 로그인할 수 있어요 🔑", "success");
    } catch (e) {
        console.warn("[Auth] set password failed:", e.code, e.message);
        if (e.code === "auth/requires-recent-login") showToast("보안을 위해 로그아웃 후 다시 로그인한 다음 저장해주세요.", "warning");
        else if (e.code === "auth/weak-password") showToast("비밀번호가 너무 쉬워요. 더 길게 만들어주세요.", "warning");
        else if (e.code === "auth/operation-not-allowed") showToast("Firebase 콘솔에서 이메일/비밀번호 로그인이 꺼져 있어요.", "danger");
        else if (e.code === "auth/provider-already-linked" || e.code === "auth/credential-already-in-use" || e.code === "auth/email-already-in-use")
            showToast("이 메일 주소에는 이미 비밀번호 계정이 있어요. 로그인 화면의 '비밀번호를 잊었어요'로 다시 정해주세요.", "warning");
        else showToast("비밀번호 저장 실패: " + (e.message || e.code), "danger");
    }
};

// Every Firebase Realtime Database REST call in this file must carry the signed-in user's ID token
// so the database security rules (auth.token.email in the allowlist) authorize it. Patching fetch()
// here — rather than touching every one of the ~20 call sites below — keeps them all working as-is.
//
// The token lives one hour and the SDK renews it from a single ~55-minute timer, which stands still
// while the phone sleeps or the app is in the background. Reusing the string saved at sign-in therefore
// sent an expired token after coming back, and every read and write failed with 401 (seen as "couldn't
// check the cloud's photos" when saving photos). So ask the SDK for the token on each request: it answers
// from memory while the token is good and renews it first when it isn't. A 401 anyway (a phone whose clock
// is off) gets one forced renewal and one retry; at most one forced renewal a minute, because a room this
// account may not open also answers 401.
(function patchFetchForAuth() {
    const nativeFetch = window.fetch.bind(window);
    let forcedRenewal = null, forcedAt = 0;

    async function freshToken(force) {
        const user = firebase.auth().currentUser;
        if (!user) return currentIdToken;
        try {
            currentIdToken = await user.getIdToken(!!force) || currentIdToken;
        } catch (e) {
            console.warn("[Auth] Could not renew the sign-in token:", e.code || e.message);
        }
        return currentIdToken;
    }
    function renewToken() {
        if (!forcedRenewal || Date.now() - forcedAt > 60000) {
            forcedAt = Date.now();
            forcedRenewal = freshToken(true);
        }
        return forcedRenewal;
    }
    async function fetchWithToken(url, opts) {
        const send = token => nativeFetch(url + (url.includes("?") ? "&" : "?") + "auth=" + encodeURIComponent(token), opts);
        const token = await freshToken(false);
        const response = await send(token);
        if (response.status !== 401) return response;
        const renewed = await renewToken();
        return renewed && renewed !== token ? send(renewed) : response;
    }

    window.fetch = function(url, opts) {
        // Match "<origin>/" exactly, so a look-alike host such as "<origin>.evil.com" never gets the token.
        if (typeof url === "string" && url.startsWith(getFirebaseDbUrl() + "/") && currentIdToken) {
            return fetchWithToken(url, opts);
        }
        return nativeFetch(url, opts);
    };
})();

let lastSyncedTimestamp = 0;
// Restored from localStorage: if the tab is closed/reloaded before a save finishes (or its retry),
// the in-memory guard below would otherwise reset to 0 and let the very next loadFromCloud() pull
// the still-stale cloud copy over the edit that never made it out — reproducing the "revert on
// restart" bug even after the upload itself works fine server-side.
let localMutationTimestamp = parseInt(localStorage.getItem('aura_pending_mutation_ts') || '0', 10) || 0;

// All of these are scoped by room (?room=0 vs ?room=77 must never see each other's cached state,
// or their gallery/memory widgets bleed together on the same device/browser).
function memoryPhotosStorageKey() { return `aura_lovely_memories_${syncRoomId}`; }
function memoryPhotosVersionStorageKey() { return `aura_last_memory_photos_version_${syncRoomId}`; }
function photosVersionStorageKey() { return `aura_last_photos_version_${syncRoomId}`; }

// Restored from localStorage for the same reason as localMutationTimestamp above: without this,
// every fresh page load starts back at 0, so the cheap "did anything change" check always looks
// like "yes" even when the locally cached copy (also in localStorage) is already current — forcing
// a full re-download of the photo library / memory gallery once per reload for no reason.
let lastKnownPhotosVersion = parseInt(localStorage.getItem(photosVersionStorageKey()) || '0', 10) || 0;
let lastKnownMemoryPhotosVersion = parseInt(localStorage.getItem(memoryPhotosVersionStorageKey()) || '0', 10) || 0;

function setLastKnownPhotosVersion(v) {
    lastKnownPhotosVersion = v;
    localStorage.setItem(photosVersionStorageKey(), String(v));
}
function setLastKnownMemoryPhotosVersion(v) {
    lastKnownMemoryPhotosVersion = v;
    localStorage.setItem(memoryPhotosVersionStorageKey(), String(v));
}

// The local Dexie database ("AuraDatePlannerDB") is ONE database per browser origin, shared by every
// ?room=<id> opened there — its rows carry no room id. Everything cloud-side is namespaced per room,
// but without this, opening ?room=55 in a browser that had opened ?room=77 left 77's places and photos
// sitting in the local DB: they showed up in room 55's lists, calendar and "우리의 러블리 메모리"
// widget, and loadFromCloud() would even push them into room 55's cloud node when it was empty.
// So remember which room the local DB currently holds, and when a different room is opened, empty it
// (plus the sync bookkeeping that refers to its rows) and let the normal cloud pull refill it with
// only the new room's data. Nothing is lost by this — the cloud copy is the source of truth. The
// first run after this shipped has no marker yet; adopt the current room without wiping, so the
// couple's existing devices don't re-download their whole photo library for no reason.
const LOCAL_DB_ROOM_KEY = "aura_local_db_room";
async function ensureLocalDbMatchesRoom() {
    const owner = localStorage.getItem(LOCAL_DB_ROOM_KEY);
    if (owner === null) {
        localStorage.setItem(LOCAL_DB_ROOM_KEY, syncRoomId);
        return false;
    }
    if (owner === syncRoomId) return false;

    console.warn(`[Room] Local DB held room '${owner}', now opening '${syncRoomId}' — clearing local places.`);
    await db.places.clear();
    invalidatePlacesSnapshot();
    // These refer to the old room's Dexie rows (by id) and its in-flight uploads; they mean nothing
    // for the new room, and a stale "pending" flag would block pulling its data entirely.
    ["aura_pending_place_ids", "aura_pending_place_fields", "aura_pending_photo_place_ids", "aura_pending_mutation_ts", "aura_pending_settings"]
        .forEach(k => localStorage.removeItem(k));
    localMutationTimestamp = 0;
    lastSyncedTimestamp = 0;
    // The "photos unchanged since last pull" marker is per room and survives in localStorage, but the
    // photos it vouches for just got wiped from the DB — reset it or they'd never be re-downloaded.
    localStorage.removeItem(photosVersionStorageKey());
    lastKnownPhotosVersion = 0;
    // 꾸민 사진 rows are tagged with their room; drop other rooms' so one device holds one room's album.
    try { await db.creations.where("room").notEqual(syncRoomId).delete(); } catch (e) {}
    localStorage.setItem(LOCAL_DB_ROOM_KEY, syncRoomId);
    return true;
}

let syncIntervalId = null;
let photoSyncIntervalId = null;
let isUploading = false;
let isDownloading = false;

let defaultMapCoords = [37.5665, 126.9780]; // Seoul Central

// 3. Document Loaded Initialization
document.addEventListener("DOMContentLoaded", async () => {
    // Block here until a signed-in, allowlisted Google account is confirmed — nothing below (sync
    // loop, Firebase reads, event wiring) should run for an unauthenticated or disallowed visitor.
    //
    // One exception, for speed: a device that was signed in last time shows its own saved data right
    // away instead of sitting on the gate while Firebase works out the sign-in (6+ seconds on a phone).
    // Only the parts that need no network or token run before sign-in is confirmed; everything that
    // talks to the cloud waits for it (see the "cloud phase" at the end of this handler). If Firebase
    // then says nobody is signed in, the gate comes back (onIdTokenChanged) and the cloud phase never runs.
    const signedInBefore = !RECOVER_MODE && localStorage.getItem("aura_signed_in_hint") === "1";
    if (signedInBefore) {
        const gateNow = document.getElementById("auth-gate");
        const appNow = document.getElementById("app-container");
        if (gateNow) gateNow.style.display = "none";
        if (appNow) appNow.style.display = "";
        window.auraDbg("이전에 로그인한 기기 — 로그인 확인을 기다리지 않고 저장된 내용을 먼저 표시");
    } else {
        await waitForAuthGate();
    }
    if (RECOVER_MODE) {
        window.auraDbg("복구 모드로 시작 — 클라우드 동기화와 정리 작업을 모두 건너뜀");
        await runRecoveryMode();
        return;
    }
    window.auraDbg("init 시작 (방: " + syncRoomId + ")");
    db.places.count().then(n => window.auraDbg("로컬DB 정상: " + n + "곳")).catch(e => window.auraDbg("로컬DB 실패: " + (e && e.message ? e.message : e)));

    // Populate settings UI from LocalStorage
    // API keys aren't put back into the fields (they're shared through the room now, see
    // loadRoomKeys); the fields only take a new key, and a status line says whether one is set.
    auraRenderKeyStatus();
    document.getElementById("settings-partner-a-name").value = partnerAName;
    document.getElementById("settings-partner-b-name").value = partnerBName;
    document.getElementById("settings-sync-room-id").value = syncRoomId;
    document.getElementById("settings-firebase-url").value = customFirebaseUrl;
    
    // Check for room ID in query string (takes precedence)
    const urlParams = new URLSearchParams(window.location.search);
    const queryRoom = sanitizeRoomId(urlParams.get("room"));
    if (queryRoom) {
        syncRoomId = queryRoom;
        document.getElementById("settings-sync-room-id").value = queryRoom;
        localStorage.setItem("aura_sync_room_id", queryRoom);
    }
    fillCoupleDateSettings();

    // Room "77" ships with pinned map keys so anyone opening ?room=77 works immediately without a
    // trip to 설정. Checked against raw localStorage (not the in-memory var, which already carries
    // its own global fallback) so this only fills in when nothing was explicitly configured — it
    // won't clobber a deliberately customized key, and self-heals if the stored key was ever blanked.
    const roomDefaultKeys = PINNED_MAP_KEYS[syncRoomId];
    if (roomDefaultKeys) {
        naverClientId = roomDefaultKeys.naverClientId;
        kakaoApiKey = roomDefaultKeys.kakaoApiKey;
        localStorage.setItem("aura_naver_client_id", naverClientId);
        localStorage.setItem("aura_kakao_key", kakaoApiKey);
    }

    updatePartnerNamesUI();

    // Map script selection & dynamic load
    if (naverClientId) {
        loadNaverMapScript(naverClientId);
    } else {
        initLeafletMap();
    }

    if (kakaoApiKey) {
        loadKakaoPlacesScript(kakaoApiKey);
    }

    // Before anything reads or pushes local places: make sure the local DB holds THIS room's data
    // and not leftovers from another ?room= opened earlier in this browser.
    await ensureLocalDbMatchesRoom();

    // Local-only first paint from this device's saved data (no token needed). It is redrawn once the
    // cloud phase below has pulled anything new.
    await updateDashboardStats();
    await renderPlacesList();
    await renderCalendar();
    renderLovelyMemoryGallery();
    checkApiKeyAlert();
    window.auraDbg("저장된 내용으로 화면 표시 완료");

    // Lucide Icons Initialization
    lucide.createIcons();

    // Tab Navigation (Desktop & Mobile Bottom Nav)
    document.querySelectorAll(".nav-menu .nav-item, .mobile-bottom-nav .mobile-nav-item").forEach(button => {
        button.addEventListener("click", () => {
            const targetTab = button.getAttribute("data-tab");
            switchTab(targetTab);
        });
    });

    // Quick Add Modal Trigger (guarded with null checks)
    const btnQuickAdd = document.getElementById("btn-quick-add");
    if (btnQuickAdd) btnQuickAdd.addEventListener("click", openAddPlaceModal);
    const btnCloseModal = document.getElementById("btn-close-modal");
    if (btnCloseModal) btnCloseModal.addEventListener("click", closeAddPlaceModal);
    const btnCancelModal = document.getElementById("btn-cancel-modal");
    if (btnCancelModal) btnCancelModal.addEventListener("click", closeAddPlaceModal);
    const formPlaceAdd = document.getElementById("form-place-add");
    if (formPlaceAdd) formPlaceAdd.addEventListener("submit", handleAddPlaceSubmit);
    const addPlaceUrl = document.getElementById("add-place-url");
    if (addPlaceUrl) addPlaceUrl.addEventListener("input", handleMapUrlInput);

    // Edit Place Modal Listeners
    const closeEditBtn = document.getElementById("btn-close-edit-modal");
    if (closeEditBtn) closeEditBtn.addEventListener("click", closeEditPlaceModal);
    const cancelEditBtn = document.getElementById("btn-cancel-edit-modal");
    if (cancelEditBtn) cancelEditBtn.addEventListener("click", closeEditPlaceModal);
    const formEdit = document.getElementById("form-edit-place");
    if (formEdit) formEdit.addEventListener("submit", handleEditPlaceSubmit);

    // Search input listeners for Wishlist and Visited tabs
    const wishSearch = document.getElementById("wishlist-search-input");
    if (wishSearch) wishSearch.addEventListener("input", () => { renderPlacesList(); wishHitsSchedule(); });
    const visitSearch = document.getElementById("visited-search-input");
    if (visitSearch) visitSearch.addEventListener("input", renderPlacesList);

    // Download photos button click
    const btnDownload = document.getElementById("btn-download-photos");
    if (btnDownload) btnDownload.addEventListener("click", downloadAllPhotos);

    // Trigger file selection on preview box click
    const previewBox = document.getElementById("visit-photo-preview");
    if (previewBox) {
        previewBox.addEventListener("click", () => {
            const fileInput = document.getElementById("visit-photo");
            if (fileInput) fileInput.click();
        });
    }

    const editPreviewBox = document.getElementById("edit-place-photo-preview");
    if (editPreviewBox) {
        editPreviewBox.addEventListener("click", () => {
            const editFileInput = document.getElementById("edit-place-photo");
            if (editFileInput) editFileInput.click();
        });
    }

    const editPhotoInput = document.getElementById("edit-place-photo");
    if (editPhotoInput) {
        editPhotoInput.addEventListener("change", handleEditPhotoUploadPreview);
    }

    // Sync Banner Click Listener (Join sync room / Copy sharing URL)
    const banner = document.getElementById("sync-status-banner");
    if (banner) {
        banner.addEventListener("click", async () => {
            if (!syncRoomId) {
                let roomId = prompt("연결할 커플 동기화 방 이름을 입력하세요 (예: love1004, 초코딸기)", "love1004");
                if (!roomId) return;
                roomId = sanitizeRoomId(roomId.trim());
                if (roomId) {
                    syncRoomId = roomId;
                    coupleDates = loadCoupleDates();
                    localStorage.setItem("aura_sync_room_id", roomId);
                    const syncInput = document.getElementById("settings-sync-room-id");
                    if (syncInput) syncInput.value = roomId;
                    
                    const newUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomId)}`;
                    window.history.pushState({ path: newUrl }, '', newUrl);
                    
                    startCloudSyncLoop();
                    
                    await copyShareLinkToClipboard(newUrl);
                    showToast(`동기화 룸 '${roomId}'에 연결되었으며 공유 링크가 복사되었습니다! 💖`, "success");
                }
            } else {
                const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(syncRoomId)}`;
                await copyShareLinkToClipboard(shareUrl);
                showToast("실시간 동기화 공유 링크가 클립보드에 복사되었습니다! 💌", "success");
            }
        });
    }

    // Couple Names Inline Edit (click on "초코 ♥ 딸기" to edit)
    const coupleNamesEl = document.getElementById("couple-names-editable");
    if (coupleNamesEl) {
        coupleNamesEl.addEventListener("click", (e) => {
            e.stopPropagation();
            // Prevent duplicate popovers
            if (document.getElementById("couple-edit-popover")) return;
            
            const popover = document.createElement("div");
            popover.id = "couple-edit-popover";
            popover.style.cssText = `
                position: absolute;
                top: 100%;
                left: 50%;
                transform: translateX(-50%);
                z-index: 999;
                background: rgba(255, 255, 255, 0.95);
                backdrop-filter: blur(20px);
                border: 1px solid rgba(255, 101, 132, 0.2);
                border-radius: 16px;
                padding: 1rem;
                box-shadow: 0 8px 32px rgba(255, 101, 132, 0.15);
                min-width: 220px;
                animation: modalPop 0.25s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
            `;
            popover.innerHTML = `
                <div style="font-size:0.75rem; color:var(--color-text-low); margin-bottom:0.5rem; font-weight:600; text-align:center;">커플 이름 수정 💕</div>
                <div style="display:flex; gap:0.5rem; margin-bottom:0.6rem;">
                    <input id="edit-name-a" type="text" value="${escapeHtml(partnerAName)}" placeholder="A 이름" 
                        style="flex:1; padding:0.4rem 0.6rem; border:1px solid rgba(255,101,132,0.2); border-radius:10px; font-size:0.85rem; font-family:var(--font-body); background:rgba(255,255,255,0.8); color:var(--color-text-high); outline:none; text-align:center; width:80px;">
                    <span style="display:flex; align-items:center; color:var(--color-primary); font-size:0.85rem;">♥</span>
                    <input id="edit-name-b" type="text" value="${escapeHtml(partnerBName)}" placeholder="B 이름" 
                        style="flex:1; padding:0.4rem 0.6rem; border:1px solid rgba(255,101,132,0.2); border-radius:10px; font-size:0.85rem; font-family:var(--font-body); background:rgba(255,255,255,0.8); color:var(--color-text-high); outline:none; text-align:center; width:80px;">
                </div>
                <button id="btn-save-couple-names" style="width:100%; padding:0.45rem; border:none; background:linear-gradient(135deg, var(--color-primary) 0%, #FF85A1 100%); color:white; border-radius:10px; font-size:0.8rem; font-weight:700; cursor:pointer; font-family:var(--font-body); transition:all 0.2s ease;">
                    저장하기 💖
                </button>
            `;
            
            // Make parent relative for absolute positioning
            coupleNamesEl.parentElement.style.position = "relative";
            coupleNamesEl.parentElement.appendChild(popover);
            
            // Focus first input
            setTimeout(() => document.getElementById("edit-name-a").focus(), 50);
            
            // Save handler
            document.getElementById("btn-save-couple-names").addEventListener("click", () => {
                const newA = document.getElementById("edit-name-a").value.trim() || "초코";
                const newB = document.getElementById("edit-name-b").value.trim() || "딸기";
                
                partnerAName = newA;
                partnerBName = newB;
                localStorage.setItem("aura_partner_a_name", newA);
                localStorage.setItem("aura_partner_b_name", newB);
                
                // Update settings input fields
                document.getElementById("settings-partner-a-name").value = newA;
                document.getElementById("settings-partner-b-name").value = newB;
                
                updatePartnerNamesUI();
                popover.remove();
                showToast(`커플 이름이 '${newA} ♥ ${newB}'(으)로 변경되었습니다! 💕`, "success");
                triggerSyncUpload();
            });
            
            // Enter key save support
            const handleEnterKey = (ev) => {
                if (ev.key === "Enter") {
                    document.getElementById("btn-save-couple-names").click();
                }
            };
            document.getElementById("edit-name-a").addEventListener("keypress", handleEnterKey);
            document.getElementById("edit-name-b").addEventListener("keypress", handleEnterKey);
            
            // Close popover when clicking outside
            const closePopover = (ev) => {
                if (!popover.contains(ev.target) && ev.target !== coupleNamesEl && !coupleNamesEl.contains(ev.target)) {
                    popover.remove();
                    document.removeEventListener("click", closePopover);
                }
            };
            setTimeout(() => document.addEventListener("click", closePopover), 10);
        });
    }

    // Visit logging modal logic
    document.getElementById("btn-close-visit-modal")?.addEventListener("click", closeVisitModal);
    document.getElementById("btn-cancel-visit-modal")?.addEventListener("click", closeVisitModal);
    document.getElementById("form-visit-log")?.addEventListener("submit", handleVisitLogSubmit);
    document.getElementById("visit-photo")?.addEventListener("change", handlePhotoUploadPreview);

    // In-app map search: the button and Enter key are wired inline in index.html (onclick /
    // onkeydown). Binding them here as well ran every search twice ("검색어를 입력해 주세요" ×2).

    // AI 플래너 (날씨 맞춤 코스) lives in course.js and is drawn by courseInit() from startCloudSyncLoop().

    // Settings actions
    document.getElementById("btn-save-settings").addEventListener("click", saveSettings);
    document.getElementById("btn-export-data").addEventListener("click", exportData);
    document.getElementById("btn-import-data-trigger").addEventListener("click", () => document.getElementById("file-import-data").click());
    document.getElementById("file-import-data").addEventListener("change", importData);
    // btn-clear-data no longer exists in index.html; this threw uncaught on every load and, since
    // nothing here is wrapped in try/catch, silently aborted the rest of this handler — breaking the
    // photo lightbox listeners registered further down (memory gallery click-to-enlarge, close button).
    const clearDataBtn = document.getElementById("btn-clear-data");
    if (clearDataBtn) clearDataBtn.addEventListener("click", clearAllData);

    // Photo Lightbox modal logic
    document.querySelectorAll(".memory-item").forEach(item => {
        item.addEventListener("click", () => {
            window.openLightbox(item.querySelector("img").src);
        });
    });
    
    const closeViewerBtn = document.getElementById("btn-close-viewer");
    if (closeViewerBtn) {
        closeViewerBtn.addEventListener("click", () => {
            document.getElementById("modal-photo-viewer").classList.remove("active");
        });
    }
    
    const photoViewerModal = document.getElementById("modal-photo-viewer");
    if (photoViewerModal) {
        photoViewerModal.addEventListener("click", (e) => {
            if (e.target.id === "modal-photo-viewer") {
                photoViewerModal.classList.remove("active");
            }
        });
    }

    // Gallery slider: swipe left/right to move between photos
    const sliderImgContainer = document.querySelector(".slider-img-container");
    if (sliderImgContainer) {
        let touchStartX = 0;
        let touchStartY = 0;
        sliderImgContainer.addEventListener("touchstart", (e) => {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }, { passive: true });
        sliderImgContainer.addEventListener("touchend", (e) => {
            const dx = e.changedTouches[0].clientX - touchStartX;
            const dy = e.changedTouches[0].clientY - touchStartY;
            // Require a clear horizontal drag (not a tap, not a vertical scroll) before treating it as a swipe.
            if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                navigateGallerySlider(dx < 0 ? 1 : -1);
            }
        }, { passive: true });
    }

    // ── Cloud phase ─────────────────────────────────────────────────────────────────────────────────
    // Everything that reads or writes the cloud needs the signed-in token, so it waits here. It runs last
    // so the page is already drawn and every button wired while Firebase is still answering.
    await waitForAuthGate();
    window.auraDbg("로그인 확인됨 — 클라우드 동기화 시작");

    // Cleanup legacy test comments & deduplicate junk places if present
    await cleanJunkData(false);

    // Pull the latest cloud state BEFORE pushing anything on startup.
    if (syncRoomId) {
        await loadFromCloud();
    }

    // One-time data fix: "석한이네" → "칼립소의 섬" (see migrateRenamedCategory) — runs after the
    // cloud pull above so it migrates the freshest copy of each place, not a stale local one.
    await migrateRenamedCategory("석한이네", "칼립소의 섬");

    // (Removed in v426: a settings push on every start-up. It made whichever phone started last
    // overwrite the room's names/dates/map keys with its own possibly stale copy. Settings now go up
    // only when someone saves them; a failed save retries via aura_pending_settings.)

    // Redraw with whatever the cloud pull brought in.
    window.auraDbg("클라우드 동기화 끝, 화면 다시 그리는 중");
    await updateDashboardStats();
    await renderPlacesList();
    await renderCalendar();
    renderLovelyMemoryGallery();
    checkApiKeyAlert();
    startCloudSyncLoop();
    // Resume photos a previous (interrupted) session didn't finish; a single tiny request when
    // everything is already current. Not awaited — see loadFromCloud.
    flushPendingPhotoUploads().then(() => loadPhotosFromCloud());
    if (window.auraDebugOn) {
        getPlaces().then(rows => {
            const n = rows.reduce((sum, p) => sum + (p.photos ? p.photos.length : (p.photo ? 1 : 0)), 0);
            window.auraDbg(`기기에 저장된 사진: ${n}장 (장소 ${rows.length}곳)`);
        });
    }
    window.auraDbg("init 완료");
});

// 4. Tab Navigation Logic
// Swipe left/right anywhere on a tab to move to the next/previous one, in bottom-nav order (v441).
// Ignored when the swipe starts on something that scrolls or drags sideways itself (the map, photo
// strips, chip rows, inputs), when a modal is open, or when the motion is mostly vertical.
const AURA_TAB_ORDER = ["dashboard", "wishlist", "visited", "gallery", "ai-planner", "settings"];
(function auraTabSwipe() {
    let start = null;
    const blocked = el => {
        for (let n = el; n && n !== document.body; n = n.parentElement) {
            if (n.id === "map" || n.matches?.("input, textarea, select, .ps-thumbs, .studio-chips, .leaflet-container, [data-no-swipe]")) return true;
            if (n.scrollWidth > n.clientWidth + 4) { const ox = getComputedStyle(n).overflowX; if (ox === "auto" || ox === "scroll") return true; }
        }
        return false;
    };
    document.addEventListener("touchstart", e => {
        start = null;
        if (window.innerWidth > 768 || e.touches.length !== 1) return;
        if (document.querySelector(".modal-overlay.active")) return;
        const t = e.target;
        if (!t.closest || !t.closest(".main-content") || blocked(t)) return;
        start = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
    }, { passive: true });
    document.addEventListener("touchend", e => {
        if (!start) return;
        const dx = e.changedTouches[0].clientX - start.x, dy = e.changedTouches[0].clientY - start.y;
        const quick = Date.now() - start.t < 600;
        start = null;
        if (!quick || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
        const cur = AURA_TAB_ORDER.indexOf(currentActiveTab);
        const next = AURA_TAB_ORDER[cur + (dx < 0 ? 1 : -1)];
        if (cur >= 0 && next) switchTab(next);
    }, { passive: true });
})();

// Back button (Android / browser, v469). Without history entries the Galaxy back key closed the whole app. Now every
// tab switch and every popup (.modal-overlay.active) adds one, so Back closes the top popup first, then walks back
// through the tabs; on the first entry it leaves the app as before. Popups are watched in one place (a
// MutationObserver on their class) instead of in each of the ~26 open/close functions:
// - a popup that opens pushes {auraModal}; one closed by its own ✕ / save pops that entry again (history.back(),
//   whose popstate is skipped);
// - Back with a popup open presses that popup's own close button (so its clean-up runs), falling back to removing
//   `active`; if the popup stays open (e.g. it asked to confirm), its entry is pushed again.
let auraHistoryFromPop = false;
function auraHistoryTab(tabId) {
    if (auraHistoryFromPop) return;
    try { history.pushState(Object.assign({}, history.state, { auraTab: tabId, auraModal: null }), ""); } catch (_) { }
}
(function auraBackNav() {
    try { history.replaceState(Object.assign({}, history.state, { auraTab: currentActiveTab, auraModal: null }), ""); } catch (_) { }
    let skipPops = 0, seq = 0;
    const closedByBack = new WeakSet();
    const keyOf = el => el.dataset.auraHist || (el.dataset.auraHist = el.id || `m${++seq}`);
    const openStack = [], pending = [];
    const pushModal = el => {
        try { history.pushState(Object.assign({}, history.state, { auraTab: currentActiveTab, auraModal: keyOf(el) }), ""); } catch (_) { }
    };
    const topModal = () => {
        const open = [...document.querySelectorAll(".modal-overlay.active")];
        if (!open.length) return null;
        // The most recently opened one that is still open; else the last in the page.
        for (let i = openStack.length - 1; i >= 0; i--) if (open.includes(openStack[i])) return openStack[i];
        return open[open.length - 1];
    };
    const closeModal = el => {
        const btn = el.querySelector(".modal-close")
            || [...el.querySelectorAll("button[onclick]")].find(b => /close/i.test(b.getAttribute("onclick") || ""));
        if (btn) btn.click();
        else el.classList.remove("active");
    };
    const onChange = el => {
        const open = el.classList.contains("active");
        const idx = openStack.indexOf(el);
        if (open && idx < 0) {
            openStack.push(el);
            // One popup handing over to another: wait until the closed one's history.back() has landed.
            if (skipPops > 0) pending.push(el);
            else pushModal(el);
        } else if (!open && idx >= 0) {
            openStack.splice(idx, 1);
            if (closedByBack.has(el)) { closedByBack.delete(el); return; }
            // Closed from inside the popup: drop its history entry if it's the current one.
            if (history.state && history.state.auraModal === keyOf(el)) { skipPops++; history.back(); }
        }
    };
    const start = () => {
        new MutationObserver(list => {
            for (const m of list) {
                const el = m.target;
                if (el.classList && el.classList.contains("modal-overlay")) onChange(el);
            }
        }).observe(document.body, { attributes: true, attributeFilter: ["class"], subtree: true });
        document.querySelectorAll(".modal-overlay.active").forEach(onChange);
    };
    if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
    window.addEventListener("popstate", e => {
        if (skipPops > 0) {
            skipPops--;
            if (!skipPops) pending.splice(0).forEach(el => { if (el.classList.contains("active")) pushModal(el); });
            return;
        }
        const top = topModal();
        if (top) {
            closedByBack.add(top);
            closeModal(top);
            setTimeout(() => {
                if (!top.classList.contains("active")) return;
                // It didn't close (a confirm, a running upload…): keep a Back entry for it.
                closedByBack.delete(top);
                try { history.pushState(Object.assign({}, history.state, { auraModal: keyOf(top) }), ""); } catch (_) { }
            }, 400);
            return;
        }
        const tab = (e.state && e.state.auraTab) || "dashboard";
        if (tab !== currentActiveTab && document.getElementById(`tab-${tab}`)) {
            auraHistoryFromPop = true;
            try { switchTab(tab); } finally { auraHistoryFromPop = false; }
        }
    });
})();

// Each tab keeps its own scroll position: all tabs share one scrolling <main>, so without this a tab
// opened at wherever the previous one had been scrolled to (mid-settings after a long 다녀온 곳).
const tabScrollTops = {};
function switchTab(tabId) {
    const scroller = document.querySelector("main.main-content");
    if (scroller && currentActiveTab && currentActiveTab !== tabId) tabScrollTops[currentActiveTab] = scroller.scrollTop;
    document.querySelectorAll(".nav-menu .nav-item, .mobile-bottom-nav .mobile-nav-item").forEach(el => el.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach(el => el.classList.remove("active"));
    
    document.querySelectorAll(`.nav-menu .nav-item[data-tab="${tabId}"], .mobile-bottom-nav .mobile-nav-item[data-tab="${tabId}"]`).forEach(el => el.classList.add("active"));
    
    const tabPane = document.getElementById(`tab-${tabId}`);
    if (tabPane) tabPane.classList.add("active");
    if (scroller) {
        if (currentActiveTab === tabId) scroller.scrollTo({ top: 0, behavior: "smooth" }); // tapping the open tab again
        else scroller.scrollTop = tabScrollTops[tabId] || 0;
    }

    const prevTab = currentActiveTab;
    currentActiveTab = tabId;
    if (prevTab !== tabId) auraHistoryTab(tabId); // Back returns here (v469)

    // Page Title Update
    const titleTextMap = {
        "dashboard": "러블리 대시보드 Overview",
        "wishlist": "데이트 위시리스트 🌸",
        "visited": "함께 다녀온 곳 💖",
        "calendar": "우리의 데이트 달력 🗓️",
        "gallery": "우리의 데이트 추억 갤러리 📸",
        "ai-planner": "AURA 러블리 AI 플래너",
        "settings": "AURA 환경 설정"
    };
    document.getElementById("page-title-text").textContent = titleTextMap[tabId] || "AURA 데이트 플래너";
    
    // Force map component size refresh
    if (tabId === "dashboard") {
        setTimeout(() => {
            if (isNaverMapActive && map) {
                if (window.naver && naver.maps && naver.maps.Event) naver.maps.Event.trigger(map, 'resize'); // SDK can fail to load (key/domain)
            } else if (map && typeof map.invalidateSize === "function") {
                map.invalidateSize();
            }
        }, 120);
    } else if (tabId === "calendar") {
        renderCalendar();
    } else if (tabId === "gallery") {
        renderGallery();
    } else if (tabId === "ai-planner") {
        if (!festivalLoadedThisSession) {
            festivalLoadedThisSession = true;
            loadFestivalData();
        }
    } else if (tabId === "settings") {
        auraRenderKeyStatus();
        const pAEl = document.getElementById("settings-partner-a-name");
        if (pAEl) pAEl.value = partnerAName;
        const pBEl = document.getElementById("settings-partner-b-name");
        if (pBEl) pBEl.value = partnerBName;
        const roomEl = document.getElementById("settings-sync-room-id");
        if (roomEl) roomEl.value = syncRoomId;
        const fbUrlEl = document.getElementById("settings-firebase-url");
        if (fbUrlEl) fbUrlEl.value = customFirebaseUrl;
        fillCoupleDateSettings();
    }
}

function updatePartnerNamesUI() {
    const lblA = document.getElementById("visit-lbl-comment-a");
    const lblB = document.getElementById("visit-lbl-comment-b");
    if (lblA) lblA.textContent = partnerAName;
    if (lblB) lblB.textContent = partnerBName;

    const editLblA = document.getElementById("edit-lbl-comment-a");
    const editLblB = document.getElementById("edit-lbl-comment-b");
    if (editLblA) editLblA.textContent = partnerAName;
    if (editLblB) editLblB.textContent = partnerBName;

    const nameAEl = document.getElementById("profile-name-a");
    const nameBEl = document.getElementById("profile-name-b");
    if (nameAEl) nameAEl.textContent = partnerAName;
    if (nameBEl) nameBEl.textContent = partnerBName;

    const bdayLblA = document.getElementById("label-birthday-a");
    const bdayLblB = document.getElementById("label-birthday-b");
    if (bdayLblA) bdayLblA.textContent = `🎂 ${partnerAName} 생일`;
    if (bdayLblB) bdayLblB.textContent = `🎂 ${partnerBName} 생일`;

    const mobileA = document.getElementById("mobile-name-a");
    const mobileB = document.getElementById("mobile-name-b");
    if (mobileA) mobileA.textContent = partnerAName;
    if (mobileB) mobileB.textContent = partnerBName;

    const mobileCouple = document.getElementById("mobile-couple-names");
    if (mobileCouple) mobileCouple.textContent = `${partnerAName} ♥ ${partnerBName}`;

    const setLblA = document.getElementById("settle-label-a");
    const setLblB = document.getElementById("settle-label-b");
    if (setLblA) setLblA.textContent = partnerAName;
    if (setLblB) setLblB.textContent = partnerBName;
}

// 5. Dynamic Map Loader Engine
function loadNaverMapScript(clientId) {
    const cleanId = (clientId || "").trim();
    if (!cleanId) {
        initLeafletMap();
        return;
    }

    const existingScript = document.getElementById("naver-map-sdk-script");
    if (existingScript) {
        if (existingScript.getAttribute("data-client-id") === cleanId) return;
        existingScript.remove();
    }
    
    const script = document.createElement("script");
    script.id = "naver-map-sdk-script";
    script.setAttribute("data-client-id", cleanId);
    script.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(cleanId)}&ncpClientId=${encodeURIComponent(cleanId)}&submodules=geocoder`;
    script.onload = () => {
        console.log("[Map System] Naver Map SDK successfully injected.");
        initNaverMap();
    };
    script.onerror = () => {
        console.error("[Map System] Naver Map loading failed. Falling back to Leaflet.");
        initLeafletMap();
    };
    document.head.appendChild(script);
}

// Kakao Places SDK Loader
function loadKakaoPlacesScript(appKey) {
    const cleanKey = (appKey || "").trim();
    if (!cleanKey) return;

    const existingScript = document.getElementById("kakao-map-sdk-script");
    if (existingScript) {
        if (existingScript.getAttribute("data-app-key") === cleanKey) return;
        existingScript.remove();
    }

    const script = document.createElement("script");
    script.id = "kakao-map-sdk-script";
    script.setAttribute("data-app-key", cleanKey);
    // autoload=false is REQUIRED when the tag is injected dynamically: with the default autoload the
    // SDK bootstraps itself as the script parses, and window.kakao.maps.load() can fire before the extra
    // libraries (services) have finished downloading — leaving window.kakao.maps.services undefined.
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(cleanKey)}&libraries=services&autoload=false`;
    script.onload = () => {
        if (window.kakao && window.kakao.maps && typeof window.kakao.maps.load === "function") {
            window.kakao.maps.load(() => {
                isKakaoPlacesActive = isKakaoSdkReady();
                if (isKakaoPlacesActive) {
                    console.log("[Map System] Kakao Places SDK successfully injected & ready.");
                } else {
                    console.warn("[Map System] Kakao SDK initialized but window.kakao.maps.services is still missing. Confirm the app key has 카카오맵 enabled and that 'services' is included in the libraries parameter.");
                }
            });
        } else {
            console.warn("[Map System] Kakao SDK script loaded but window.kakao is undefined. This usually means the current domain is not registered in Kakao Developers (앱 설정 > 플랫폼 > Web > 사이트 도메인).");
        }
    };
    script.onerror = () => {
        console.warn(`[Map System] Kakao Places SDK failed to load from ${script.src}. Verify the JavaScript key and that ${location.origin} is registered as a Web platform domain in Kakao Developers.`);
        isKakaoPlacesActive = false;
    };
    document.head.appendChild(script);
}

const isKakaoSdkReady = () => !!(window.kakao && window.kakao.maps && window.kakao.maps.services && window.kakao.maps.services.Places);

// The SDK is injected asynchronously at startup, so a search fired right after page load would
// otherwise skip Kakao entirely and silently fall through to the weaker engines.
function waitForKakaoSdk(maxWaitMs = 1500) {
    return new Promise((resolve) => {
        if (isKakaoSdkReady()) {
            resolve(true);
            return;
        }
        const startedAt = Date.now();
        const poll = setInterval(() => {
            if (isKakaoSdkReady()) {
                clearInterval(poll);
                resolve(true);
            } else if (Date.now() - startedAt >= maxWaitMs) {
                clearInterval(poll);
                resolve(false);
            }
        }, 100);
    });
}

const KAKAO_PAGE_SIZE = 15;      // Kakao's per-page maximum
const KAKAO_MAX_PAGES = 3;       // up to 45 places per pass; enough for the results panel

// Resolves with every place across up to KAKAO_MAX_PAGES pages. Kakao hands back a `pagination`
// object with .hasNextPage/.nextPage(); each nextPage() call re-invokes this same callback.
function runKakaoKeywordSearch(ps, query, options) {
    return new Promise((resolve) => {
        const collected = [];
        let pagesFetched = 0;
        let settled = false;

        const done = () => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(collected);
            }
        };
        const timer = setTimeout(done, 3000);

        try {
            ps.keywordSearch(query, (data, status, pagination) => {
                if (status === window.kakao.maps.services.Status.OK && Array.isArray(data)) {
                    collected.push(...data);
                }
                pagesFetched++;

                const canPage = pagination
                    && typeof pagination.hasNextPage !== "undefined"
                    && pagination.hasNextPage
                    && typeof pagination.nextPage === "function";

                if (!settled && canPage && pagesFetched < KAKAO_MAX_PAGES) {
                    pagination.nextPage();
                } else {
                    done();
                }
            }, options);
        } catch (err) {
            console.warn("[Kakao Places API Error]", err);
            done();
        }
    });
}

function mapKakaoPlaceItem(item) {
    let cat = "Other";
    const catName = `${item.category_name || ""} ${item.category_group_name || ""}`;
    if (catName.includes("카페") || catName.includes("커피") || catName.includes("디저트") || catName.includes("베이커리")) cat = "Cafe";
    else if (catName.includes("음식점") || catName.includes("식당") || catName.includes("맛집") || catName.includes("푸드")) cat = "Restaurant";
    else if (catName.includes("주점") || catName.includes("술집") || catName.includes("바") || catName.includes("호프")) cat = "Bar";
    else if (catName.includes("공원") || catName.includes("관광") || catName.includes("명소")) cat = "Park";
    else if (catName.includes("문화") || catName.includes("미술관") || catName.includes("박물관") || catName.includes("전시")) cat = "Museum";

    return {
        name: item.place_name,
        address: item.road_address_name || item.address_name || "카카오 장소 검색",
        lat: parseFloat(item.y),
        lng: parseFloat(item.x),
        category: cat,
        phone: item.phone || "",
        url: item.place_url || "",
        kakaoCategory: item.category_name || ""   // emoji suggestion (v452): "… > 결혼 > 예식장"
    };
}

// Kakao Places Keyword Search Engine (Direct browser CORS-free POI search)
async function searchKakaoPlaces(query, userLat, userLng) {
    if (!(await waitForKakaoSdk())) return null;

    const ps = new window.kakao.maps.services.Places();

    // A nationwide pass is what actually surfaces every branch of a business. The old code only ran a
    // 20km-radius search around the user and never widened it unless that returned exactly zero, so a
    // single nearby hit suppressed every other location the keyword matches.
    const searches = [runKakaoKeywordSearch(ps, query, { size: KAKAO_PAGE_SIZE })];
    if (userLat && userLng) {
        searches.push(runKakaoKeywordSearch(ps, query, {
            size: KAKAO_PAGE_SIZE,
            location: new window.kakao.maps.LatLng(userLat, userLng),
            radius: 20000
        }));
    }

    const batches = await Promise.all(searches);

    const byId = new Map();
    for (const batch of batches) {
        for (const item of batch) {
            const key = item.id || `${item.place_name}_${item.x}_${item.y}`;
            if (!byId.has(key)) byId.set(key, item);
        }
    }

    if (byId.size === 0) return null;
    return Array.from(byId.values()).map(mapKakaoPlaceItem);
}

// Kakao's address geocoder resolves both road-name AND 지번(jibun/lot-number) addresses directly.
// Kakao Places above is a business/POI keyword search — it rarely matches a bare address with no
// business name. The Naver-based engines only extract road-name addresses (regex requires 로/길/번길)
// and additionally go dark for the whole session once naverGeocoderDisabled trips (see
// isNaverGeocoderUsable). A jibun-only address like "충북 옥천군 군서면 금산리 64" (no road name, no
// business name) fails every one of those, which is what this engine exists to catch.
async function searchKakaoGeocoder(query) {
    if (!(await waitForKakaoSdk())) return null;
    if (!window.kakao.maps.services.Geocoder) return null;
    const geocoder = new window.kakao.maps.services.Geocoder();
    return new Promise((resolve) => {
        geocoder.addressSearch(query.trim(), (result, status) => {
            if (status !== window.kakao.maps.services.Status.OK || !Array.isArray(result) || result.length === 0) {
                resolve(null);
                return;
            }
            resolve(result.map(r => ({
                name: r.address_name,
                address: r.road_address ? r.road_address.address_name : r.address_name,
                lat: parseFloat(r.y),
                lng: parseFloat(r.x),
                category: "Other"
            })));
        });
    });
}

function initLeafletMap() {
    isNaverMapActive = false;
    // Clear old container if exists
    const oldContainer = document.getElementById("map");
    if (!oldContainer) return;
    
    // Reset element to wipe out Naver maps residuals
    oldContainer.innerHTML = "";
    
    map = L.map('map', {
        zoomControl: false,
        attributionControl: false
    }).setView(defaultMapCoords, 13);
    
    // Warm pastel light theme tiles (CartoDB Positron Light)
    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
        maxZoom: 20
    }).addTo(map);
    
    L.control.zoom({
        position: 'bottomright'
    }).addTo(map);
    
    leafletMarkersGroup = L.featureGroup().addTo(map);
    updateMapMarkers();
}

async function initNaverMap() {
    isNaverMapActive = true;
    const container = document.getElementById("map");
    if (!container) return;
    
    // Instantiate Naver Map singleton instance safely without destroying internal event bindings
    if (!map || !(window.naver && window.naver.maps && map instanceof naver.maps.Map)) {
        container.innerHTML = ""; // Clean DOM only when initializing brand new map
        
        let startCenter = new naver.maps.LatLng(defaultMapCoords[0], defaultMapCoords[1]);
        map = new naver.maps.Map('map', {
            center: startCenter,
            minZoom: 6,
            maxZoom: 21,
            zoom: 10, // Fixed initial scale to 4 levels larger than the minimum zoom (-) (minZoom 6 -> 10)
            zoomControl: true,
            zoomControlOptions: {
                position: naver.maps.Position.RIGHT_CENTER
            }
        });

        // Close any open popup when clicking empty space on Naver Map
        naver.maps.Event.addListener(map, "click", () => {
            if (activeInfoWindow) {
                activeInfoWindow.close();
                activeInfoWindow = null;
            }
        });
    }

    // Centering on user current GPS position asynchronously
    getUserCurrentLocation().then(userLoc => {
        if (userLoc && userLoc.lat && userLoc.lng && map) {
            map.setCenter(new naver.maps.LatLng(userLoc.lat, userLoc.lng));
            map.setZoom(10);
        }
    });

    // Force map tile recalculation to guarantee background tile tiles render cleanly
    setTimeout(() => {
        if (map && isNaverMapActive && window.naver && window.naver.maps) {
            naver.maps.Event.trigger(map, 'resize');
        }
    }, 200);

    // Render all saved place markers
    await updateMapMarkers();
}

let isInitialMapFit = true;

window.fitAllMapMarkers = function() {
    isInitialMapFit = true;
    updateMapMarkers();
    showToast("전체 장소 마커 보기로 지도 구도가 맞춰졌습니다 🗺️", "info");
};

// Wishlist = pink heart, visited = sky-blue check (v429). Drawn as inline SVG rather than emoji so they
// look the same on every phone (emoji are each vendor's own art) and match the map pins below.
const AURA_WISH_COLOR = "#ED93B1", AURA_WISH_STROKE = "#D4537E";
const AURA_VISIT_COLOR = "#85B7EB", AURA_VISIT_STROKE = "#378ADD";
function auraHeartSvg(size) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.3-9.2C1.4 8.4 3.6 5 7 5c2 0 3.4 1.1 5 3 1.6-1.9 3-3 5-3 3.4 0 5.6 3.4 4.3 6.8C19.5 16.4 12 21 12 21z" fill="${AURA_WISH_COLOR}"/></svg>`;
}
function auraCheckSvg(size) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="${AURA_VISIT_COLOR}"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
// Map pin: a drop with a heart (wishlist) or check (visited). The tip (13, 35) is the place itself.
const AURA_PIN_W = 18, AURA_PIN_H = 25, AURA_PIN_TIP_X = 9, AURA_PIN_TIP_Y = 24; // 2/3 of the first size (v441)
function auraPinSvg(isVisited) {
    const fill = isVisited ? AURA_VISIT_COLOR : AURA_WISH_COLOR, stroke = isVisited ? AURA_VISIT_STROKE : AURA_WISH_STROKE;
    const mark = isVisited
        ? `<path d="M10.2 15.2l3.2 3.2 6.4-6.6" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="M15 21s-5-3-5.8-6c-.6-2.2 1-4.2 3-4.2 1.3 0 2.1.7 2.8 1.7.7-1 1.5-1.7 2.8-1.7 2 0 3.6 2 3 4.2C20 18 15 21 15 21z" fill="#fff"/>`;
    return `<svg width="${AURA_PIN_W}" height="${AURA_PIN_H}" viewBox="0 0 30 42" style="display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.22));"><path d="M15 41 C15 41 3 25 3 15 A12 12 0 0 1 27 15 C27 25 15 41 15 41 Z" fill="${fill}" stroke="${stroke}" stroke-width="1.3"/>${mark}</svg>`;
}

const markerGeocodeTried = new Set();
async function updateMapMarkers() {
    if (!map) return;
    const places = await getPlaces();

    // 1. Sequentially resolve missing/corrupted coordinates for all saved wishlist & visited places BEFORE rendering markers
    for (const place of places) {
        if (place.isDeleted === 1 || place.isVisited === -1) continue;
        
        // Auto-fix corrupted coordinates (out of Korea boundary or 10x scaled due to previous 10^6 division bug)
        const isCorrupted = place.lat && place.lng && (place.lat > 45 || place.lat < 30 || place.lng > 135 || place.lng < 120);
        if (isCorrupted && place.lat > 300 && place.lat < 450) {
            place.lat = place.lat / 10.0;
            place.lng = place.lng / 10.0;
            await db.places.update(place.id, { lat: place.lat, lng: place.lng });
            triggerSyncUpload(place.id, ["lat", "lng"]);
        }

        if (!place.lat || !place.lng || (place.lat > 45 || place.lat < 30 || place.lng > 135 || place.lng < 120)) {
            const searchAddr = place.notes || place.address || placeSearchName(place.name || "");
            // Once per place and query per page load: a place saved without a location ("목록에 없어요")
            // used to be looked up again on every marker refresh, holding the pins back each time.
            const tryKey = `${place.id}|${searchAddr}`;
            if (searchAddr && isNaverMapActive && !markerGeocodeTried.has(tryKey)) {
                markerGeocodeTried.add(tryKey);
                const refined = await refineCoordinatesViaNaverGeocoder(searchAddr);
                if (refined) {
                    place.lat = refined.lat;
                    place.lng = refined.lng;
                    await db.places.update(place.id, { lat: refined.lat, lng: refined.lng });
                    triggerSyncUpload(place.id, ["lat", "lng"]);
                }
            }
        }
    }
    repairPlaceholderAddresses(places);

    if (isNaverMapActive) {
        // Naver Map Markers Rendering
        naverMarkers.forEach(m => m.setMap(null));
        naverMarkers = [];
        
        const validPlaces = places.filter(p => p.lat && p.lng && p.isDeleted !== 1 && p.isVisited !== -1);
        if (validPlaces.length === 0) return;
        
        const bounds = new naver.maps.LatLngBounds();
        
        validPlaces.forEach(place => {
            const isVisited = place.isVisited === 1 || place.isVisited === true || place.isVisited === "1" || place.isVisited === "true";
            const marker = new naver.maps.Marker({
                position: new naver.maps.LatLng(place.lat, place.lng),
                map: map,
                icon: {
                    content: `<div class="custom-naver-marker">${auraPinSvg(isVisited)}</div>`,
                    size: new naver.maps.Size(AURA_PIN_W, AURA_PIN_H),
                    anchor: new naver.maps.Point(AURA_PIN_TIP_X, AURA_PIN_TIP_Y)
                }
            });
            
            const infowindow = new naver.maps.InfoWindow({
                content: `
                    <div style="padding: 10px; font-family:var(--font-body); width:210px; background:white; border-radius:12px; border:1px solid rgba(255,112,150,0.15); box-shadow:0 4px 14px rgba(0,0,0,0.08);">
                        <strong style="color:var(--color-text-high); font-size:0.9rem;">${escapeHtml(place.name)}</strong>
                        <div style="font-size:0.7rem; color:var(--color-primary); margin-top:2px;">${escapeHtml(mapPinPopupText(place).category)}</div>
                        <p style="font-size:0.75rem; color:var(--color-text-med); margin:4px 0 0 0;">${escapeHtml(mapPinPopupText(place).address) || '주소 없음'}</p>
                        ${mapPinPopupActionsHtml(place)}
                    </div>
                `,
                borderWidth: 0,
                backgroundColor: "transparent",
                pixelOffset: new naver.maps.Point(0, -4) // opens above the marker icon (a tall pin since v429)
            });
            
            naver.maps.Event.addListener(marker, "click", () => {
                if (activeInfoWindow) {
                    activeInfoWindow.close();
                }
                if (activeInfoWindow === infowindow) {
                    activeInfoWindow = null;
                } else {
                    infowindow.open(map, marker);
                    activeInfoWindow = infowindow;
                }
            });
            
            naverMarkers.push(marker);
            bounds.extend(marker.getPosition());
        });
        
        if (validPlaces.length > 0 && isInitialMapFit) {
            if (validPlaces.length === 1) {
                map.setCenter(new naver.maps.LatLng(validPlaces[0].lat, validPlaces[0].lng));
                map.setZoom(10);
            } else {
                try {
                    map.fitBounds(bounds, {
                        top: 40, right: 40, bottom: 40, left: 40
                    });
                } catch(e) {
                    map.setCenter(bounds.getCenter());
                    map.setZoom(10);
                }
            }
            isInitialMapFit = false;
        }
    } else {
        // Leaflet Map Markers Rendering
        if (!leafletMarkersGroup) return;
        leafletMarkersGroup.clearLayers();
        
        if (places.length === 0) return;
        const latLngs = [];
        
        places.forEach(place => {
            // Same filter as the Naver branch: no pins for deleted places or tombstones.
            if (!place.lat || !place.lng || place.isDeleted === 1 || place.isVisited === -1) return;
            const isVisited = place.isVisited === 1 || place.isVisited === true || place.isVisited === "1" || place.isVisited === "true";
            const customIcon = L.divIcon({
                className: 'custom-map-marker',
                html: auraPinSvg(isVisited),
                iconSize: [AURA_PIN_W, AURA_PIN_H],
                iconAnchor: [AURA_PIN_TIP_X, AURA_PIN_TIP_Y],
                popupAnchor: [0, -AURA_PIN_TIP_Y + 4]
            });
            
            const popupCategoryText = applyCategoryOverride(place.name, place.notes, place.category);
            const popupCatBadge = categoryBadgeClassAndStyle(popupCategoryText);
            const popupText = mapPinPopupText({ ...place, category: popupCategoryText });
            const popupContent = `
                <div class="map-popup-card" style="font-family:var(--font-body); min-width:190px;">
                    <strong style="font-size: 0.9rem; color: var(--color-text-high);">${escapeHtml(place.name)}</strong>
                    <span class="place-category-badge ${popupCatBadge.cls}" style="display:inline-block; margin-top:4px; font-size:0.6rem; ${popupCatBadge.style}">${escapeHtml(popupText.category)}</span>
                    <p style="margin: 4px 0 0 0; font-size: 0.75rem; color: var(--color-text-med);">${escapeHtml(popupText.address) || '주소 없음'}</p>
                    ${mapPinPopupActionsHtml(place)}
                </div>
            `;
            
            const marker = L.marker([place.lat, place.lng], { icon: customIcon })
                .bindPopup(popupContent);
                
            leafletMarkersGroup.addLayer(marker);
            latLngs.push([place.lat, place.lng]);
        });
        
        if (latLngs.length > 0 && isInitialMapFit) {
            map.fitBounds(L.latLngBounds(latLngs), { padding: [40, 40] });
            isInitialMapFit = false;
        }
    }
}

// Major Korean region centres, used to derive query prefixes from the user's actual position instead
// of hardcoding one city. Keeps region-expanded searches relevant wherever the app is used.
const KR_REGION_CENTERS = [
    { name: "서울", lat: 37.5665, lng: 126.9780 },
    { name: "인천", lat: 37.4563, lng: 126.7052 },
    { name: "수원", lat: 37.2636, lng: 127.0286 },
    { name: "성남", lat: 37.4200, lng: 127.1265 },
    { name: "천안", lat: 36.8151, lng: 127.1139 },
    { name: "세종", lat: 36.4800, lng: 127.2890 },
    { name: "대전", lat: 36.3504, lng: 127.3845 },
    { name: "청주", lat: 36.6424, lng: 127.4890 },
    { name: "전주", lat: 35.8242, lng: 127.1480 },
    { name: "광주", lat: 35.1595, lng: 126.8526 },
    { name: "대구", lat: 35.8714, lng: 128.6014 },
    { name: "포항", lat: 36.0190, lng: 129.3435 },
    { name: "창원", lat: 35.2280, lng: 128.6811 },
    { name: "울산", lat: 35.5384, lng: 129.3114 },
    { name: "부산", lat: 35.1796, lng: 129.0756 },
    { name: "강릉", lat: 37.7519, lng: 128.8761 },
    { name: "제주", lat: 33.4996, lng: 126.5312 }
];

// Nearest region names to the given position, closest first. Falls back to the largest metros.
function getNearbyRegionNames(lat, lng, count = 2) {
    if (!lat || !lng) return ["서울", "대전"].slice(0, count);
    return KR_REGION_CENTERS
        .map(r => ({ name: r.name, d: calculateDistanceKm(lat, lng, r.lat, r.lng) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, count)
        .map(r => r.name);
}

// Geolocation & Distance Proximity Search Helpers
let currentUserLat = null;
let currentUserLng = null;

function getUserCurrentLocation() {
    return new Promise((resolve) => {
        if (currentUserLat && currentUserLng) {
            resolve({ lat: currentUserLat, lng: currentUserLng });
            return;
        }
        if (navigator.geolocation) {
            let done = false;
            const timer = setTimeout(() => {
                if (!done) {
                    done = true;
                    resolve(null);
                }
            }, 1000);

            navigator.geolocation.getCurrentPosition(
                (pos) => {
                    if (!done) {
                        done = true;
                        clearTimeout(timer);
                        currentUserLat = pos.coords.latitude;
                        currentUserLng = pos.coords.longitude;
                        resolve({ lat: currentUserLat, lng: currentUserLng });
                    }
                },
                (err) => {
                    if (!done) {
                        done = true;
                        clearTimeout(timer);
                        resolve(null);
                    }
                },
                { timeout: 1000, enableHighAccuracy: false }
            );
        } else {
            resolve(null);
        }
    });
}

// Move map directly to user's current GPS position
window.moveToUserCurrentLocation = async function() {
    showToast("현재 내 위치를 탐색 중입니다... 🎯", "success");
    const loc = await getUserCurrentLocation();
    if (!loc) {
        showToast("위치 권한이 필요하거나 내 위치를 가져올 수 없습니다 📍", "warning");
        return;
    }
    
    if (isNaverMapActive && map) {
        const pos = new naver.maps.LatLng(loc.lat, loc.lng);
        map.setCenter(pos);
        map.setZoom(16);
    } else if (map) {
        map.setView([loc.lat, loc.lng], 16);
    }
    showToast("현재 내 위치 중심으로 러브 맵이 이동했습니다! 🎯", "success");
};

function calculateDistanceKm(lat1, lon1, lat2, lon2) {
    if (!lat1 || !lon1 || !lat2 || !lon2) return Infinity;
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = 
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * 
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function formatDistanceStr(km) {
    if (km === Infinity || isNaN(km)) return "";
    if (km < 1) {
        return `${Math.round(km * 1000)}m`;
    }
    return `${km.toFixed(1)}km`;
}

// Shared fetch helper: per-request timeout + session-scoped dead-route memory (skips combos known to fail)
function fetchWithTimeout(url, options = {}, timeoutMs = 1200) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...options, signal: controller.signal })
        .then((res) => {
            clearTimeout(timeoutId);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res;
        })
        .catch((err) => {
            clearTimeout(timeoutId);
            throw err;
        });
}

// Reset & Re-Fetch All Saved Wishlist & Visited Place Pins
window.resetAllPlaceMapPins = async function() {
    showToast("위시리스트 및 다녀온 곳 장소 핀을 다시 조회하여 최신화 중입니다... 🔄", "info");
    const places = await db.places.toArray();
    const targets = places.filter(p => p.isDeleted !== 1 && p.isVisited !== -1);
    let updatedCount = 0;

    const refreshOnePlace = async (place) => {
        const placeQuery = placeSearchName(place.name);
        const addressQuery = (place.address || place.notes || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();

        let newLat = null;
        let newLng = null;
        let newAddr = null;

        // 1. Kakao Places lookup by name (browser-native, no proxy)
        if (placeQuery) {
            try {
                const apiResults = await searchKakaoPlaces(placeQuery, currentUserLat, currentUserLng);
                if (Array.isArray(apiResults) && apiResults.length > 0) {
                    newLat = apiResults[0].lat;
                    newLng = apiResults[0].lng;
                    newAddr = apiResults[0].address;
                }
            } catch (e) {}
        }

        // 2. Fallback to Naver Geocoder for address string if the name lookup returned no coordinates
        if ((!newLat || !newLng) && addressQuery) {
            const refined = await refineCoordinatesViaNaverGeocoder(addressQuery);
            if (refined) {
                newLat = refined.lat;
                newLng = refined.lng;
            }
        }

        // Update IndexedDB record with new precise coordinates
        if (newLat && newLng) {
            const payload = { lat: newLat, lng: newLng };
            if (newAddr && !place.address) payload.address = newAddr;
            await db.places.update(place.id, payload);
            updatedCount++;
        }
    };

    // Refresh in small concurrent batches — sequential lookups made this scale linearly with saved places
    const BATCH_SIZE = 4;
    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        await Promise.all(targets.slice(i, i + BATCH_SIZE).map(refreshOnePlace));
    }

    await updateDashboardStats();
    await renderPlacesList();
    updateMapMarkers();
    if (updatedCount > 0 && syncRoomId) await pushAllLocalPlacesToCloud();
    showToast(`저장된 위시리스트 & 다녀온 곳 핀 ${updatedCount}개를 네이버 API Hub 최신 위치로 100% 업데이트 완료했습니다! 📍✨`, "success");
};

// Naver's geocoding endpoint answers with no CORS header when the current origin is not registered as a
// Web service URL for the Maps client id. Every call then fails identically, so once that is observed the
// engine is switched off for the session — otherwise each search fires ~37 doomed cross-origin requests.
let naverGeocoderErrorStreak = 0;
let naverGeocoderDisabled = false;
const NAVER_GEOCODER_ERROR_LIMIT = 5;

function isNaverGeocoderUsable() {
    if (naverGeocoderDisabled) return false;
    return !!(isNaverMapActive && window.naver && window.naver.maps
        && window.naver.maps.Service && window.naver.maps.Service.geocode);
}

// ZERO_RESULT is a normal "nothing matched" answer and must not count as a failure.
function noteNaverGeocoderStatus(status) {
    if (naverGeocoderDisabled) return;
    if (status === naver.maps.Service.Status.ERROR) {
        naverGeocoderErrorStreak++;
        if (naverGeocoderErrorStreak >= NAVER_GEOCODER_ERROR_LIMIT) {
            naverGeocoderDisabled = true;
            console.warn(
                `[Naver Geocoder] 연속 ${NAVER_GEOCODER_ERROR_LIMIT}회 실패하여 이번 세션 동안 비활성화합니다. ` +
                `Ncloud 콘솔에서 Maps 키(${naverClientId})의 Web 서비스 URL에 ${location.origin} 을 등록하세요.`
            );
        }
    } else {
        naverGeocoderErrorStreak = 0;
    }
}

// Refine coordinates using Naver Geocoder (returns precise building-level lat/lng with a safety timeout)
function refineCoordinatesViaNaverGeocoder(address) {
    return new Promise((resolve) => {
        if (!address || typeof address !== 'string') {
            resolve(null);
            return;
        }
        if (!isNaverGeocoderUsable()) {
            resolve(null);
            return;
        }

        // Clean parenthetical notes like "(대전 유성구 문지동~~~)", floor numbers, and AURA suffix
        let cleanQuery = address.replace(/\(.*?\)/g, " ")
                               .replace(/~+/g, " ")
                               .replace(/\s*\d+층/g, "")
                               .replace(/\s*[B|b]?\d+호/g, "")
                               .replace(/\s*지하\d+층?/g, "")
                               .replace(/\s*-\s*AURA.*$/, "")
                               .replace(/^💡\s*메모:\s*/, "")
                               .trim();

        // Extract road address or dong/ri address if present inside long strings
        const roadMatch = cleanQuery.match(/([가-힣A-Za-z0-9\s]+(?:로|길|번길)\s*\d+(?:-\d+)?)/);
        if (roadMatch) {
            cleanQuery = roadMatch[1].trim();
        }

        let done = false;
        const timer = setTimeout(() => {
            if (!done) {
                done = true;
                resolve(null);
            }
        }, 1200);

        try {
            naver.maps.Service.geocode({ query: cleanQuery }, (status, response) => {
                noteNaverGeocoderStatus(status);
                if (!done) {
                    done = true;
                    clearTimeout(timer);
                    if (status === naver.maps.Service.Status.OK && response.v2 && response.v2.addresses && response.v2.addresses.length > 0) {
                        const addr = response.v2.addresses[0];
                        const lat = parseFloat(addr.y);
                        const lng = parseFloat(addr.x);
                        if (lat > 30 && lat < 45 && lng > 120 && lng < 135) {
                            resolve({ lat, lng });
                            return;
                        }
                    }
                    // Fallback to raw address query
                    if (cleanQuery !== address && isNaverGeocoderUsable()) {
                        naver.maps.Service.geocode({ query: address }, (status2, response2) => {
                            noteNaverGeocoderStatus(status2);
                            if (status2 === naver.maps.Service.Status.OK && response2.v2 && response2.v2.addresses && response2.v2.addresses.length > 0) {
                                const addr2 = response2.v2.addresses[0];
                                resolve({ lat: parseFloat(addr2.y), lng: parseFloat(addr2.x) });
                            } else {
                                resolve(null);
                            }
                        });
                    } else {
                        resolve(null);
                    }
                }
            });
        } catch (e) {
            if (!done) {
                done = true;
                clearTimeout(timer);
                resolve(null);
            }
        }
    });
}

// 6. In-App Map Real-Time Search Pipeline (Local KB → Naver Geocoder → Naver POI API → AI → Nominatim)
// Shared road-address candidate extraction (previously duplicated as pipeline steps 1 and 5.5)
// Handles inputs like "대전 유성구 문지동 엑스포로446번길 36 1층 소바공방" or "서울 중구 다산로 108 진남포면옥"
function extractAddressCandidates(query) {
    const noUnits = query.replace(/\s*\d+층/g, "")
                         .replace(/\s*[B|b]?\d+호/g, "")
                         .replace(/\s*지하\d+층?/g, "")
                         .replace(/\s*지하/g, "")
                         .trim();

    const roadMatch = noUnits.match(/([가-힣A-Za-z0-9]+(?:로|길|번길)\s*\d+(?:-\d+)?)/);
    if (!roadMatch) return null;

    const noDong = noUnits.replace(/[가-힣]+동\s+/g, "").trim();
    const fullRoadNoDongMatch = noDong.match(/([가-힣\s\d]+(?:로|길|번길)\s*\d+(?:-\d+)?)/);

    let titleName = noUnits.replace(roadMatch[0], "").trim();
    titleName = titleName.replace(/^[가-힣]+구\s+/, "").replace(/^[가-힣]+동\s+/, "").trim();
    if (!titleName || titleName.length < 2) titleName = query.trim();

    return {
        titleName,
        candidates: [
            fullRoadNoDongMatch ? fullRoadNoDongMatch[1].trim() : null,
            roadMatch[0].trim(),
            noUnits,
            noDong
        ].filter(Boolean)
    };
}

// Races the address candidates through the geocoder in parallel rather than awaiting each in turn
async function geocodeAddressCandidates(query) {
    if (!isNaverMapActive) return null;
    const extracted = extractAddressCandidates(query);
    if (!extracted) return null;

    try {
        const hit = await Promise.any(
            extracted.candidates.map((cand) =>
                refineCoordinatesViaNaverGeocoder(cand).then((refined) => {
                    if (!refined) throw new Error("no-match");
                    return { cand, refined };
                })
            )
        );
        return {
            name: extracted.titleName,
            address: hit.cand,
            lat: hit.refined.lat,
            lng: hit.refined.lng,
            category: "Restaurant"
        };
    } catch (err) {
        return null;
    }
}

// Disables the search button while a search is running so repeated clicks/Enter presses can't stack
// duplicate engine fan-outs on top of each other.
function setMapSearchBusy(isBusy) {
    const btn = document.getElementById("btn-map-search");
    if (!btn) return;
    btn.disabled = isBusy;
    btn.style.opacity = isBusy ? "0.6" : "";
    btn.style.cursor = isBusy ? "wait" : "";
}

let isMapSearchRunning = false;

async function handleInAppMapSearch() {
    const inputEl = document.getElementById("map-search-query");
    if (!inputEl) return;
    const query = inputEl.value.trim();
    if (!query) {
        showToast("검색어를 입력해 주세요 📍", "warning");
        return;
    }
    if (isMapSearchRunning) return;

    isMapSearchRunning = true;
    setMapSearchBusy(true);
    try {
        await runInAppMapSearch(query);
    } finally {
        isMapSearchRunning = false;
        setMapSearchBusy(false);
    }
}

async function runInAppMapSearch(query) {
    // Invalidate any in-flight search so its late results can't overwrite this one
    const myGeneration = ++mapSearchGeneration;
    const isStale = () => myGeneration !== mapSearchGeneration;

    // Clear old search markers and panel
    clearSearchMarkers();

    // Serve repeat searches straight from the in-session cache
    const cacheKey = query.toLowerCase().replace(/\s+/g, " ");
    const cached = mapSearchResultCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp) < MAP_SEARCH_CACHE_TTL_MS) {
        renderMapSearchResults(cached.results);
        showToast(`'${query}' 검색 결과 ${cached.results.length}건 (최근 검색 캐시) 📍`, "success");
        return;
    }

    showToast(`'${query}' 장소를 지도에서 탐색 중입니다... 📍`, "info");

    let combinedResults = [];

    // Detect user's current GPS location (max 1s timeout)
    const userLoc = await getUserCurrentLocation();
    if (isStale()) return;
    const userLat = userLoc ? userLoc.lat : null;
    const userLng = userLoc ? userLoc.lng : null;

    // 1. All primary engines run CONCURRENTLY and their results are MERGED.
    // Running them in sequence behind `length === 0` guards meant whichever engine answered first
    // silently suppressed all the others. Wall-clock cost here is the slowest engine, not the sum.
    if (combinedResults.length === 0) {
        const engines = [
            ["Kakao Places", searchKakaoPlaces(query, userLat, userLng)],
            ["Kakao Address Geocoder", searchKakaoGeocoder(query)],
            ["Pure Address & Store Extraction", geocodeAddressCandidates(query).then(hit => hit ? [hit] : [])]
        ];
        if (isNaverMapActive) {
            engines.push(["Naver Geocoder", searchNaverGeocoder(query, userLat, userLng)]);
        }

        // Every engine catches internally and resolves null on failure, so a rejected outcome is rare —
        // per-engine counts are logged unconditionally, otherwise a silently-empty engine is invisible.
        const engineStart = performance.now();
        const settled = await Promise.allSettled(engines.map(([, p]) => p));
        const report = {};
        settled.forEach((outcome, i) => {
            const engineName = engines[i][0];
            if (outcome.status === "fulfilled") {
                const got = Array.isArray(outcome.value) ? outcome.value.length : 0;
                report[engineName] = got;
                if (got > 0) combinedResults.push(...outcome.value);
            } else {
                report[engineName] = `THREW: ${outcome.reason && outcome.reason.message}`;
            }
        });
        console.log(`[Map Search] '${query}' engines (${Math.round(performance.now() - engineStart)}ms)`, report);
        if (isStale()) return;
    }

    // 3. AI Business Directory search via Gemini — intentionally disabled. It was silently spending
    // Gemini's limited free-tier quota on every map search that returned fewer than 4 results, which
    // is common. Gemini is still used for the separate "AI 코스 플래너" chat feature, just not here.

    // 4. OpenStreetMap Nominatim Free Search Engine (Final fallback only)
    if (combinedResults.length === 0) {
        try {
            const freeResults = await searchNominatimFree(query, userLat, userLng);
            if (Array.isArray(freeResults) && freeResults.length > 0) {
                combinedResults.push(...freeResults);
            }
        } catch (err) {
            console.warn("[OpenStreetMap Search Error]", err);
        }
        if (isStale()) return;
    }

    // Deduplicate combined results by name & location proximity
    const uniqueResults = [];
    const seenMap = new Set();

    for (const item of combinedResults) {
        if (!item.lat || !item.lng) continue;
        const latFixed = parseFloat(item.lat).toFixed(3);
        const lngFixed = parseFloat(item.lng).toFixed(3);
        const key = `${(item.name || "").trim()}_${latFixed}_${lngFixed}`;

        if (!seenMap.has(key)) {
            seenMap.add(key);

            if (userLoc && item.lat && item.lng) {
                item.distanceKm = calculateDistanceKm(userLoc.lat, userLoc.lng, item.lat, item.lng);
            } else {
                item.distanceKm = Infinity;
            }

            uniqueResults.push(item);
        }
    }

    // Sort by proximity: Nearest to current user position ranked at top!
    if (userLoc) {
        uniqueResults.sort((a, b) => (a.distanceKm || Infinity) - (b.distanceKm || Infinity));
    }

    if (isStale()) return;

    if (uniqueResults.length > 0) {
        // Only cache when a location fix was actually obtained — otherwise every item was written
        // with distanceKm:Infinity and no sort applied (see the loop above), and caching that would
        // make every repeat search of the same query replay the no-distance result for the next 10
        // minutes even after geolocation would have succeeded on a fresh attempt.
        if (userLoc) {
            mapSearchResultCache.set(cacheKey, { results: uniqueResults, timestamp: Date.now() });
        }
        renderMapSearchResults(uniqueResults);
        const proximityNotice = userLoc ? " (내 위치 가까운 순 정렬)" : "";
        showToast(`'${query}' 검색 결과 총 ${uniqueResults.length}건을 찾았습니다!${proximityNotice} 📍`, "success");
    } else {
        showToast(`'${query}' 자동 탐색 중입니다. 지도의 원하는 건물/위치를 바로 클릭하여 핀을 꽂으실 수 있습니다 📍`, "info");
        enableManualMapPinMode(query);
    }
}
window.handleInAppMapSearch = handleInAppMapSearch;

// Console diagnostic: runs every search engine independently, bypassing the result cache.
// Usage from DevTools:  await debugMapSearch("민테크")
window.debugMapSearch = async function(query) {
    mapSearchResultCache.delete(query.toLowerCase().replace(/\s+/g, " "));

    const userLoc = await getUserCurrentLocation();
    const userLat = userLoc ? userLoc.lat : null;
    const userLng = userLoc ? userLoc.lng : null;

    const engines = [
        ["Kakao Places", () => searchKakaoPlaces(query, userLat, userLng)],
        ["주소추출 Geocode", () => geocodeAddressCandidates(query).then(h => h ? [h] : [])],
        ["Naver Geocoder", () => searchNaverGeocoder(query, userLat, userLng)],
        ["Nominatim", () => searchNominatimFree(query, userLat, userLng)],
        ["Gemini AI", async () => cleanAndParseJSON(await callGeminiSearchAPI(query))]
    ];

    const rows = [];
    for (const [name, run] of engines) {
        const t0 = performance.now();
        let count = 0;
        let note = "";
        try {
            const out = await run();
            count = Array.isArray(out) ? out.length : 0;
            if (count > 0) note = out.slice(0, 3).map(r => r.name).join(" / ");
            else if (out === null) note = "null 반환 (실패 또는 결과 없음)";
        } catch (err) {
            note = `예외: ${err && err.message}`;
        }
        rows.push({ 엔진: name, 결과: count, ms: Math.round(performance.now() - t0), 비고: note });
    }

    console.table(rows);
    console.log("SDK 상태:", {
        kakaoReady: !!(window.kakao && window.kakao.maps && window.kakao.maps.services),
        kakaoScriptTag: !!document.getElementById("kakao-map-sdk-script"),
        kakaoKey: kakaoApiKey ? `${kakaoApiKey.slice(0, 6)}...` : "없음",
        naverReady: !!(window.naver && window.naver.maps && window.naver.maps.Service),
        isNaverMapActive: isNaverMapActive,
        naverClientId: naverClientId,
        origin: location.origin,
        serviceWorker: navigator.serviceWorker && navigator.serviceWorker.controller
            ? navigator.serviceWorker.controller.scriptURL
            : "없음(정상)",
        geminiKey: geminiApiKey ? "설정됨" : "없음",
        위치: userLoc || "미허용/실패",
    });
    return rows;
};

// OpenStreetMap Nominatim Free Search Helper (CORS-free, Key-free POI search)
async function searchNominatimFree(query, userLat, userLng) {
    // Nominatim asks clients to stay light, so this stays at two concurrent requests: the bare query
    // plus one region-qualified variant derived from the user's position (not a hardcoded city).
    const nearestRegion = getNearbyRegionNames(userLat, userLng, 1)[0];
    const queriesToTry = [query, `${nearestRegion} ${query}`];

    const settled = await Promise.allSettled(queriesToTry.map((qStr) => {
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(qStr)}&countrycodes=kr&limit=10`;
        return fetchWithTimeout(url, { headers: { 'Accept-Language': 'ko' } }, 1500)
            .then((res) => res.json());
    }));

    // Merge across variants instead of taking whichever answered first
    const byKey = new Map();
    for (const outcome of settled) {
        if (outcome.status !== "fulfilled" || !Array.isArray(outcome.value)) continue;
        for (const item of outcome.value) {
            const lat = parseFloat(item.lat);
            const lng = parseFloat(item.lon);
            if (isNaN(lat) || isNaN(lng)) continue;

            const key = item.osm_id ? `${item.osm_type}_${item.osm_id}` : `${lat.toFixed(5)}_${lng.toFixed(5)}`;
            if (byKey.has(key)) continue;

            const cleanTitle = (item.display_name || "").split(',')[0].trim();
            byKey.set(key, {
                name: query.length < 8 ? `${query} (${cleanTitle})` : cleanTitle,
                address: item.display_name,
                lat: lat,
                lng: lng,
                category: "Restaurant"
            });
        }
    }

    return byKey.size > 0 ? Array.from(byKey.values()) : null;
}

// Coordinates → address (v450). Kakao's coord2Address first (it works wherever the Kakao SDK loads),
// then Naver's reverseGeocode; each is capped at 3s. Resolves null when neither answers.
const MANUAL_PIN_PLACEHOLDER = "사용자 선택 지도 위치"; // what manual pins saved before v450 when Naver failed
async function kakaoCoordToAddress(lat, lng) {
    if (!(await waitForKakaoSdk()) || !window.kakao.maps.services.Geocoder) return null;
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 3000);
        try {
            new window.kakao.maps.services.Geocoder().coord2Address(lng, lat, (result, status) => {
                clearTimeout(timer);
                const r = status === window.kakao.maps.services.Status.OK && Array.isArray(result) ? result[0] : null;
                resolve(r ? ((r.road_address && r.road_address.address_name) || (r.address && r.address.address_name) || null) : null);
            });
        } catch (err) { clearTimeout(timer); resolve(null); }
    });
}
function naverCoordToAddress(lat, lng) {
    return new Promise((resolve) => {
        if (!(window.naver && naver.maps && naver.maps.Service && naver.maps.Service.reverseGeocode)) { resolve(null); return; }
        const timer = setTimeout(() => resolve(null), 3000);
        try {
            naver.maps.Service.reverseGeocode({
                coords: new naver.maps.LatLng(lat, lng),
                orders: [naver.maps.Service.OrderType.ADDR, naver.maps.Service.OrderType.ROAD_ADDR].join(',')
            }, (status, response) => {
                clearTimeout(timer);
                const a = status === naver.maps.Service.Status.OK && response && response.v2 && response.v2.address;
                resolve(a ? (a.roadAddress || a.jibunAddress || null) : null);
            });
        } catch (err) { clearTimeout(timer); resolve(null); }
    });
}
async function coordsToAddress(lat, lng) {
    return (await kakaoCoordToAddress(lat, lng)) || (await naverCoordToAddress(lat, lng)) || null;
}

// Places whose address is the manual-pin placeholder (or blank) get a real one from their coordinates.
// Writes only `notes`, once per place per session, and never overwrites an address someone typed.
const addressRepairTried = new Set();
async function repairPlaceholderAddresses(places) {
    for (const place of places) {
        if (place.isDeleted === 1 || place.isVisited === -1 || !place.lat || !place.lng) continue;
        const notes = String(place.notes || "").trim();
        if (notes && notes !== MANUAL_PIN_PLACEHOLDER) continue;
        if (addressRepairTried.has(place.id)) continue;
        addressRepairTried.add(place.id);
        const address = await coordsToAddress(place.lat, place.lng);
        if (!address) continue;
        const fresh = await db.places.get(place.id);
        if (!fresh || (String(fresh.notes || "").trim() && fresh.notes.trim() !== MANUAL_PIN_PLACEHOLDER)) continue;
        await db.places.update(place.id, { notes: address });
        triggerSyncUpload(place.id, ["notes"]);
        console.log(`[Address Repair] ${place.name}: ${address}`);
    }
}

// Enable Manual Map Pin Placement Mode when auto-search returns 0 items
window.enableManualMapPinMode = function(placeName) {
    showToast(`지도의 원하는 건물/위치를 직접 클릭하면 '${placeName}' 마커가 생성됩니다 📍`, "info");
    const place = async (lat, lng) => {
        const address = await coordsToAddress(lat, lng);
        if (!address) showToast("주소를 찾지 못했어요. 저장 후 수정에서 주소를 적어 주세요", "info");
        createManualPin(placeName, address || "", lat, lng);
    };
    if (isNaverMapActive && map && window.naver && window.naver.maps) {
        const listener = naver.maps.Event.addListener(map, "click", (e) => {
            naver.maps.Event.removeListener(listener);
            place(e.coord.lat(), e.coord.lng());
        });
    } else if (map && typeof map.once === "function") {
        map.once("click", (e) => place(e.latlng.lat, e.latlng.lng));
    }
};

function createManualPin(placeName, address, lat, lng) {
    const manualResult = [{
        name: placeName,
        address: address,
        lat: lat,
        lng: lng,
        category: "Restaurant"
    }];
    renderMapSearchResults(manualResult);
    showToast(`'${placeName}' 장소 마커를 지도 위치에 직접 설정했습니다! 📍✨`, "success");
}

// Naver Native Geocoder Promise Wrapper (Supports address, building, apartment complex, store & restaurant lookup)
function searchNaverGeocoder(query, userLat, userLng) {
    return new Promise((resolve) => {
        if (!isNaverGeocoderUsable()) {
            resolve(null);
            return;
        }

        const cleanQ = query.trim();
        const queriesToTry = [cleanQ];

        // Address & Unit/Store Parsing (e.g. "대전 유성구 문지동 엑스포로446번길 36 1층 소바공방")
        const noUnits = cleanQ.replace(/\s*\d+층/g, "")
                              .replace(/\s*[B|b]?\d+호/g, "")
                              .replace(/\s*지하\d+층?/g, "")
                              .replace(/\s*지하/g, "")
                              .trim();
        if (noUnits !== cleanQ && !queriesToTry.includes(noUnits)) {
            queriesToTry.push(noUnits);
        }

        // Remove dong names (e.g. "대전 유성구 문지동 엑스포로446번길 36" -> "대전 유성구 엑스포로446번길 36")
        const noDong = noUnits.replace(/[가-힣]+동\s+/g, "").trim();
        if (noDong !== noUnits && !queriesToTry.includes(noDong)) {
            queriesToTry.push(noDong);
        }

        // Extract pure road address pattern (e.g. "엑스포로446번길 36", "대전 유성구 엑스포로446번길 36")
        const fullRoadAddrMatch = noDong.match(/([가-힣\s\d]+(?:로|길|번길)\s*\d+(?:-\d+)?)/);
        if (fullRoadAddrMatch) {
            const extractedRoad = fullRoadAddrMatch[1].trim();
            if (!queriesToTry.includes(extractedRoad)) {
                queriesToTry.push(extractedRoad);
            }
        }

        const roadOnlyMatch = cleanQ.match(/([가-힣A-Za-z0-9]+(?:로|길|번길)\s*\d+(?:-\d+)?)/);
        if (roadOnlyMatch) {
            const roadOnlyStr = roadOnlyMatch[1].trim();
            if (!queriesToTry.includes(roadOnlyStr)) {
                queriesToTry.push(roadOnlyStr);
            }
        }

        // These variants are the recall engine for bare business names ("민테크" -> "대전 민테크", ...).
        // They are all dispatched at once below and cut off by a single timer, so the list length costs
        // essentially no wall-clock time — do not trim it to "reduce requests".
        const cityPrefixed = [
            `서울 ${cleanQ}`, `경기 ${cleanQ}`, `인천 ${cleanQ}`, `부산 ${cleanQ}`,
            `대구 ${cleanQ}`, `대전 ${cleanQ}`, `광주 ${cleanQ}`, `울산 ${cleanQ}`,
            `세종 ${cleanQ}`, `수원 ${cleanQ}`, `천안 ${cleanQ}`, `청주 ${cleanQ}`,
            `전주 ${cleanQ}`, `창원 ${cleanQ}`, `포항 ${cleanQ}`, `강남구 ${cleanQ}`,
            `서초구 ${cleanQ}`, `송파구 ${cleanQ}`, `마포구 ${cleanQ}`, `성동구 ${cleanQ}`,
            `영등포구 ${cleanQ}`, `용산구 ${cleanQ}`, `유성구 ${cleanQ}`, `종로구 ${cleanQ}`,
            `중구 ${cleanQ}`, `분당 ${cleanQ}`, `일산 ${cleanQ}`, `판교 ${cleanQ}`,
            `성수 ${cleanQ}`, `홍대 ${cleanQ}`
        ];
        cityPrefixed.forEach(c => {
            if (!queriesToTry.includes(c)) queriesToTry.push(c);
        });

        if (!cleanQ.includes("아파트") && !cleanQ.includes("빌딩") && !cleanQ.includes("타워") && !cleanQ.includes("점") && cleanQ.length <= 10) {
            queriesToTry.push(`${cleanQ} 맛집`);
            queriesToTry.push(`${cleanQ} 식당`);
            queriesToTry.push(`${cleanQ} 카페`);
            queriesToTry.push(`${cleanQ} 본점`);
            queriesToTry.push(`${cleanQ} 아파트`);
            queriesToTry.push(`${cleanQ} 빌딩`);
        }

        let combined = [];
        let completed = 0;
        let isResolved = false;
        const seenCoordinates = new Set();

        const finish = () => {
            if (!isResolved) {
                isResolved = true;
                resolve(combined.length > 0 ? combined : null);
            }
        };

        // Collection window for the parallel geocode fan-out — too short and slower variants get dropped
        const timer = setTimeout(finish, 2200);

        // Auto category classifier helper
        const detectCategory = (title, addrStr) => {
            const combinedText = `${title} ${addrStr}`.toLowerCase();
            if (combinedText.includes("카페") || combinedText.includes("커피") || combinedText.includes("베이커리") || combinedText.includes("디저트") || combinedText.includes("로스터리")) return "Cafe";
            if (combinedText.includes("식당") || combinedText.includes("맛집") || combinedText.includes("갈비") || combinedText.includes("냉면") || combinedText.includes("고기") || combinedText.includes("치킨") || combinedText.includes("피자") || combinedText.includes("파스타") || combinedText.includes("스시") || combinedText.includes("국밥") || combinedText.includes("푸드") || combinedText.includes("반점") || combinedText.includes("버거") || combinedText.includes("우동") || combinedText.includes("라멘")) return "Restaurant";
            if (combinedText.includes("바") || combinedText.includes("펍") || combinedText.includes("호프") || combinedText.includes("주점") || combinedText.includes("와인") || combinedText.includes("맥주") || combinedText.includes("칵테일") || combinedText.includes("포차")) return "Bar";
            if (combinedText.includes("공원") || combinedText.includes("파크") || combinedText.includes("수목원") || combinedText.includes("식물원") || combinedText.includes("유원지")) return "Park";
            if (combinedText.includes("미술관") || combinedText.includes("박물관") || combinedText.includes("전시관") || combinedText.includes("갤러리") || combinedText.includes("아트센터")) return "Museum";
            return "Other";
        };

        queriesToTry.forEach((qStr) => {
            const geocodeOptions = { query: qStr };
            if (userLat && userLng) {
                geocodeOptions.coordinate = `${userLng},${userLat}`;
            }

            naver.maps.Service.geocode(geocodeOptions, (status, response) => {
                completed++;
                noteNaverGeocoderStatus(status);
                if (status === naver.maps.Service.Status.OK && response.v2 && response.v2.addresses && response.v2.addresses.length > 0) {
                    response.v2.addresses.forEach((addr) => {
                        const lat = parseFloat(addr.y);
                        const lng = parseFloat(addr.x);
                        if (isNaN(lat) || isNaN(lng) || lat < 30 || lat > 45 || lng < 120 || lng > 135) return;

                        const coordKey = `${lat.toFixed(4)}_${lng.toFixed(4)}`;
                        if (seenCoordinates.has(coordKey)) return;
                        seenCoordinates.add(coordKey);

                        let buildingName = "";
                        if (addr.addressElements) {
                            const el = addr.addressElements.find(e => e.types && (e.types.includes("BUILDING_NAME") || e.types.includes("LANDMARK") || e.types.includes("APARTMENT") || e.types.includes("SITE_NAME")));
                            if (el && el.longName) {
                                buildingName = el.longName;
                            }
                        }
                        const shortAddr = addr.roadAddress || addr.jibunAddress || "";
                        let displayTitle = cleanQ;

                        if (buildingName) {
                            if (buildingName.toLowerCase().includes(cleanQ.toLowerCase())) {
                                displayTitle = buildingName;
                            } else {
                                displayTitle = `${cleanQ} (${buildingName})`;
                            }
                        } else if (shortAddr) {
                            if (!cleanQ.includes(shortAddr) && shortAddr.length > 3) {
                                displayTitle = `${cleanQ} (${shortAddr})`;
                            }
                        }

                        const category = detectCategory(displayTitle, shortAddr);

                        combined.push({
                            name: displayTitle,
                            address: shortAddr || "네이버 지도 주소",
                            lat: lat,
                            lng: lng,
                            category: category
                        });
                    });
                }

                if (completed === queriesToTry.length) {
                    clearTimeout(timer);
                    finish();
                }
            });
        });
    });
}

// Static fallback list — Google periodically retires model versions (this list 404'd in full once
// already), so it's a last resort. getAvailableGeminiModels() below queries the account's actually-
// available models first, which is what keeps this working without needing a code update every time
// Google ships a new model generation.
const GEMINI_CANDIDATE_MODELS = [
    "gemini-flash-latest",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
    "gemini-1.5-flash-latest",
    "gemini-1.5-flash"
];

// The models endpoint lists old versions first, and Google retires those for new keys ("no longer
// available to new users") or overloads the aliases, so in v448 a course tried five dead models
// (~1 min) before one answered. Newest numbered stable flash first, then lite, preview, aliases.
function geminiModelRank(name) {
    const v = /gemini-(\d+(?:\.\d+)?)/.exec(name);
    let rank = v ? parseFloat(v[1]) * 100 : 0;
    if (/lite/i.test(name)) rank -= 20;
    if (/preview|exp/i.test(name)) rank -= 40;
    if (/omni/i.test(name)) rank -= 60;
    return rank;
}
const GEMINI_LAST_OK_KEY = "aura_gemini_model_ok";

let cachedGeminiModelList = null;
async function getAvailableGeminiModels() {
    if (cachedGeminiModelList) return cachedGeminiModelList;
    try {
        // fetch() has no default timeout — without this, a stalled response here would hang forever
        // and block every downstream candidate model from ever being tried, since this is awaited
        // before the retry loop even starts.
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiApiKey}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        const data = await res.json();
        cachedGeminiModelList = (data.models || [])
            .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
            .map(m => m.name.replace(/^models\//, ""))
            // Keep to the cheap/fast "flash" family and exclude non-text variants (vision/tts/image/embedding).
            .filter(n => /flash/i.test(n) && !/vision|embed|tts|image/i.test(n))
            .sort((a, b) => geminiModelRank(b) - geminiModelRank(a));
    } catch (e) {
        console.warn("[Gemini API] 모델 목록 조회 실패, 고정 후보 목록만 사용:", e.message);
        cachedGeminiModelList = [];
    }
    return cachedGeminiModelList;
}

// Core robust Gemini API Caller with automatic model fallback.
// extraParts: optional extra request parts placed before the prompt, e.g. images as
// { inlineData: { mimeType, data } } (the flash models all accept images).
// opts.lite: try the -lite models first. For tiny one-line answers (명똑똑's replies) where a few seconds
// matter more than depth; the full flash models stay behind them as fallbacks.
// opts.thinking: "low" | "minimal" caps the 3.x flash models' hidden reasoning (thinkingLevel). The AI 플래너
// spent ~2000 thought tokens (15–17s, right at the 20s timeout, so phones timed out and fell through
// model after model); "low" answers the same course in ~6s. A model that rejects it is retried without.
// opts.timeoutMs: per-model timeout (default 20s).
async function callGeminiRaw(userPrompt, systemInstruction = "", isJsonMode = true, extraParts = [], opts = {}) {
    if (!geminiApiKey) throw new Error("Gemini API Key가 등록되지 않았습니다.");

    let lastError = null;

    const discovered = await getAvailableGeminiModels();
    let lastOk = "";
    try { lastOk = localStorage.getItem(GEMINI_LAST_OK_KEY) || ""; } catch (_) { }
    let candidateModels = [...new Set([...(lastOk ? [lastOk] : []), ...discovered, ...GEMINI_CANDIDATE_MODELS])];
    if (opts.lite) candidateModels = [...candidateModels.filter(m => /lite/.test(m)), ...candidateModels.filter(m => !/lite/.test(m))];

    const noThinking = new Set();   // models that answered 400 to thinkingConfig; retried once without it
    for (let ci = 0; ci < candidateModels.length; ci++) {
        const modelName = candidateModels[ci];
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${geminiApiKey}`;
            const parts = [];
            if (systemInstruction) {
                parts.push({ text: systemInstruction });
            }
            parts.push(...extraParts);
            parts.push({ text: userPrompt });

            const requestBody = {
                contents: [{ parts: parts }]
            };

            const generationConfig = {};
            if (isJsonMode) generationConfig.responseMimeType = "application/json";
            if (opts.thinking && !noThinking.has(modelName)) generationConfig.thinkingConfig = { thinkingLevel: opts.thinking };
            if (Object.keys(generationConfig).length) requestBody.generationConfig = generationConfig;

            // Same reasoning as the timeout in getAvailableGeminiModels() above: a stalled response
            // from one candidate model must not freeze the whole chat forever — it needs to time out
            // and fall through to the next candidate instead.
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), opts.timeoutMs || 20000);
            let response;
            try {
                response = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(requestBody),
                    signal: controller.signal
                });
            } catch (fetchErr) {
                if (fetchErr.name === "AbortError") {
                    console.warn(`[Gemini API] Model ${modelName} timed out, trying next candidate...`);
                    lastError = new Error(`${modelName} 응답 시간 초과`);
                    continue;
                }
                throw fetchErr;
            } finally {
                clearTimeout(timeoutId);
            }

            if (!response.ok) {
                const errJson = await response.json().catch(() => ({}));
                const errMsg = errJson.error?.message || `HTTP ${response.status}`;
                if (response.status === 400 && opts.thinking && !noThinking.has(modelName) && /think/i.test(errMsg)) {
                    noThinking.add(modelName);
                    ci--;   // same model again, without thinkingConfig
                    continue;
                }
                // 429/quota and 503/overload errors are per-model, not per-key — a model being
                // exhausted or momentarily overloaded doesn't mean the others are too, so fall through
                // to the next candidate instead of giving up. "High demand" / UNAVAILABLE is Google's
                // wording for a temporarily overloaded model — same failure class as 429, just no
                // formal quota involved.
                const isUnavailable = response.status === 404 || errMsg.includes("not found") || errMsg.includes("not supported");
                const isQuotaExceeded = response.status === 429 || errMsg.toLowerCase().includes("quota") || errMsg.includes("RESOURCE_EXHAUSTED");
                const isOverloaded = response.status === 503 || errMsg.toLowerCase().includes("overloaded") || errMsg.toLowerCase().includes("high demand") || errMsg.includes("UNAVAILABLE");
                if (isUnavailable || isQuotaExceeded || isOverloaded) {
                    console.warn(`[Gemini API] Model ${modelName} unavailable (${errMsg}), trying next candidate...`);
                    lastError = new Error(errMsg);
                    continue;
                }
                throw new Error(errMsg);
            }

            const data = await response.json();
            // v472: one answer can come back split over several parts ("…잎사귀만큼 무" + "척 사랑해"); reading only
            // parts[0] stored half a sentence. Join every text part, leaving out thought summaries.
            const cand = data.candidates?.[0];
            const text = (cand?.content?.parts || []).filter(p => typeof p.text === "string" && !p.thought).map(p => p.text).join("");
            if (cand?.finishReason === "MAX_TOKENS") {
                // cut off mid-answer: half a JSON course or a half sentence is worse than the next model's try
                console.warn(`[Gemini API] Model ${modelName} stopped at its token limit, trying next candidate...`);
                lastError = new Error(`${modelName} 응답이 중간에 끊김`);
                continue;
            }
            if (!text.trim()) throw new Error("AI 응답 데이터가 비어있습니다.");
            if (!opts.lite) { try { localStorage.setItem(GEMINI_LAST_OK_KEY, modelName); } catch (_) { } } // a lite pick must not steer the planner
            return text;
        } catch (err) {
            lastError = err;
            if (err.message && (err.message.includes("not found") || err.message.includes("not supported") || err.message.includes("404"))) {
                continue;
            }
            throw err;
        }
    }
    
    throw lastError || new Error("모든 Gemini 모델 호출에 실패했습니다.");
}

// Dedicated Gemini API call for map geocoding & multi-branch / apartment search
async function callGeminiSearchAPI(query) {
    const searchPrompt = `You are a Smart Geocoding & Business/Store/Restaurant Search utility for South Korea.
The user searched for: "${query}"

Instructions:
1. TYPO CORRECTION & FUZZY MATCHING: If the user query has typos, spelling mistakes, or phonetic errors in Korean (e.g., if user searches "소방공방", recognize it as "소바공방" in Daejeon Munji-dong / Expo-ro 446beon-gil 36), automatically correct the typo and locate the real store.
2. COMBINED ADDRESS & STORE PARSING: If the user input contains a full address, floor number, and store name (e.g. "대전 유성구 문지동 엑스포로446번길 36 1층 소바공방"), extract the real store name ("소바공방") and its official Korean Road Address ("대전광역시 유성구 엑스포로446번길 36").
3. ACCURATE COORDINATES: Find 4-8 REAL, SPECIFIC, EXISTING stores, shops, local restaurants, cafes, bakeries, eateries, or venues matching "${query}" in South Korea with exact real Korean road-name addresses and precise latitude/longitude coordinates in South Korea.

Return STRICTLY a JSON array of objects with this format (no markdown, no preamble):
[
  {
    "name": "Exact Store/Landmark Name in Korean (e.g., 소바공방, 소문난성수감자탕)",
    "address": "Detailed Real Official Korean Road Address (e.g., 대전광역시 유성구 엑스포로446번길 36)",
    "lat": 36.xxxx or 37.xxxx or 35.xxxx (latitude in South Korea),
    "lng": 127.xxxx or 129.xxxx (longitude in South Korea),
    "category": "Cafe" | "Restaurant" | "Bar" | "Park" | "Museum" | "Other"
  }
]`;

    return await callGeminiRaw(`Search query: ${query}`, searchPrompt, true);
}

function clearSearchMarkers() {
    // Remove search results panel if exists
    const panel = document.getElementById("map-search-results-panel");
    if (panel) panel.remove();

    if (isNaverMapActive) {
        naverSearchMarkers.forEach(m => m.setMap(null));
        naverSearchMarkers = [];
    } else {
        // For Leaflet, clear search markers
        updateMapMarkers();
    }
}

window.focusMapSearchResult = function(index, lat, lng) {
    if (isNaverMapActive && map) {
        map.setCenter(new naver.maps.LatLng(lat, lng));
        map.setZoom(16);
        if (naverSearchMarkers[index]) {
            naver.maps.Event.trigger(naverSearchMarkers[index], "click");
        }
    } else if (map) {
        map.setView([lat, lng], 16);
    }
};

function renderMapSearchResults(results) {
    clearSearchMarkers();

    if (!results || results.length === 0) return;

    // Create interactive search results panel below search bar
    const searchBar = document.querySelector(".map-search-bar");
    if (searchBar) {
        const panel = document.createElement("div");
        panel.id = "map-search-results-panel";
        panel.className = "map-search-results-panel";

        let cardsHtml = "";
        results.forEach((res, idx) => {
            const encodedData = encodeURIComponent(JSON.stringify(res));
            const distBadge = (res.distanceKm && res.distanceKm !== Infinity) 
                ? `<span style="font-size:0.68rem; color:var(--color-primary); background:rgba(255,101,132,0.1); border:1px solid rgba(255,101,132,0.25); padding:1px 6px; border-radius:8px; margin-left:6px; font-weight:normal; display:inline-block;">📍 내 위치에서 ${formatDistanceStr(res.distanceKm)}</span>` 
                : '';

            cardsHtml += `
                <div class="search-result-card" id="search-res-item-${idx}">
                    <div class="search-result-title">${idx + 1}. ${escapeHtml(res.name)} ${distBadge}</div>
                    <div class="search-result-addr">${escapeHtml(res.address)}</div>
                    <div class="search-result-actions">
                        <button class="btn btn-outline search-btn-sm" onclick="focusMapSearchResult(${idx}, ${res.lat}, ${res.lng})">
                            🎯 위치보기
                        </button>
                        <button class="btn btn-primary search-btn-sm" onclick="saveMapSearchResult(${jsArg(encodedData)})">
                            💖 위시리스트
                        </button>
                        <button class="btn btn-secondary search-btn-sm" style="background:linear-gradient(135deg, #FF9F1C, #FFBF69); color:white; border:none;" onclick="saveMapSearchResultVisited(${jsArg(encodedData)})">
                            📸 다녀온 곳
                        </button>
                        <button class="btn btn-outline search-btn-sm" onclick="copyNaverMapUrl(${jsArg(encodedData)})">
                            📋 URL 복사
                        </button>
                    </div>
                </div>
            `;
        });

        panel.innerHTML = `
            <div class="search-results-header">
                <span>📍 네이버 지도 검색 결과 (${results.length}건)</span>
                <button class="btn-close-results" onclick="clearSearchMarkers()">닫기 ✖</button>
            </div>
            <div class="search-results-list">
                ${cardsHtml}
            </div>
        `;
        searchBar.parentElement.insertBefore(panel, searchBar.nextSibling);
    }

    if (isNaverMapActive) {
        // The result panel above is already rendered; if the Naver SDK never finished loading we skip
        // the map markers rather than throwing (or falling through to the Leaflet path, which would
        // run Leaflet calls against a Naver map instance).
        if (!window.naver || !window.naver.maps) return;

        const bounds = new naver.maps.LatLngBounds();
        results.forEach((res, idx) => {
            const markerColor = "#FFB703"; // Yellow search markers
            const contentHtml = `
                <div class="search-naver-marker animate-marker" style="background-color:${markerColor}; width:22px; height:22px; border-radius:50%; border:2.5px solid white; box-shadow: 0 0 10px rgba(0,0,0,0.3); transform:translate(-11px, -11px); display:flex; align-items:center; justify-content:center; color:black; font-size:11px; font-weight:800; font-family:var(--font-heading);">${idx + 1}</div>
            `;
            
            const marker = new naver.maps.Marker({
                position: new naver.maps.LatLng(res.lat, res.lng),
                map: map,
                icon: {
                    content: contentHtml,
                    anchor: new naver.maps.Point(11, 11)
                }
            });
            
            const encodedData = encodeURIComponent(JSON.stringify(res));
            const infowindow = new naver.maps.InfoWindow({
                content: `
                    <div style="padding: 10px; font-family:var(--font-body); width:230px; background:white; border-radius:14px; border:2px solid var(--color-warning); box-shadow: 0 8px 24px rgba(0,0,0,0.15);">
                        <strong style="color:var(--color-text-high); font-size:0.85rem; display:block; margin-bottom:2px;">${idx + 1}. ${escapeHtml(res.name)}</strong>
                        <div style="font-size:0.7rem; color:#FF9F1C; margin-bottom:8px;">${escapeHtml(res.address)}</div>
                        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:4px; margin-bottom:4px;">
                            <button class="btn btn-primary" style="padding:0.3rem 0.4rem; font-size:0.7rem; justify-content:center;" onclick="saveMapSearchResult(${jsArg(encodedData)})">
                                💖 위시리스트
                            </button>
                            <button class="btn btn-secondary" style="padding:0.3rem 0.4rem; font-size:0.7rem; justify-content:center; background:linear-gradient(135deg, #FF9F1C, #FFBF69); color:white; border:none;" onclick="saveMapSearchResultVisited(${jsArg(encodedData)})">
                                📸 다녀온 곳
                            </button>
                        </div>
                        <button class="btn btn-outline" style="padding:0.3rem 0.4rem; font-size:0.7rem; width:100%; justify-content:center;" onclick="copyNaverMapUrl(${jsArg(encodedData)})">
                            📋 네이버 지도 URL 복사
                        </button>
                    </div>
                `,
                borderWidth: 0,
                backgroundColor: "transparent",
                pixelOffset: new naver.maps.Point(0, -8)
            });
            
            naver.maps.Event.addListener(marker, "click", () => {
                infowindow.open(map, marker);
                setTimeout(() => lucide.createIcons(), 50);
            });
            
            naverSearchMarkers.push(marker);
            bounds.extend(marker.getPosition());
        });
        
        if (results.length === 1) {
            map.setCenter(new naver.maps.LatLng(results[0].lat, results[0].lng));
            map.setZoom(16);
        } else {
            map.fitBounds(bounds);
        }
    } else {
        // Fallback rendering inside Leaflet
        results.forEach((res, idx) => {
            const customIcon = L.divIcon({
                className: 'custom-search-marker',
                html: `<div style="background-color:#FFB703; width: 20px; height: 20px; border-radius: 50%; border: 2px solid white; box-shadow: 0 0 10px rgba(0,0,0,0.3); display:flex; align-items:center; justify-content:center; font-size:11px; font-weight:bold; color:black;">${idx + 1}</div>`,
                iconSize: [20, 20],
                iconAnchor: [10, 10]
            });
            
            const encodedData = encodeURIComponent(JSON.stringify(res));
            const popupContent = `
                <div style="font-family:var(--font-body); min-width:180px; padding:4px;">
                    <strong style="font-size: 0.85rem; color: var(--color-text-high); display:block;">${idx + 1}. ${escapeHtml(res.name)}</strong>
                    <div style="font-size: 0.7rem; color: var(--color-text-low); margin-bottom:6px;">${escapeHtml(res.address)}</div>
                    <div style="display:flex; gap:4px; margin-bottom:4px;">
                        <button class="btn btn-primary" style="padding:0.25rem 0.4rem; font-size:0.7rem;" onclick="saveMapSearchResult(${jsArg(encodedData)})">💖 위시리스트</button>
                        <button class="btn btn-secondary" style="padding:0.25rem 0.4rem; font-size:0.7rem; background:#FF9F1C; color:white; border:none;" onclick="saveMapSearchResultVisited(${jsArg(encodedData)})">📸 다녀온 곳</button>
                    </div>
                    <button class="btn btn-outline" style="padding:0.25rem 0.4rem; font-size:0.7rem; width:100%;" onclick="copyNaverMapUrl(${jsArg(encodedData)})">📋 URL 복사</button>
                </div>
            `;
            
            const marker = L.marker([res.lat, res.lng], { icon: customIcon })
                .bindPopup(popupContent)
                .addTo(map);
            
            map.setView([res.lat, res.lng], 14);
        });
    }
}

// Mock search results removed — all searches now use real Naver POI/Geocoder data only

// Copy Naver Map direct URL for a search result
window.copyNaverMapUrl = function(encoded) {
    const data = JSON.parse(decodeURIComponent(encoded));
    const naverUrl = `https://map.naver.com/v5/search/${encodeURIComponent(data.name)}?c=${data.lat},${data.lng},15,0,0,0,dh`;
    copyShareLinkToClipboard(naverUrl);
    showToast(`'${data.name}' 네이버 지도 URL 복사 완료! 📋 (신규 추가에 붙여넣어 보세요)`, "success");
};

// Save search result directly to Wishlist (with Naver Geocoder coordinate refinement)
// Opens a small date picker first so the visit date is set at add time, instead of always
// stamping "today" and requiring a separate edit afterward to fix it.
let pendingWishlistQuickSaveData = null;
let pendingQuickSaveMode = "wish";   // v464: the same little modal also records a visit ("visited")
function openMapQuickSave(encoded, mode) {
    pendingWishlistQuickSaveData = JSON.parse(decodeURIComponent(encoded));
    pendingQuickSaveMode = mode === "visited" ? "visited" : "wish";
    const visited = pendingQuickSaveMode === "visited";
    // v450: the name is editable before saving ("빌라드파티엔" → "빌라드파티엔 - 동완쌤 결혼식").
    const nameEl = document.getElementById("wishlistq-place-name");
    if (nameEl) nameEl.value = pendingWishlistQuickSaveData.name || "";
    const origEl = document.getElementById("wishlistq-place-orig");
    if (origEl) origEl.textContent = `검색된 이름: ${pendingWishlistQuickSaveData.name || ""} · ${visited ? "알아보기 쉬운 이름으로 바꿔도 돼요" : "약속 이름처럼 바꿔도 돼요"}`;
    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    setText("wishlistq-title", visited ? "📸 다녀온 곳에 기록" : "💖 위시리스트에 담기");
    setText("wishlistq-date-label", visited ? "다녀온 날짜" : "방문 예정 날짜");
    setText("wishlistq-confirm", visited ? "다음: 한마디·사진" : "보관함에 쏙");
    const undatedWrap = document.getElementById("wishlistq-undated-wrap");
    if (undatedWrap) undatedWrap.style.display = visited ? "none" : "inline-flex";
    emojiFieldReset("wishlistq-place-name");
    emojiSetCategory("wishlistq-place-name", pendingWishlistQuickSaveData.kakaoCategory || "", pendingWishlistQuickSaveData.name || "");
    applyDateFieldState("wishlistq", new Date().toISOString());
    const modal = document.getElementById("modal-wishlist-quickdate");
    if (modal) modal.classList.add("active");
}
window.saveMapSearchResult = function(encoded) { openMapQuickSave(encoded, "wish"); };
window.saveMapSearchResultVisited = function(encoded) { openMapQuickSave(encoded, "visited"); };

window.closeWishlistQuickDateModal = function() {
    const modal = document.getElementById("modal-wishlist-quickdate");
    if (modal) modal.classList.remove("active");
    pendingWishlistQuickSaveData = null;
};

window.confirmWishlistQuickDate = async function() {
    let data = pendingWishlistQuickSaveData;
    const chosenDate = readDateFieldValue("wishlistq");
    const chosenEndDate = readEndDateFieldValue("wishlistq");
    if (!isValidDateRange(chosenDate, chosenEndDate)) {
        showToast("종료일은 시작일보다 빠를 수 없습니다.", "danger");
        return;
    }
    const visited = pendingQuickSaveMode === "visited";
    if (visited && visitDateProblem(chosenDate)) { showToast(visitDateProblem(chosenDate), "warning"); return; }
    const nameEl = document.getElementById("wishlistq-place-name");
    const typedName = nameEl ? nameEl.value.trim() : "";
    const modal = document.getElementById("modal-wishlist-quickdate");
    if (modal) modal.classList.remove("active");
    pendingWishlistQuickSaveData = null;
    if (!data) return;
    // Keep the searched name for the Naver map link; the saved place takes the typed one.
    if (typedName && typedName !== data.name) data = { ...data, searchName: data.name, name: typedName };
    if (visited) await finalizeSaveMapSearchResultVisited(data, chosenDate, chosenEndDate);
    else await finalizeSaveMapSearchResultToWishlist(data, chosenDate, chosenEndDate);
};

// Refine a search hit's coordinates via the Naver Geocoder for building-level precision.
async function refinedSearchCoords(data) {
    let lat = data.lat, lng = data.lng;
    if (data.address) {
        const refined = await refineCoordinatesViaNaverGeocoder(data.address);
        // Geocoder can mismatch a road name to a same-named road in another city — a refined
        // result that lands far from the original marker is more likely a bad match than a
        // genuine precision correction, so discard it and keep the original coordinates.
        if (refined && calculateDistanceKm(data.lat, data.lng, refined.lat, refined.lng) < 20) {
            lat = refined.lat;
            lng = refined.lng;
            console.log(`[Save Refine] ${data.name}: (${data.lat},${data.lng}) → Naver Geocoder (${lat},${lng})`);
        } else if (refined) {
            console.warn(`[Save Refine] Rejected implausible refine for ${data.name}: original (${data.lat},${data.lng}) vs refined (${refined.lat},${refined.lng})`);
        }
    }
    return { lat, lng };
}

async function finalizeSaveMapSearchResultToWishlist(data, chosenDate, chosenEndDate) {
    try {
        const { lat: saveLat, lng: saveLng } = await refinedSearchCoords(data);

        const naverUrl = `https://map.naver.com/v5/search/${encodeURIComponent(placeSearchName(data.searchName || data.name))}?c=${saveLat},${saveLng},15,0,0,0,dh`;
        // "Duplicate" only means an active (non-tombstoned) entry for this place on the SAME chosen
        // date (or both "미정") — a different date is a separate visit plan and should be allowed,
        // e.g. planning to go to the same cafe again next month.
        const chosenDateKey = toLocalDateKey(chosenDate);
        const existing = await db.places.where("name").equalsIgnoreCase(data.name)
            .and(p => p.isDeleted !== 1 && p.isVisited !== -1 && toLocalDateKey(p.createdAt || p.date) === chosenDateKey)
            .first();
        if (existing) {
            showToast(`'${data.name}'은(는) 이미 같은 날짜로 위시리스트에 존재합니다! 💖`, "info");
            clearSearchMarkers();
            return;
        }

        const newPlaceId = await db.places.add({
            name: data.name,
            category: data.category || "Other",
            url: naverUrl,
            lat: saveLat,
            lng: saveLng,
            priority: "medium",
            notes: `${data.address || ''} - AURA 네이버 지도 저장 💖`.trim(),
            isVisited: 0,
            review: "",
            peopleCount: 2,
            photo: "",
            createdAt: chosenDate,
            endDate: chosenEndDate || null
        });

        showToast(`'${data.name}'을 데이트 위시리스트에 담았습니다! 💖`, "success");
        clearSearchMarkers();
        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();

        triggerSyncUpload(newPlaceId);
    } catch(err) {
        showToast("장소 저장 실패: " + err.message, "danger");
    }
};

// Love map search → 다녀온 곳 (v464: after the name/date modal; it used to save at once, dated today, with
// a canned review line).
async function finalizeSaveMapSearchResultVisited(data, chosenDate, chosenEndDate) {
    try {
        const { lat, lng } = await refinedSearchCoords(data);
        const url = `https://map.naver.com/v5/search/${encodeURIComponent(placeSearchName(data.searchName || data.name))}?c=${lat},${lng},15,0,0,0,dh`;
        clearSearchMarkers();
        await saveVisitedPlace({
            name: data.name, category: data.category || "Restaurant", url, lat, lng,
            address: data.address || "", date: chosenDate, endDate: chosenEndDate
        });
    } catch (err) {
        showToast("다녀온 곳 저장 실패: " + err.message, "danger");
    }
}

// "" when a visit date is fine, else why not.
function visitDateProblem(date) {
    if (!date) return "다녀온 날짜를 골라 주세요 📅";
    if (toLocalDateKey(date) > toLocalDateKey(Date.now())) return "다녀온 날짜가 오늘 이후예요. 날짜를 확인해 주세요";
    return "";
}

// Saves a visit from the add sheet or the love map search (v464), then opens the visit log for both
// comments and photos. A place's cloud node is keyed by its name (places/{nameKey}), so a wishlist entry
// with the same name becomes this visit instead of a second row, and one already in 다녀온 곳 isn't
// added twice. Converting writes only the fields it changes (triggerSyncUpload with a field list).
async function saveVisitedPlace(d) {
    const existing = await db.places.where("name").equalsIgnoreCase(d.name)
        .and(p => p.isDeleted !== 1 && p.isVisited !== -1).first();
    if (existing && existing.isVisited === 1) {
        showToast(`'${d.name}'은(는) 이미 다녀온 곳에 있어요. 그 카드에서 사진을 더해 주세요 📸`, "info");
        return null;
    }
    let id;
    if (existing) {
        const upd = { isVisited: 1, createdAt: d.date, endDate: d.endDate || null };
        if (typeof existing.lat !== "number" && typeof d.lat === "number") { upd.lat = d.lat; upd.lng = d.lng; }
        if (!existing.url && d.url) upd.url = d.url;
        const oldAddr = String(existing.notes || "").trim();
        if ((!oldAddr || oldAddr === MANUAL_PIN_PLACEHOLDER) && d.address) upd.notes = d.address;
        await db.places.update(existing.id, upd);
        id = existing.id;
        triggerSyncUpload(id, Object.keys(upd));
        showToast(`위시리스트의 '${d.name}'을(를) 다녀온 곳으로 옮겼어요 📸`, "success");
    } else {
        id = await db.places.add({
            name: d.name,
            category: d.category || "Other",
            url: d.url || "",
            lat: typeof d.lat === "number" ? d.lat : null,
            lng: typeof d.lng === "number" ? d.lng : null,
            priority: "medium",
            notes: d.address || "",
            isVisited: 1,
            review: "",
            peopleCount: 2,
            photo: "",
            createdAt: d.date,
            endDate: d.endDate || null
        });
        triggerSyncUpload(id);
        showToast(`'${d.name}'을(를) 다녀온 곳에 기록했어요 📸`, "success");
    }
    await updateDashboardStats();
    await renderPlacesList();
    updateMapMarkers();
    openVisitModal(id, d.name);
    return id;
}

// 7. Coordinates Parser from pasted URLs
function handleMapUrlInput(e) {
    const url = e.target.value.trim();
    if (!url) return;
    
    const googleMatch = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (googleMatch) {
        const lat = parseFloat(googleMatch[1]);
        const lng = parseFloat(googleMatch[2]);
        document.getElementById("add-place-lat").value = lat;
        document.getElementById("add-place-lng").value = lng;
        showToast("구글 지도 링크 좌표를 파싱 완료했습니다!", "success");
        return;
    }

    const latMatch = url.match(/[?&](lat|mapy)=([0-9.]+)/);
    const lngMatch = url.match(/[?&](lng|mapx)=([0-9.]+)/);
    if (latMatch && lngMatch) {
        let lat = parseFloat(latMatch[2]);
        let lng = parseFloat(lngMatch[2]);
        if (lat > 1000 || lng > 1000) {
            // TM128 fallback simulation
            lat = 37.5665 + (Math.random() - 0.5) * 0.05;
            lng = 126.9780 + (Math.random() - 0.5) * 0.05;
        }
        document.getElementById("add-place-lat").value = lat;
        document.getElementById("add-place-lng").value = lng;
        showToast("네이버 지도 링크에서 좌표 보정 획득 완료!", "success");
        return;
    }

    // Short links
    if (url.includes("naver.me") || url.includes("app.goo.gl")) {
        const lat = 37.5665 + (Math.random() - 0.5) * 0.02;
        const lng = 126.9780 + (Math.random() - 0.5) * 0.02;
        document.getElementById("add-place-lat").value = lat.toFixed(6);
        document.getElementById("add-place-lng").value = lng.toFixed(6);
        showToast("단축 주소는 보안 제약으로 브라우저 단독 좌표 획득이 안 되어 임시 매핑합니다.", "warning");
    }
}

// 8. Modals Management (Quick Add & Visit Logging)
// v445 add sheet: chips drive the hidden <select id="add-place-category"> and the hidden "날짜 미정"
// checkbox, so every date/category helper written for the old form keeps working unchanged.
function addSheetSync() {
    const cat = document.getElementById("add-place-category");
    document.querySelectorAll("#add-cat-chips button").forEach(b => b.classList.toggle("is-on", cat && b.dataset.v === cat.value));
    const undated = document.getElementById("add-place-undated");
    const isUndated = !undated || undated.checked;
    document.querySelectorAll("#add-when-chips button").forEach(b => b.classList.toggle("is-on", (b.dataset.v === "undated") === isUndated));
    const row = document.getElementById("add-dates-row");
    if (row) row.style.display = isUndated ? "none" : "";
}
document.addEventListener("click", e => {
    const c = e.target.closest && e.target.closest("#add-cat-chips button");
    if (c) {
        const sel = document.getElementById("add-place-category");
        sel.value = c.dataset.v;
        addHits.catTouched = true;
        toggleCustomCategoryInput("add");
        addSheetSync();
        return;
    }
    const w = e.target.closest && e.target.closest("#add-when-chips button");
    if (w) {
        const cb = document.getElementById("add-place-undated");
        cb.checked = w.dataset.v === "undated";
        if (!cb.checked && !document.getElementById("add-place-date").value) applyDateFieldState("add", Date.now());
        else window.toggleUndatedDate("add");
        addSheetSync();
    }
});

// v446: the name is looked up as it is typed and the matches are listed under the field, so a name
// with many branches ("스타벅스", "런던베이글뮤지엄") never lands silently on the wrong one. The first
// match is picked by default; "목록에 없어요" saves the place without a location.
// v448: uses the love map's engines (Kakao Places nationwide + within 20km of the phone, Kakao address
// geocoder, Naver geocoder as a fallback) and sorts by distance from the phone like the map does, so a
// name shared by many businesses ("민테크") lists the nearby one first.
const addHits = { q: "", hits: [], pick: 0, timer: null, seq: 0, more: false, catTouched: false };
async function addHitsSearch(q) {
    if (addHits.q === q) return addHits.hits;
    const seq = ++addHits.seq;
    const hits = await lookupPlaceHits(q);
    if (seq !== addHits.seq) return hits;   // a newer search started meanwhile
    addHits.q = q; addHits.hits = hits.slice(0, 8); addHits.pick = addHits.hits.length ? 0 : -1; addHits.more = false;
    addHitsApplyCategory();
    addHitsRender();
    return addHits.hits;
}
// Places matching a typed name or address, nearest first (shared by the add sheet and, since v474, the
// wishlist tab's search box).
async function lookupPlaceHits(q) {
    let hits = [];
    try {
        const loc = await getUserCurrentLocation();
        const lat = loc ? loc.lat : null, lng = loc ? loc.lng : null;
        const [kp, kg] = await Promise.all([
            searchKakaoPlaces(q, lat, lng).catch(() => null),
            searchKakaoGeocoder(q).catch(() => null)
        ]);
        hits = [...(kp || []), ...(kg || [])];
        if (!hits.length && isNaverMapActive && typeof searchNaverGeocoder === "function") {
            hits = (await searchNaverGeocoder(q, lat, lng).catch(() => null)) || [];
        }
        const seen = new Set();
        hits = hits.filter(h => {
            if (!h || !isFinite(h.lat) || !isFinite(h.lng)) return false;
            const k = `${(h.name || "").trim()}_${(+h.lat).toFixed(3)}_${(+h.lng).toFixed(3)}`;
            if (seen.has(k)) return false;
            seen.add(k); return true;
        });
        if (loc) {
            hits.forEach(h => { h.km = calculateDistanceKm(lat, lng, h.lat, h.lng); });
            hits.sort((x, y) => x.km - y.km);
        }
    } catch (err) { console.warn("[Add place] lookup failed", err); }
    return hits;
}

// v474: the wishlist search box also looks the words up on the map and lists the places under the
// wishlist's own matches, each with a 💖 담기 button that opens the same name/date modal as the love
// map search (openMapQuickSave → finalizeSaveMapSearchResultToWishlist).
const wishHits = { q: "", hits: [], timer: null, seq: 0, more: false, loading: false };
function wishHitsSchedule() {
    const input = document.getElementById("wishlist-search-input");
    const q = placeSearchName(input ? input.value : "");
    clearTimeout(wishHits.timer);
    if (q.length < 2) { wishHits.seq++; wishHits.q = ""; wishHits.hits = []; wishHits.loading = false; wishHitsRender(); return; }
    if (q === wishHits.q && !wishHits.loading) { wishHitsRender(); return; }
    wishHits.loading = true;
    wishHitsRender();
    wishHits.timer = setTimeout(async () => {
        const seq = ++wishHits.seq;
        const hits = await lookupPlaceHits(q);
        if (seq !== wishHits.seq) return;
        wishHits.q = q; wishHits.hits = hits.slice(0, 10); wishHits.more = false; wishHits.loading = false;
        wishHitsRender();
    }, 450);
}
async function wishHitsRender() {
    const box = document.getElementById("wishlist-search-hits");
    if (!box) return;
    if (wishHits.loading) { box.innerHTML = `<div class="wl-sec"><span>📍 지도에서 찾는 중…</span></div>`; return; }
    if (!wishHits.q) { box.innerHTML = ""; return; }
    if (!wishHits.hits.length) {
        box.innerHTML = `<div class="wl-sec"><span>📍 지도에서 찾은 곳</span></div><div class="add-hit-note">지도에서도 못 찾았어요 · ＋로 직접 담을 수 있어요</div>`;
        return;
    }
    // Names already on the wishlist get a "담겨 있어요" tag (the same place on another date is still allowed).
    const wished = new Set((await getPlaces())
        .filter(p => p.isDeleted !== 1 && p.isVisited !== -1 && !(p.isVisited === 1 || p.isVisited === true || p.isVisited === "1" || p.isVisited === "true"))
        .map(p => String(p.name || "").trim().toLowerCase()));
    const rows = wishHits.more ? wishHits.hits : wishHits.hits.slice(0, 4);
    box.innerHTML = `<div class="wl-sec"><span>📍 지도에서 찾은 곳 · 바로 담기</span><b>${wishHits.hits.length}</b></div>
        <div class="wl-list card wl-hits">${rows.map(h => {
            const [emoji] = placeCategoryLook(h.category);
            const has = wished.has(String(h.name || "").trim().toLowerCase());
            const enc = encodeURIComponent(JSON.stringify(h));
            return `<div class="wl-hit">
                <span class="wl-hit-ico">${emoji}</span>
                <div class="wl-hit-txt"><b>${escapeHtml(h.name || "")}${has ? ` <em>담겨 있어요</em>` : ""}</b>
                    <small>${escapeHtml([addHitsKm(h.km), h.address].filter(Boolean).join(" · "))}</small></div>
                <button type="button" class="wl-hit-add" onclick="saveMapSearchResult(${jsArg(enc)})">💖 ${has ? "또 담기" : "담기"}</button>
            </div>`;
        }).join("")}</div>
        ${rows.length < wishHits.hits.length ? `<button type="button" class="add-hit-more wl-hits-more" onclick="wishHits.more = true; wishHitsRender()">다른 곳 ${wishHits.hits.length - rows.length}개 더 보기</button>` : ""}`;
}
// The picked spot's Kakao category fills the 종류 chip, unless the person already chose one.
function addHitsApplyCategory() {
    const h = addHits.pick >= 0 ? addHits.hits[addHits.pick] : null;
    emojiSetCategory("add-place-name", h ? h.kakaoCategory : "", h ? h.name : "");
    const sel = document.getElementById("add-place-category");
    if (!h || !h.category || addHits.catTouched || !sel) return;
    sel.value = h.category;
    toggleCustomCategoryInput("add");
    addSheetSync();
}
function addHitsKm(km) {
    if (!isFinite(km)) return "";
    return km < 1 ? `${Math.round(km * 1000)}m` : `${km < 10 ? km.toFixed(1) : Math.round(km)}km`;
}
function addHitsRender(state) {
    const box = document.getElementById("add-hits");
    if (!box) return;
    if (state === "loading") { box.innerHTML = `<div class="add-hit-note">📍 지도에서 찾는 중…</div>`; return; }
    if (!addHits.q) { box.innerHTML = ""; return; }
    if (!addHits.hits.length) { box.innerHTML = `<div class="add-hit-note">📍 지도에서 못 찾았어요 · 위치 없이 저장돼요</div>`; return; }
    const showAll = addHits.more || addHits.pick >= 3;
    const rows = showAll ? addHits.hits : addHits.hits.slice(0, 3);
    box.innerHTML = rows.map((h, i) => `<button type="button" class="add-hit${i === addHits.pick ? " is-on" : ""}" data-i="${i}">
            <b>${escapeHtml(h.name || "")}</b><small>${escapeHtml([addHitsKm(h.km), h.address].filter(Boolean).join(" · "))}</small></button>`).join("")
        + `<div class="add-hit-foot">
        ${rows.length < addHits.hits.length ? `<button type="button" class="add-hit-more">다른 곳 ${addHits.hits.length - rows.length}개 더 보기</button>` : ""}
        <button type="button" class="add-hit add-hit-none${addHits.pick === -1 ? " is-on" : ""}" data-i="-1">목록에 없어요</button></div>`;
}
function addHitsReset() {
    clearTimeout(addHits.timer); addHits.seq++;
    addHits.q = ""; addHits.hits = []; addHits.pick = 0; addHits.more = false;
    addHitsRender();
}
document.addEventListener("input", e => {
    if (!e.target || e.target.id !== "add-place-name") return;
    const q = placeSearchName(e.target.value);   // an added emoji doesn't start a new search
    clearTimeout(addHits.timer);
    if (q.length < 2) { addHitsReset(); return; }
    if (q === addHits.q) { addHits.seq++; addHitsRender(); return; }
    addHitsRender("loading");
    addHits.timer = setTimeout(() => addHitsSearch(q), 450);
});
document.addEventListener("click", e => {
    if (e.target.closest && e.target.closest("#add-hits .add-hit-more")) { addHits.more = true; addHitsRender(); return; }
    const b = e.target.closest && e.target.closest("#add-hits .add-hit");
    if (!b) return;
    addHits.pick = Number(b.dataset.i);
    addHitsApplyCategory();
    addHitsRender();
});

// v464: the add sheet saves to 가고 싶은 곳 (wish) or 다녀온 곳 (visited); the visited tab's ＋ opens it in that mode.
let addPlaceMode = "wish";
function addSubmitLabel() { return addPlaceMode === "visited" ? "📸 기록하기" : "💗 담기"; }
window.setAddPlaceMode = function(mode) {
    addPlaceMode = mode === "visited" ? "visited" : "wish";
    const visited = addPlaceMode === "visited";
    document.querySelectorAll("#add-mode-seg button").forEach(b => b.classList.toggle("is-on", b.dataset.mode === addPlaceMode));
    const title = document.getElementById("add-title");
    if (title) title.textContent = visited ? "📸 다녀온 곳 추가" : "💗 가고 싶은 곳 추가";
    const whenLabel = document.getElementById("add-when-label");
    if (whenLabel) whenLabel.textContent = visited ? "다녀온 날" : "언제";
    document.getElementById("add-when-chips")?.classList.toggle("hidden", visited);
    document.getElementById("add-memo-wrap")?.classList.toggle("hidden", visited);   // the visit log asks for both comments next
    const btn = document.getElementById("btn-add-submit");
    if (btn && !btn.disabled) btn.textContent = addSubmitLabel();
    if (visited) {
        const cb = document.getElementById("add-place-undated");
        if (cb) cb.checked = false;
        if (!document.getElementById("add-place-date").value) applyDateFieldState("add", Date.now());
        else window.toggleUndatedDate("add");
    }
    addSheetSync();
};

function openAddPlaceModal(mode) {
    document.getElementById("modal-place-add").classList.add("active");
    addHitsReset();
    addHits.catTouched = false;
    emojiFieldReset("add-place-name");
    getUserCurrentLocation();   // warm the location fix so the first search can sort by distance
    // 기본값: 날짜 미정 (v445) — "날짜 정하기"를 누르면 오늘부터 채워져요
    applyDateFieldState("add", null);
    const sel = document.getElementById("add-place-category");
    if (sel) sel.value = "Cafe";
    toggleCustomCategoryInput("add");
    document.getElementById("add-link-row")?.classList.add("hidden");
    document.getElementById("add-link-toggle")?.classList.remove("hidden");
    setAddPlaceMode(typeof mode === "string" ? mode : "wish");   // a click listener passes an Event
    if (window.lucide) lucide.createIcons();
    setTimeout(() => document.getElementById("add-place-name")?.focus(), 80);
}

function closeAddPlaceModal() {
    document.getElementById("modal-place-add").classList.remove("active");
    document.getElementById("form-place-add").reset();
    ["add-place-lat", "add-place-lng"].forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
    applyDateFieldState("add", null);
    addHitsReset();
    addSheetSync();
}

async function handleAddPlaceSubmit(e) {
    e.preventDefault();
    const name = document.getElementById("add-place-name").value.trim();
    const catSelect = document.getElementById("add-place-category").value;
    const catCustom = document.getElementById("add-place-custom-category").value.trim();
    const category = (catSelect === "custom" && catCustom) ? catCustom : catSelect;
    const url = document.getElementById("add-place-url").value.trim();
    let lat = parseFloat(document.getElementById("add-place-lat").value);
    let lng = parseFloat(document.getElementById("add-place-lng").value);
    const notes = document.getElementById("add-place-notes").value.trim();
    const priority = document.getElementById("add-place-priority").value;

    const undatedAddEl = document.getElementById("add-place-undated");
    const undatedAdd = undatedAddEl ? undatedAddEl.checked : false;
    const pickedDate = readDateFieldValue("add");
    const pickedEndDate = readEndDateFieldValue("add");

    if (!isValidDateRange(pickedDate, pickedEndDate)) {
        showToast("종료일은 시작일보다 빠를 수 없습니다.", "danger");
        return;
    }
    const asVisited = addPlaceMode === "visited";
    if (asVisited && visitDateProblem(pickedDate)) { showToast(visitDateProblem(pickedDate), "warning"); return; }

    // v445/v446: no lat/lng fields any more. A pasted map link still fills them; otherwise the spot
    // picked from the Kakao match list gives the coordinates and the address (notes is the address
    // everywhere — see CLAUDE.md). "목록에 없어요" or no match leaves them empty (updateMapMarkers()
    // tries the name later), instead of the old random spot in Seoul.
    let address = "";
    const submitBtn = document.getElementById("btn-add-submit");
    if (isNaN(lat) || isNaN(lng)) {
        const searchQ = placeSearchName(name);
        if (searchQ && addHits.q !== searchQ) {   // saved before the list for this exact name came back
            if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "📍 위치 찾는 중…"; }
            clearTimeout(addHits.timer);
            await addHitsSearch(searchQ);
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = addSubmitLabel(); }
        }
        const hit = searchQ && addHits.q === searchQ && addHits.pick >= 0 ? addHits.hits[addHits.pick] : null;
        if (hit) {
            lat = parseFloat(hit.lat); lng = parseFloat(hit.lng);
            address = hit.address && hit.address !== "카카오 장소 검색" ? hit.address : "";
        }
    }
    if (isNaN(lat) || isNaN(lng)) { lat = null; lng = null; }
    // The memo is a person's note, not an address: it goes in as this phone's comment.
    const me = (typeof couple !== "undefined" && couple.me) || "A";
    const memoField = me === "B" ? "commentB" : "commentA";

    if (asVisited) {
        closeAddPlaceModal();
        try {
            await saveVisitedPlace({ name, category, url, lat, lng, address, date: pickedDate, endDate: pickedEndDate });
        } catch (err) {
            showToast("다녀온 곳 저장 실패: " + err.message, "danger");
        }
        return;
    }

    try {
        const newAddedId = await db.places.add({
            name,
            category,
            url,
            lat,
            lng,
            priority,
            notes: address,
            [memoField]: notes,
            isVisited: 0,
            review: "",
            peopleCount: 2,
            photo: "",
            // 선택한 방문 예정일을 반영한다. "날짜 미정"이면 null, 아무것도 안 고르면 오늘.
            // 예전엔 입력한 날짜를 무시하고 항상 오늘로 저장했다.
            createdAt: undatedAdd ? null : (pickedDate || new Date().toISOString()),
            // 기간(여러 날짜)으로 등록하지 않았으면 null = 당일 하루만 (디폴트)
            endDate: undatedAdd ? null : pickedEndDate
        });

        showToast(`${name} 장소가 저장되었습니다 🌸`, "success");
        closeAddPlaceModal();
        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();
        triggerSyncUpload(newAddedId);
    } catch (err) {
        showToast("장소 추가 실패: " + err.message, "danger");
    }
}

async function openVisitModal(placeId, placeName) {
    // Pull the partner's latest comment in first — otherwise adding photos here re-saves whatever
    // stale comment this device last synced, silently erasing anything the partner wrote since.
    await refreshSinglePlaceFromCloud(placeId);
    const place = await db.places.get(placeId);
    document.getElementById("visit-place-id").value = placeId;
    document.getElementById("visit-place-name").textContent = placeName;
    
    // Customize label names based on settings
    const lblA = document.getElementById("visit-lbl-comment-a");
    if (lblA) lblA.textContent = partnerAName;
    const lblB = document.getElementById("visit-lbl-comment-b");
    if (lblB) lblB.textContent = partnerBName;

    const commA = document.getElementById("visit-comment-a");
    if (commA) commA.value = place ? (place.commentA || "") : "";
    const commB = document.getElementById("visit-comment-b");
    if (commB) commB.value = place ? (place.commentB || "") : "";
    if (place) emojiPrepareComments(place, ["visit-comment-a", "visit-comment-b"]);

    document.getElementById("modal-visit-log").classList.add("active");
}

function closeVisitModal() {
    document.getElementById("modal-visit-log").classList.remove("active");
    document.getElementById("form-visit-log").reset();
    revokePhotoPreviewObjectUrls(document.getElementById("visit-photo-preview"));
    document.getElementById("visit-photo-preview").innerHTML = `<span>여기를 클릭해 이미지를 선택하세요. (여러 장 선택 가능) 📸</span>`;
}

// Builds one preview thumbnail. Uses URL.createObjectURL(file) rather than
// FileReader.readAsDataURL — reading a full-resolution phone-camera photo (often several MB) as
// base64 just to show a 60px thumbnail forced the browser to decode/paint each huge inline <img>
// one at a time as its async FileReader happened to resolve, which is what caused the screen to
// visibly flicker several/dozen times while picking photos (and the flicker kept going into
// whatever the user clicked next — save or cancel — since those FileReaders were still trickling
// in). createObjectURL is synchronous and just points at the original blob without copying/encoding
// it, so every preview appears in one paint instead of stuttering in one-by-one. The object URL is
// revoked once compression reads it at submit time, or when the modal is closed without saving —
// see compressBase64Image and closeVisitModal/closeEditPlaceModal.
function appendPhotoPreview(container, file) {
    const objectUrl = URL.createObjectURL(file);
    const wrapper = document.createElement("div");
    wrapper.style.cssText = "position:relative; display:inline-block; margin:3px;";
    wrapper.dataset.objectUrl = objectUrl;
    wrapper.innerHTML = `
        <img src="${objectUrl}" alt="Preview" style="width:60px; height:60px; object-fit:cover; border-radius:8px; border:1px solid rgba(255,101,132,0.3);">
        <button type="button" onclick="URL.revokeObjectURL(this.parentElement.dataset.objectUrl); this.parentElement.remove(); event.stopPropagation();" style="position:absolute; top:-5px; right:-5px; background:#FF4757; color:#fff; border:none; border-radius:50%; width:20px; height:20px; font-size:11px; font-weight:bold; cursor:pointer; display:flex; align-items:center; justify-content:center; line-height:1; box-shadow:0 2px 4px rgba(0,0,0,0.2);">✕</button>
    `;
    container.appendChild(wrapper);
}

// Revokes every still-outstanding object URL in a photo preview container — call when a modal
// closes without the photos being read/compressed (e.g. cancel), so a batch of newly picked photos
// doesn't leak their blob URLs for the rest of the session.
function revokePhotoPreviewObjectUrls(container) {
    if (!container) return;
    container.querySelectorAll('[data-object-url]').forEach(el => {
        try { URL.revokeObjectURL(el.dataset.objectUrl); } catch (e) { /* already revoked */ }
    });
}

function handlePhotoUploadPreview(e) {
    const files = e.target.files;
    const previewContainer = document.getElementById("visit-photo-preview");
    if (!previewContainer) return;
    if (!files || files.length === 0) return;

    // Remove placeholder span if present
    const span = previewContainer.querySelector("span");
    if (span) span.remove();

    Array.from(files).forEach(file => appendPhotoPreview(previewContainer, file));
}

function handleEditPhotoUploadPreview(e) {
    const files = e.target.files;
    const previewContainer = document.getElementById("edit-place-photo-preview");
    if (!previewContainer) return;
    if (!files || files.length === 0) return;

    // Remove placeholder span if present
    const span = previewContainer.querySelector("span");
    if (span) span.remove();

    Array.from(files).forEach(file => appendPhotoPreview(previewContainer, file));
}

// 9. Photo Compressor Logic (High Quality Preserving Pipeline, max 2560px, 90% quality)
// Accepts either a data: URL (an already-stored photo, re-shown by openEditPlaceModal) or a blob:
// object URL (a freshly picked file — see appendPhotoPreview). Either way the result is always a
// data: URL, since blob: URLs are only valid for this page session and can't be stored/synced.
function compressBase64Image(base64Str, maxWidth = 1024, maxHeight = 1024, quality = 0.75) {
    return new Promise((resolve) => {
        if (!base64Str) return resolve("");
        const isBlobUrl = base64Str.startsWith("blob:");
        if (!base64Str.startsWith("data:image") && !isBlobUrl) return resolve(base64Str);

        const img = new Image();
        img.onload = () => {
            let w = img.width, h = img.height;
            if (w > maxWidth || h > maxHeight) {
                const ratio = Math.min(maxWidth / w, maxHeight / h);
                w = Math.round(w * ratio);
                h = Math.round(h * ratio);
            }
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, w, h);
            if (isBlobUrl) URL.revokeObjectURL(base64Str);
            resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = () => {
            if (isBlobUrl) URL.revokeObjectURL(base64Str);
            // A blob: URL is meaningless once this page session ends — never store one.
            resolve(isBlobUrl ? "" : base64Str);
        };
        img.src = base64Str;
    });
}

async function handleVisitLogSubmit(e) {
    e.preventDefault();
    const id = parseInt(document.getElementById("visit-place-id").value);

    const commAEl = document.getElementById("visit-comment-a");
    const commBEl = document.getElementById("visit-comment-b");
    const commentA = commAEl ? commAEl.value.trim() : "";
    const commentB = commBEl ? commBEl.value.trim() : "";

    const photoImgs = document.querySelectorAll("#visit-photo-preview img");
    const photosBase64 = [];

    try {
        for (let i = 0; i < photoImgs.length; i++) {
            const compressed = await compressBase64Image(photoImgs[i].src);
            if (compressed) {
                photosBase64.push(compressed);
            }
        }

        // This save REPLACES the place's cloud photo list with only the photos picked here, so be sure
        // this device isn't about to overwrite photos it doesn't know about (see photoBaselineProblem).
        if (syncRoomId && photosBase64.length > 0) {
            const visitPlace = await db.places.get(id);
            const photoProblem = await photoBaselineProblem(visitPlace);
            if (photoProblem) {
                showToast(photoProblem, "danger");
                kickPhotoResync();
                return;
            }
        }

        const updateObj = {
            isVisited: 1,
            peopleCount: 2,
            commentA: commentA,
            commentB: commentB
        };

        if (photosBase64.length > 0) {
            updateObj.photo = photosBase64[0];
            updateObj.photos = photosBase64;
        }

        await db.places.update(id, updateObj);
        
        showToast("방문 기록 및 파트너 코멘트가 저장되었습니다 💖", "success");
        closeVisitModal();
        
        // Proactively upload photos to standalone Firebase DB path if sync active
        if (syncRoomId && photosBase64.length > 0) {
            await uploadPhotoToCloud(id, photosBase64);
        }

        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();
        triggerSyncUpload(id);
    } catch(err) {
        showToast("기록 등록 실패: " + err.message, "danger");
    }
}

// Edit Place Modal Controls
async function openEditPlaceModal(id, fromGallery = false) {
    // Pull the partner's latest comment in first — otherwise saving this modal (even just to add
    // photos) re-saves whatever stale comment this device last synced, silently erasing anything
    // the partner wrote since.
    await refreshSinglePlaceFromCloud(id);
    const place = await db.places.get(id);
    if (!place) return;

    document.getElementById("edit-place-id").value = place.id;
    document.getElementById("edit-place-name").value = place.name;
    emojiFieldReset("edit-place-name");
    emojiPrepareComments(place, ["edit-place-comment-a", "edit-place-comment-b"]);

    // 삭제 버튼은 갤러리에서 연 경우에만 노출 — 다녀온곳/위시리스트 카드는 이미 자체 삭제
    // 버튼이 있어서 여기 또 두면 중복.
    const deleteBtn = document.getElementById("btn-delete-place-in-edit-modal");
    if (deleteBtn) deleteBtn.classList.toggle("hidden", !fromGallery);

    const categorySelect = document.getElementById("edit-place-category");
    const customInput = document.getElementById("edit-place-custom-category");
    const standardCategories = ["Restaurant", "Cafe", "Bar", "Park", "Museum", "Other"];
    
    if (standardCategories.includes(place.category)) {
        if (categorySelect) categorySelect.value = place.category;
        if (customInput) {
            customInput.style.display = "none";
            customInput.value = "";
        }
    } else {
        if (categorySelect) categorySelect.value = "custom";
        if (customInput) {
            customInput.style.display = "block";
            customInput.value = place.category || "";
        }
    }
    
    // 방문 예정일 + "날짜 미정" 체크박스 상태를 저장된 값에 맞춰 세팅
    // 예전엔 값이 없을 때 오늘 날짜를 채워넣어 미정 상태를 표현할 수 없었다.
    applyDateFieldState("edit", place.createdAt || place.date, place.endDate);

    // Clean address from notes
    const cleanAddress = (place.notes || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
    document.getElementById("edit-place-address").value = cleanAddress;

    // Partner comment labels & values
    const lblA = document.getElementById("edit-lbl-comment-a");
    if (lblA) lblA.textContent = partnerAName;
    const lblB = document.getElementById("edit-lbl-comment-b");
    if (lblB) lblB.textContent = partnerBName;

    const commentAEl = document.getElementById("edit-place-comment-a");
    if (commentAEl) commentAEl.value = place.commentA || "";
    const commentBEl = document.getElementById("edit-place-comment-b");
    if (commentBEl) commentBEl.value = place.commentB || "";

    const visitedFields = document.getElementById("edit-visited-fields");
    if (place.isVisited === 1) {
        if (visitedFields) visitedFields.style.display = "block";

        // Display existing photos for editing
        const photoPreview = document.getElementById("edit-place-photo-preview");
        if (photoPreview) {
            const existingPhotos = place.photos || (place.photo ? [place.photo] : []);
            if (existingPhotos.length > 0) {
                photoPreview.innerHTML = "";
                existingPhotos.forEach(pSrc => {
                    const wrapper = document.createElement("div");
                    wrapper.style.cssText = "position:relative; display:inline-block; margin:3px;";
                    wrapper.innerHTML = `
                        <img src="${pSrc}" alt="Memory" style="width:60px; height:60px; object-fit:cover; border-radius:8px; border:1px solid rgba(255,101,132,0.3);">
                        <button type="button" onclick="this.parentElement.remove(); event.stopPropagation();" style="position:absolute; top:-5px; right:-5px; background:#FF4757; color:#fff; border:none; border-radius:50%; width:20px; height:20px; font-size:11px; font-weight:bold; cursor:pointer; display:flex; align-items:center; justify-content:center; line-height:1; box-shadow:0 2px 4px rgba(0,0,0,0.2);">✕</button>
                    `;
                    photoPreview.appendChild(wrapper);
                });
            } else {
                photoPreview.innerHTML = `<span>여기를 클릭해 이미지를 선택/수정하세요. (여러 장 선택 가능) 📸</span>`;
            }
        }
    } else {
        if (visitedFields) visitedFields.style.display = "none";
    }

    document.getElementById("modal-edit-place").classList.add("active");
    setTimeout(() => lucide.createIcons(), 50);
}

function closeEditPlaceModal() {
    const modal = document.getElementById("modal-edit-place");
    if (modal) modal.classList.remove("active");
    const form = document.getElementById("form-edit-place");
    if (form) form.reset();
    // form.reset()은 체크박스만 되돌리므로 날짜 입력의 disabled 상태를 직접 푼다
    const editDateInput = document.getElementById("edit-place-date");
    if (editDateInput) {
        editDateInput.disabled = false;
        editDateInput.style.opacity = "";
    }
    const photoPreview = document.getElementById("edit-place-photo-preview");
    if (photoPreview) {
        revokePhotoPreviewObjectUrls(photoPreview);
        photoPreview.innerHTML = `<span>여기를 클릭해 이미지를 선택/수정하세요. (여러 장 선택 가능) 📸</span>`;
    }
}
window.closeEditPlaceModal = closeEditPlaceModal;

window.deletePlaceFromEditModal = async function() {
    const idEl = document.getElementById("edit-place-id");
    if (!idEl || !idEl.value) {
        showToast("삭제할 장소를 찾을 수 없습니다.", "warning");
        return;
    }
    const placeId = parseInt(idEl.value);
    const place = await db.places.get(placeId);
    if (!place) {
        showToast("장소 데이터를 찾을 수 없습니다.", "warning");
        return;
    }

    if (!(await showConfirmModal(`'${place.name}' 장소 전체를 삭제하시겠습니까?\n\n이 장소의 모든 사진과 기록이 함께 삭제됩니다.`))) return;

    await markPlaceDeleted(placeId);
    closeEditPlaceModal();
    showToast(`'${place.name}' 장소가 삭제되었습니다! 🗑️`, "success");

    await renderPlacesList();
    await renderGallery();
    await updateDashboardStats();
    await renderCalendar();
    updateMapMarkers();
};

// ── Emoji picks & suggestions (v452) ───────────────────────────────────────────────────────────────
// Name fields get a row of event emoji plus a one-line "💒 이름 앞에 붙일까요?" suggestion, picked from
// the name's words or the searched spot's Kakao category. Comment fields get reaction emoji (the ones
// that suit the place first) and a suggestion from the words being typed. All local: no AI, works offline.
// Only emoji from Unicode 12 or older: newer ones (🩷 🫶 🥹 🫠 …) are empty boxes on Windows 10 and old phones.
const EMOJI_NAME_CHIPS = ["💒", "💍", "🎂", "🎉", "💐", "🍽️", "☕", "🍰", "🍷", "🍺", "🎬", "🎤", "🎨", "🎡", "🌸", "🍁", "⛄", "🏖️", "⛺", "✈️", "🏨", "🎁", "💖", "✨"];
// 서나네 식탁 menu names (meals.js, v455).
const EMOJI_FOOD_CHIPS = ["🍝", "🍛", "🍲", "🥘", "🍳", "🥗", "🍜", "🍣", "🍱", "🍙", "🍚", "🥟", "🍖", "🍗", "🥩", "🍤", "🌮", "🍕", "🍔", "🥪",
    "🥞", "🍰", "🧁", "🍪", "🍩", "🍓", "☕", "🍷", "🍻", "🍶"];
const EMOJI_FOOD_HINTS = [
    [/파스타|스파게티|까르보|알리오|라자냐|뇨끼/, "🍝"], [/카레|커리|하이라이스|짜장|덮밥/, "🍛"],
    [/찌개|국$|국밥|탕$|전골|수프|스프|미역국|떡국/, "🍲"], [/감바스|빠에야|스튜|라따뚜이|찜$/, "🥘"],
    [/계란|달걀|오믈렛|스크램블|에그|프라이/, "🍳"], [/샐러드|포케/, "🥗"], [/라면|라멘|우동|국수|쌀국수|냉면|짬뽕|소바|면$/, "🍜"],
    [/초밥|스시|회$|사시미|연어/, "🍣"], [/도시락|정식|한상/, "🍱"], [/주먹밥|김밥|오니기리/, "🍙"], [/볶음밥|비빔밥|솥밥|리조또|오므라이스|밥$/, "🍚"],
    [/만두|딤섬|교자/, "🥟"], [/갈비|수육|보쌈|족발|삼겹|목살|제육|불고기/, "🍖"], [/치킨|닭|윙/, "🍗"], [/스테이크|소고기|차돌|안심|등심/, "🥩"],
    [/새우|튀김|돈가스|돈까스|까스/, "🍤"], [/타코|부리또|퀘사디아/, "🌮"], [/피자/, "🍕"], [/버거|햄버거/, "🍔"], [/샌드위치|토스트|베이글/, "🥪"],
    [/팬케이크|와플|프렌치/, "🥞"], [/케이크|티라미수|디저트|푸딩/, "🍰"], [/쿠키|스콘|마들렌|휘낭시에/, "🍪"], [/떡볶이|떡/, "🍢"]
];
const EMOJI_COMMENT_CHIPS = ["😍", "🥰", "😋", "😆", "🥳", "🤭", "😴", "😢", "😭", "👍", "💯", "🔥", "✨", "💖", "❤️", "📸"];
// [pattern, emoji]: the first match wins.
const EMOJI_NAME_HINTS = [
    [/결혼|웨딩|예식|혼례/, "💒"], [/프러포즈|프로포즈|청혼/, "💍"], [/생일|생신|birthday/i, "🎂"],
    [/기념일|주년|\d+00\s?일|천일/, "💖"], [/파티|축하|돌잔치|집들이|송년회|신년회/, "🎉"],
    [/콘서트|공연|뮤지컬|연극|페스티벌|팬미팅/, "🎤"], [/영화|CGV|메가박스|롯데시네마/i, "🎬"],
    [/전시|미술관|박물관|갤러리|팝업/, "🎨"], [/놀이공원|테마파크|에버랜드|롯데월드/, "🎡"],
    [/벚꽃|꽃구경|꽃축제|수목원|식물원/, "🌸"], [/단풍/, "🍁"], [/스키장|눈썰매/, "⛄"],
    [/바다|해변|해수욕장|비치/, "🏖️"], [/캠핑|글램핑/, "⛺"], [/여행|공항|비행기/, "✈️"],
    [/호텔|펜션|리조트|호캉스|숙소/, "🏨"], [/선물/, "🎁"], [/와인|칵테일/, "🍷"], [/맥주|호프|펍/, "🍺"],
    [/케이크|디저트|베이커리|빵/, "🍰"], [/카페|커피|coffee/i, "☕"]
];
// Kakao's category text ("가정,생활 > 결혼 > 예식장"): only the telling ones, not every 카페/음식점.
const EMOJI_CATEGORY_HINTS = [
    [/예식장|웨딩/, "💒"], [/영화관/, "🎬"], [/공연장|극장|콘서트/, "🎤"], [/미술관|박물관|전시/, "🎨"],
    [/테마파크|놀이공원|워터파크/, "🎡"], [/수목원|식물원/, "🌸"], [/해수욕장|해변/, "🏖️"], [/캠핑|야영/, "⛺"],
    [/호텔|펜션|리조트|숙박/, "🏨"], [/스키/, "⛄"]
];
const EMOJI_COMMENT_HINTS = [
    [/또\s?(?:오|가|와)|다음에\s?또|재방문|단골/, "💖"], [/맛있|맛집|존맛|꿀맛|jmt/i, "😋"], [/배불|배터지/, "🤤"],
    [/재밌|재미있|웃겼|웃기|웃음/, "😆"], [/예쁘|이쁘|예뻤|이뻤|분위기|감성/, "😍"], [/행복|좋았|최고|사랑/, "🥰"],
    [/축하|생일/, "🥳"], [/사진|인생샷/, "📸"], [/피곤|졸려|졸렸|힘들/, "😴"], [/추웠|추워|춥다/, "🥶"],
    [/더웠|더워|덥다/, "🥵"], [/비싸|비쌌/, "💸"], [/아쉽|아쉬웠|슬펐|슬퍼/, "😢"], [/감동|울었|눈물/, "😭"]
];
// Reaction emoji that suit the place go to the front of the comment row.
const EMOJI_COMMENT_FRONT = { cafe: ["☕", "🍰", "🥐"], restaurant: ["😋", "🍽️", "💯"], bar: ["🍷", "🍻", "🥂"], park: ["🌿", "🌸", "🚶"], museum: ["🎨", "🖼️", "📸"] };
const EMOJI_NAME_FRONT = { "💒": ["💒", "🥂", "💐"], "🎂": ["🎂", "🥳", "🎁"], "🎬": ["🍿", "🎬"], "🎤": ["🎤", "🎶"], "🏖️": ["🌊", "🏖️"], "🌸": ["🌸", "🌷"], "💖": ["💖", "💑"] };
const EMOJI_ANY_RE = /[☀-➿⭐⭕]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|\uD83E[\uDC00-\uDFFF]/;
const EMOJI_STRIP_RE = /(?:[☀-➿⭐⭕]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|\uD83E[\uDC00-\uDFFF])[️‍]*/g;
function hasEmoji(s) { return EMOJI_ANY_RE.test(String(s || "")); }
// The name without emoji, for map searches ("💒 빌라드파티엔" → "빌라드파티엔").
function placeSearchName(name) {
    return String(name || "").replace(EMOJI_STRIP_RE, " ").replace(/[️‍]/g, "").replace(/\s+/g, " ").trim();
}
function emojiHint(text, hints) {
    const s = String(text || "");
    for (const [re, e] of hints) if (re.test(s)) return e;
    return "";
}
function emojiCommentFront(place) {
    const cat = String(applyCategoryOverride(place.name, place.notes, place.category) || "").toLowerCase();
    const byName = emojiHint(place.name, EMOJI_NAME_HINTS);
    return [...(EMOJI_NAME_FRONT[byName] || (byName ? [byName] : [])), ...(EMOJI_COMMENT_FRONT[cat] || [])];
}

const emojiFields = new Map();   // input id → { kind, input, box, dismissed, catText, baseName, front }
// opts.after: put the row after another element; opts.focusOnly: show it only while the field is focused.
function emojiAttach(id, kind, opts = {}) {
    const input = document.getElementById(id);
    if (!input || emojiFields.has(id)) return;
    const box = document.createElement("div");
    box.className = `emoji-box${opts.focusOnly ? " is-focus-only" : ""}`;
    box.dataset.for = id;
    box.innerHTML = `<div class="emoji-suggest hidden"></div><div class="emoji-row" role="group" aria-label="이모지 넣기"></div>`;
    ((opts.after && document.getElementById(opts.after)) || input).insertAdjacentElement("afterend", box);
    emojiFields.set(id, { kind, input, box, dismissed: new Set(), catText: "", baseName: "", front: [] });
    emojiRenderChips(id);
    // Comments are suggested only while typing, so opening a filled-in form doesn't nag.
    input.addEventListener("input", () => emojiSuggestRefresh(id));
    if (opts.focusOnly) {
        let t = null;
        input.addEventListener("focus", () => { clearTimeout(t); box.classList.add("is-active"); });
        input.addEventListener("blur", () => { t = setTimeout(() => box.classList.remove("is-active"), 150); });
    }
}
function emojiRenderChips(id) {
    const f = emojiFields.get(id);
    if (!f) return;
    const base = f.kind === "name" ? EMOJI_NAME_CHIPS : f.kind === "food" ? EMOJI_FOOD_CHIPS : EMOJI_COMMENT_CHIPS;
    const list = [...new Set([...f.front, ...base])];
    f.box.querySelector(".emoji-row").innerHTML = list.map(e => `<button type="button" class="emoji-chip" data-e="${e}">${e}</button>`).join("");
}
function emojiSuggestHide(id) {
    const f = emojiFields.get(id);
    if (f) f.box.querySelector(".emoji-suggest").classList.add("hidden");
}
function emojiSuggestRefresh(id) {
    const f = emojiFields.get(id);
    if (!f) return;
    const text = f.input.value;
    if (!text.trim() || hasEmoji(text)) return emojiSuggestHide(id);
    // Names: words the person added to the searched name come first ("… - 동완쌤 결혼식"), then the spot's
    // Kakao category (예식장), then the searched name itself ("빌라드파티앤" would otherwise read as 파티 🎉).
    const added = f.baseName ? text.split(f.baseName).join(" ") : text;
    const e = f.kind === "name"
        ? (emojiHint(added, EMOJI_NAME_HINTS) || emojiHint(f.catText, EMOJI_CATEGORY_HINTS) || emojiHint(text, EMOJI_NAME_HINTS))
        : f.kind === "food" ? emojiHint(text, EMOJI_FOOD_HINTS)
        : emojiHint(text, EMOJI_COMMENT_HINTS);
    if (!e || f.dismissed.has(e)) return emojiSuggestHide(id);
    const el = f.box.querySelector(".emoji-suggest");
    el.innerHTML = `<span>${e} ${f.kind === "comment" ? "끝에 붙일까요?" : "이름 앞에 붙일까요?"}</span>`
        + `<button type="button" data-act="apply" data-e="${e}">붙이기</button>`
        + `<button type="button" class="emoji-x" data-act="dismiss" data-e="${e}" aria-label="닫기">✕</button>`;
    el.classList.remove("hidden");
}
// A field opened for a new place: forget dismissals and the last spot's category.
function emojiFieldReset(id) {
    const f = emojiFields.get(id);
    if (!f) return;
    f.dismissed.clear(); f.catText = ""; f.baseName = "";
    emojiSuggestHide(id);
}
function emojiSetCategory(id, catText, baseName) {
    const f = emojiFields.get(id);
    if (!f) return;
    f.catText = catText || "";
    f.baseName = baseName || "";
    emojiSuggestRefresh(id);
}
function emojiPrepareComments(place, ids) {
    const front = emojiCommentFront(place);
    ids.forEach(id => {
        const f = emojiFields.get(id);
        if (!f) return;
        emojiFieldReset(id);
        f.front = front;
        emojiRenderChips(id);
    });
}
function emojiInsert(input, emoji) {
    const v = input.value;
    const focused = document.activeElement === input;
    const s = focused && typeof input.selectionStart === "number" ? input.selectionStart : v.length;
    const en = focused && typeof input.selectionEnd === "number" ? input.selectionEnd : v.length;
    const before = v.slice(0, s), after = v.slice(en);
    const ins = (before && !/\s$/.test(before) ? " " : "") + emoji + (after && !/^\s/.test(after) ? " " : "");
    if (input.maxLength > 0 && before.length + ins.length + after.length > input.maxLength) {
        showToast("글자 수가 가득 찼어요", "info");
        return;
    }
    input.value = before + ins + after;
    if (focused) { try { input.setSelectionRange(before.length + ins.length, before.length + ins.length); } catch (_) {} }
    input.dispatchEvent(new Event("input", { bubbles: true }));
}
function emojiApplySuggestion(id, e) {
    const f = emojiFields.get(id);
    if (!f) return;
    const v = f.input.value.trim();
    f.input.value = f.kind === "comment" ? `${v} ${e}` : `${e} ${v}`;
    emojiSuggestHide(id);
    f.input.dispatchEvent(new Event("input", { bubbles: true }));
}
// Keep the keyboard up: a tap on an emoji button must not take focus from the field.
["pointerdown", "mousedown"].forEach(type => document.addEventListener(type, e => {
    if (e.target.closest && e.target.closest(".emoji-box button")) e.preventDefault();
}));
document.addEventListener("click", e => {
    const btn = e.target.closest && e.target.closest(".emoji-box button");
    if (!btn) return;
    const id = btn.closest(".emoji-box").dataset.for;
    const f = emojiFields.get(id);
    if (!f) return;
    if (btn.classList.contains("emoji-chip")) emojiInsert(f.input, btn.dataset.e);
    else if (btn.dataset.act === "apply") emojiApplySuggestion(id, btn.dataset.e);
    else if (btn.dataset.act === "dismiss") { f.dismissed.add(btn.dataset.e); emojiSuggestHide(id); }
});
function emojiSetup() {
    emojiAttach("add-place-name", "name", { after: "add-hits" });
    emojiAttach("wishlistq-place-name", "name", { after: "wishlistq-place-orig" });
    emojiAttach("edit-place-name", "name");
    emojiAttach("cs-text", "comment");
    emojiAttach("add-place-notes", "comment", { focusOnly: true });
    emojiAttach("meal-name", "food");
    emojiAttach("meal-note", "comment", { focusOnly: true, after: "meal-row" });
    ["visit-comment-a", "visit-comment-b", "edit-place-comment-a", "edit-place-comment-b"]
        .forEach(id => emojiAttach(id, "comment", { focusOnly: true }));
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", emojiSetup);
else emojiSetup();

// One partner's comment, in a bottom sheet with reaction emoji (v452; it used to be a prompt()).
let commentSheet = null;   // { before, onSave(text) }
// Shared one-comment bottom sheet (v455): place comments use it through quickEditComment, and meals.js
// through openCommentSheet. opts: { title, meta, label, thumb (img src), icon, tint, value, front (emoji), onSave }.
window.openCommentSheet = function(opts) {
    const sheet = document.getElementById("modal-comment-sheet");
    const ta = document.getElementById("cs-text");
    if (!sheet || !ta) return;
    commentSheet = { before: opts.value || "", onSave: opts.onSave };
    document.getElementById("cs-title").textContent = opts.title || "";
    document.getElementById("cs-meta").textContent = opts.meta || "";
    document.getElementById("cs-label").textContent = opts.label || "💬 한마디";
    const thumb = document.getElementById("cs-thumb");
    thumb.style.background = opts.tint || "#FBEAF0";
    thumb.innerHTML = opts.thumb ? `<img src="${escapeHtml(opts.thumb)}" alt="">` : (opts.icon || "💬");
    ta.value = opts.value || "";
    ta.placeholder = opts.placeholder || "오늘 어땠어요?";
    const saveBtn = document.getElementById("cs-save");
    if (saveBtn) saveBtn.textContent = opts.saveLabel || "저장";
    // opts.quick (v470): one-tap phrases above the text box, [{ t, pick }] — tapping one sends it as is.
    const quick = document.getElementById("cs-quick");
    const list = Array.isArray(opts.quick) ? opts.quick : [];
    if (quick) {
        quick.hidden = !list.length;
        quick.innerHTML = list.length ? `<div class="cs-quick-title">${escapeHtml(opts.quickTitle || "자주 하는 말")}</div>
            <div class="cs-quick-row">${list.map((q, i) => `<button type="button" class="cs-quick-btn${q.pick ? " is-pick" : ""}" data-i="${i}">${escapeHtml(q.t)}</button>`).join("")}</div>` : "";
        quick.onclick = e => {
            const b = e.target.closest && e.target.closest(".cs-quick-btn");
            if (!b || !list[+b.dataset.i]) return;
            ta.value = list[+b.dataset.i].t;
            saveCommentSheet();
        };
    }
    const f = emojiFields.get("cs-text");
    if (f) { emojiFieldReset("cs-text"); f.front = opts.front || []; emojiRenderChips("cs-text"); }
    sheet.classList.add("active");
    if (window.lucide) lucide.createIcons();
    // With quick phrases the keyboard would cover them, so the text box waits for a tap.
    if (!list.length) setTimeout(() => { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {} }, 80);
};
window.quickEditComment = async function(id, partnerKey) {
    const place = await db.places.get(id);
    if (!place) return;
    const partnerName = partnerKey === "A" ? partnerAName : partnerBName;
    const fieldKey = partnerKey === "A" ? "commentA" : "commentB";
    const [catEmoji, tint] = placeCategoryLook(applyCategoryOverride(place.name, place.notes, place.category));
    openCommentSheet({
        title: place.name || "",
        meta: [shortPlaceDate(place.createdAt || place.date, place.endDate), placeRegion(place.notes)].filter(Boolean).join(" · "),
        label: `💬 ${partnerName} 한마디`,
        thumb: (Array.isArray(place.photos) && place.photos[0]) || place.photo || "",
        icon: catEmoji, tint,
        value: place[fieldKey] || "",
        front: emojiCommentFront(place),
        onSave: async val => {
            await db.places.update(id, { [fieldKey]: val });
            showToast(`[${partnerName}] 코멘트가 저장되었습니다! 💖`, "success");
            await renderPlacesList();
            triggerSyncUpload(id, [fieldKey]);
        }
    });
};
window.closeCommentSheet = function() {
    document.getElementById("modal-comment-sheet")?.classList.remove("active");
    document.getElementById("cs-text")?.blur();
    commentSheet = null;
};
window.saveCommentSheet = async function() {
    const s = commentSheet;
    if (!s) return;
    // Comments show as one line everywhere, so line breaks become spaces.
    const val = document.getElementById("cs-text").value.replace(/\s*\n\s*/g, " ").trim();
    closeCommentSheet();
    if (val === s.before.trim() || typeof s.onSave !== "function") return;
    await s.onSave(val);
};
document.addEventListener("keydown", e => {
    if (e.target && e.target.id === "cs-text" && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        saveCommentSheet();
    }
});

async function handleEditPlaceSubmit(e) {
    e.preventDefault();
    const id = parseInt(document.getElementById("edit-place-id").value);
    const name = document.getElementById("edit-place-name").value.trim();
    
    const catSelect = document.getElementById("edit-place-category").value;
    const catCustom = document.getElementById("edit-place-custom-category").value.trim();
    const category = (catSelect === "custom" && catCustom) ? catCustom : catSelect;

    const addressVal = document.getElementById("edit-place-address").value.trim();
    
    const commentAEl = document.getElementById("edit-place-comment-a");
    const commentBEl = document.getElementById("edit-place-comment-b");

    const place = await db.places.get(id);
    if (!place) return;

    // "날짜 미정"이면 null로 확실히 지운다.
    // 예전엔 기존 createdAt으로 되돌아가서 "미정"으로 바꿀 수가 없었다.
    const updatedDate = readDateFieldValue("edit");
    const updatedEndDate = readEndDateFieldValue("edit");

    if (!isValidDateRange(updatedDate, updatedEndDate)) {
        showToast("종료일은 시작일보다 빠를 수 없습니다.", "danger");
        return;
    }

    // Only the fields this edit actually CHANGES are written, locally and (via triggerSyncUpload's field
    // list) to the cloud. The form used to submit every field it showed, so saving after, say, adding
    // photos re-sent the date and both comments too — and whenever this device's copy of those was blank
    // or stale, that silently erased them for both people. "Unchanged" is judged against what the form
    // showed: the address with its "- AURA ..." tag stripped, dates by calendar day.
    const cleanedOldNotes = (place.notes || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
    const newCommentA = commentAEl ? commentAEl.value.trim() : (place.commentA || "");
    const newCommentB = commentBEl ? commentBEl.value.trim() : (place.commentB || "");
    const oldStart = place.createdAt || place.date;
    const normEnd = (start, end) => { const e = toLocalDateKey(end); return e && e !== toLocalDateKey(start) ? e : ""; };
    const dateChanged = toLocalDateKey(updatedDate) !== toLocalDateKey(oldStart)
        || normEnd(updatedDate, updatedEndDate) !== normEnd(oldStart, place.endDate);

    const oldName = place.name;
    const nameChanged = placeNameKey(name) !== placeNameKey(oldName);

    const textChanges = {};
    if (name !== place.name) textChanges.name = name;
    if (category !== place.category) textChanges.category = category;
    if (addressVal !== cleanedOldNotes) textChanges.notes = addressVal;
    if (dateChanged) {
        textChanges.createdAt = updatedDate;
        // 기간(여러 날짜) 체크를 해제하면 null로 확실히 지워서 다시 당일 하루로 되돌린다.
        textChanges.endDate = updatedEndDate;
    }
    if (newCommentA !== (place.commentA || "")) textChanges.commentA = newCommentA;
    if (newCommentB !== (place.commentB || "")) textChanges.commentB = newCommentB;
    let updatePayload = { ...textChanges };

    // Photos are read here but NOT uploaded yet — uploadPhotoToCloud(id, ...) re-reads
    // db.places.get(id) to derive the cloud key from the place's CURRENT name, so calling it before
    // the rename below is applied to Dexie would upload under the stale pre-rename name. Uploaded
    // after db.places.update() instead (see below), once "id" actually resolves to the new name.
    //
    // Photos are only touched when this edit actually changes them (a photo added/removed) or the
    // place is being renamed (its photos have to move to the new name's cloud key). A comment/date
    // edit used to recompress and re-upload every photo anyway — wasteful, and since an upload REPLACES
    // the cloud's whole photo list, it was also a way to overwrite photos this device hadn't finished
    // downloading with whatever partial list it happened to hold.
    let photosBase64 = null;
    if (place.isVisited === 1) {
        const editPhotoImgs = Array.from(document.querySelectorAll("#edit-place-photo-preview img"));
        const localList = place.photos || (place.photo ? [place.photo] : []);
        const photosChanged = editPhotoImgs.length !== localList.length || editPhotoImgs.some((img, i) => img.src !== localList[i]);
        if (editPhotoImgs.length > 0 && (photosChanged || nameChanged)) {
            // Never replace the cloud's photo list from a list this device doesn't know to be current.
            if (syncRoomId) {
                const problem = await photoBaselineProblem(place);
                if (problem) {
                    showToast(problem, "danger");
                    kickPhotoResync();
                    return;
                }
            }
            if (photosChanged) {
                photosBase64 = [];
                for (let i = 0; i < editPhotoImgs.length; i++) {
                    const compressed = await compressBase64Image(editPhotoImgs[i].src);
                    if (compressed) photosBase64.push(compressed);
                }
                if (photosBase64.length > 0) {
                    updatePayload.photo = photosBase64[0];
                    updatePayload.photos = photosBase64;
                }
            } else {
                photosBase64 = localList.slice();
            }
        }
    }


    if (Object.keys(updatePayload).length === 0 && !photosBase64) {
        showToast("변경된 내용이 없어요.", "info");
        closeEditPlaceModal();
        return;
    }

    try {
        await db.places.update(id, updatePayload);
        showToast(`'${name}' 수정사항이 반영되었습니다! 💖`, "success");
        closeEditPlaceModal();
        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();
        // A rename writes the whole record under the new key; otherwise only the text fields that
        // changed go up (and nothing at all if only photos changed — they have their own upload).
        const textKeys = Object.keys(textChanges);
        if (nameChanged) triggerSyncUpload(id);
        else if (textKeys.length > 0) triggerSyncUpload(id, textKeys);

        if (syncRoomId && photosBase64 && photosBase64.length > 0) {
            await uploadPhotoToCloud(id, photosBase64);
        }
        if (nameChanged) {
            // Moves the photo data to the new name's cloud key (it's always re-read from the
            // current local photos above, whether or not this edit touched them, so it's already
            // correct here) and tombstones the old place/photo nodes so devices that already
            // downloaded the pre-rename place get told to hide it — see deleteOrphanedPlaceCloudNode.
            deleteOrphanedPlaceCloudNode(oldName);
        }
    } catch(err) {
        showToast("수정 실패: " + err.message, "danger");
    }
}

// Robust Date Parser for Descending Date Sorting across all string/timestamp formats
function parseAnyDate(val) {
    if (!val) return 0;
    if (typeof val === 'number') return val;
    
    const s = String(val).trim();
    if (!s) return 0;

    // Handle YYYY. MM. DD or YYYY.MM.DD or YYYY-MM-DD
    let normalized = s.replace(/\./g, '-').replace(/\s+/g, '');
    let parsed = Date.parse(normalized);
    if (!isNaN(parsed)) return parsed;

    // Direct ISO parse
    parsed = Date.parse(s);
    if (!isNaN(parsed)) return parsed;

    // Regex extraction YYYY-MM-DD
    const match = s.match(/(\d{4})[-.\s]+(\d{1,2})[-.\s]+(\d{1,2})/);
    if (match) {
        return new Date(parseInt(match[1]), parseInt(match[2]) - 1, parseInt(match[3])).getTime();
    }
    
    return 0;
}

// ── 날짜 유틸 (모두 로컬 타임존 기준) ──
// toISOString()은 UTC로 변환하므로 KST(+9)에서 로컬 자정이 전날로 밀린다.
// 아래 함수들은 그 문제를 피하기 위해 항상 로컬 시각 기준으로 처리한다.

// 저장된 값 → "YYYY-MM-DD" (달력 매칭 / input[type=date] 용). 날짜 없으면 "" (= 미정)
function toLocalDateKey(val) {
    const ms = parseAnyDate(val);
    if (ms <= 0) return "";
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// "YYYY-MM-DD" (input[type=date] 값) → 저장용 ISO 문자열. 빈 값이면 null (= 미정)
function dateInputToStored(dateVal) {
    if (!dateVal) return null;
    const [y, m, d] = String(dateVal).split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

// 저장된 값 → 화면 표시용 문자열. 날짜 없으면 "" (= 미정)
function formatDisplayDate(val) {
    const ms = parseAnyDate(val);
    if (ms <= 0) return "";
    return new Date(ms).toLocaleDateString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit" });
}

// 오늘 자정(로컬)의 timestamp
function todayStartMs() {
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    return t.getTime();
}

// 📅 "날짜 미정" 체크박스 (추가/수정 모달 공용)
// index.html에 체크박스는 있었지만 이 함수가 정의돼 있지 않아 클릭해도 아무 동작도 하지 않았다.
// mode: "add" | "edit"
window.toggleUndatedDate = function(mode) {
    const checkbox = document.getElementById(`${mode}-place-undated`);
    const dateInput = document.getElementById(`${mode}-place-date`);
    if (!checkbox || !dateInput) return;

    // 체크박스 없이 시작~종료 두 칸을 항상 보여주는 모달(위시리스트 담기)에서는 "미정"일 때
    // 종료칸도 함께 비활성화한다 — 시작일이 없는데 종료일만 활성 상태로 남는 건 앞뒤가 안 맞는다.
    const rangeCheckbox = document.getElementById(`${mode}-place-range`);
    const endInput = !rangeCheckbox ? document.getElementById(`${mode}-place-end-date`) : null;

    if (checkbox.checked) {
        // 되돌릴 때 쓰려고 기존 값 보관
        if (dateInput.value) dateInput.dataset.prevValue = dateInput.value;
        dateInput.value = "";
        dateInput.disabled = true;   // disabled면 required 검증도 건너뛴다
        dateInput.style.opacity = "0.45";
        if (endInput) {
            // 종료칸도 함께 비워서 "미정"인데 뒷칸만 예전 날짜가 남아있는 것처럼 보이지 않게 한다.
            // 되돌릴 때 쓰려고 값과 "직접 수정했었는지" 상태를 함께 보관.
            if (endInput.value) endInput.dataset.prevValue = endInput.value;
            endInput.dataset.prevUserEdited = endInput.dataset.userEdited === "1" ? "1" : "0";
            endInput.value = "";
            endInput.disabled = true;
            endInput.style.opacity = "0.45";
        }
    } else {
        dateInput.disabled = false;
        dateInput.style.opacity = "";
        if (!dateInput.value) {
            dateInput.value = dateInput.dataset.prevValue || toLocalDateKey(Date.now());
        }
        if (endInput) {
            endInput.disabled = false;
            endInput.style.opacity = "";
            if (endInput.dataset.prevUserEdited === "1") {
                endInput.dataset.userEdited = "1";
                endInput.value = endInput.dataset.prevValue || dateInput.value || "";
            } else {
                delete endInput.dataset.userEdited;
                endInput.value = dateInput.value || "";
            }
        }
    }
};

// 모달의 날짜 입력 + 미정 체크박스를 저장된 값에 맞춰 세팅
function applyDateFieldState(mode, storedValue, storedEndValue) {
    const dateKey = toLocalDateKey(storedValue);
    const checkbox = document.getElementById(`${mode}-place-undated`);
    const dateInput = document.getElementById(`${mode}-place-date`);
    if (dateInput) dateInput.value = dateKey;
    if (checkbox) checkbox.checked = !dateKey;
    window.toggleUndatedDate(mode);

    // 종료일이 시작일과 다르게 저장돼 있을 때만 "기간" 모드로 되돌린다 — 그 외엔 항상 당일(디폴트).
    const endKey = toLocalDateKey(storedEndValue);
    const rangeCheckbox = document.getElementById(`${mode}-place-range`);
    const endInput = document.getElementById(`${mode}-place-end-date`);
    const hasRange = !!(endKey && endKey !== dateKey);

    if (rangeCheckbox) {
        // "여러 날짜(기간)로 등록" 체크박스가 있는 모달(추가/수정) — 기존 방식 그대로.
        rangeCheckbox.checked = hasRange;
        if (endInput) endInput.value = hasRange ? endKey : "";
        window.toggleDateRange(mode);
    } else if (endInput) {
        // 체크박스 없이 시작~종료 두 칸을 항상 보여주는 모달(위시리스트 담기) — 종료칸은 기본적으로
        // 시작칸과 동기화돼 있다가, 사용자가 직접 종료칸을 건드리면(handleDateRangeEndInput) 그때부터만
        // "기간"으로 갈라진다. 여기서 이미 저장된 기간을 불러올 때도 그 갈라진 상태를 표시해야 하므로
        // dataset.userEdited를 함께 맞춰준다.
        endInput.min = dateKey || "";
        endInput.value = hasRange ? endKey : (dateKey || "");
        if (hasRange) {
            endInput.dataset.userEdited = "1";
        } else {
            delete endInput.dataset.userEdited;
        }
    }
}

// 모달에서 저장할 날짜 값을 읽는다. "미정"이면 null
function readDateFieldValue(mode) {
    const checkbox = document.getElementById(`${mode}-place-undated`);
    if (checkbox && checkbox.checked) return null;
    const dateInput = document.getElementById(`${mode}-place-date`);
    return dateInputToStored(dateInput ? dateInput.value : "");
}

// 🗓️ "여러 날짜(기간)로 등록" 체크박스 (추가/수정/지도검색 담기 모달 공용)
window.toggleDateRange = function(mode) {
    const checkbox = document.getElementById(`${mode}-place-range`);
    const endInput = document.getElementById(`${mode}-place-end-date`);
    const startInput = document.getElementById(`${mode}-place-date`);
    if (!checkbox || !endInput) return;

    if (checkbox.checked) {
        endInput.style.display = "";
        endInput.min = startInput ? startInput.value : "";
        if (!endInput.value || (startInput && startInput.value && endInput.value < startInput.value)) {
            endInput.value = startInput ? startInput.value : "";
        }
    } else {
        endInput.style.display = "none";
        endInput.value = "";
    }
};

// 시작일이 바뀌면 종료일의 최솟값도 함께 밀어준다 (종료일이 시작일보다 빨라지는 것을 UI에서부터 방지)
window.syncDateRangeMinFromStart = function(mode) {
    const startInput = document.getElementById(`${mode}-place-date`);
    const endInput = document.getElementById(`${mode}-place-end-date`);
    if (!startInput || !endInput) return;
    endInput.min = startInput.value || "";
    if (endInput.value && startInput.value && endInput.value < startInput.value) {
        endInput.value = startInput.value;
    }
};

// 체크박스 없이 시작~종료 두 칸을 항상 보여주는 모달(위시리스트 담기) 전용.
// 종료칸을 사용자가 아직 직접 건드리지 않았다면(dataset.userEdited 없음) 시작칸과 계속 동기화된
// "당일" 상태를 유지한다. 이미 사용자가 종료칸을 따로 지정했다면(handleDateRangeEndInput) 더는
// 건드리지 않고, 종료일이 새 시작일보다 빨라지는 경우에만 시작일까지 끌어올린다.
window.handleDateRangeStartInput = function(mode) {
    const startInput = document.getElementById(`${mode}-place-date`);
    const endInput = document.getElementById(`${mode}-place-end-date`);
    if (!startInput || !endInput) return;
    endInput.min = startInput.value || "";
    if (endInput.dataset.userEdited !== "1") {
        endInput.value = startInput.value || "";
    } else if (endInput.value && startInput.value && endInput.value < startInput.value) {
        endInput.value = startInput.value;
    }
};

// 종료칸을 사용자가 직접 수정한 순간 — 이제부터는 시작칸이 바뀌어도 더 이상 따라가지 않고
// "여러 날짜(기간)"로 취급된다 (읽기는 readEndDateFieldValue에서 시작일과 다른지로 판단).
window.handleDateRangeEndInput = function(mode) {
    const endInput = document.getElementById(`${mode}-place-end-date`);
    if (!endInput) return;
    endInput.dataset.userEdited = "1";
};

// 모달에서 저장할 종료일 값을 읽는다. "미정"이면 null.
// 체크박스가 있는 모달(추가/수정)은 체크 안 하면 항상 null(당일).
// 체크박스 없는 모달(위시리스트 담기)은 종료일이 시작일과 실제로 다를 때만 "기간"으로 저장한다.
function readEndDateFieldValue(mode) {
    const undatedCheckbox = document.getElementById(`${mode}-place-undated`);
    if (undatedCheckbox && undatedCheckbox.checked) return null;
    const endInput = document.getElementById(`${mode}-place-end-date`);
    if (!endInput) return null;

    const rangeCheckbox = document.getElementById(`${mode}-place-range`);
    if (rangeCheckbox) {
        if (!rangeCheckbox.checked) return null;
        return dateInputToStored(endInput.value);
    }

    const endVal = dateInputToStored(endInput.value);
    if (!endVal) return null;
    const startVal = readDateFieldValue(mode);
    const endKey = toLocalDateKey(endVal);
    const startKey = toLocalDateKey(startVal);
    if (!endKey || !startKey || endKey === startKey) return null;
    return endVal;
}

// 종료일이 시작일보다 빠르면 false (저장을 막고 안내해야 함)
function isValidDateRange(startVal, endVal) {
    if (!endVal) return true;
    const startKey = toLocalDateKey(startVal);
    const endKey = toLocalDateKey(endVal);
    if (!startKey || !endKey) return true;
    return endKey >= startKey;
}

// 저장된 시작/종료일 → 화면 표시용 문자열. 기간이면 "YYYY. MM. DD ~ YYYY. MM. DD", 아니면 단일 날짜.
function formatDisplayDateRange(startVal, endVal) {
    const startStr = formatDisplayDate(startVal);
    if (!startStr) return "";
    const startKey = toLocalDateKey(startVal);
    const endKey = toLocalDateKey(endVal);
    if (!endKey || endKey === startKey) return startStr;
    const endStr = formatDisplayDate(endVal);
    return endStr ? `${startStr} ~ ${endStr}` : startStr;
}

// 캘린더 등에서 특정 날짜(dateKey, "YYYY-MM-DD")가 이 장소의 방문 기간(시작~종료, 종료 없으면 당일)에
// 포함되는지 확인. "YYYY-MM-DD" 문자열은 사전식 비교가 곧 날짜 순 비교와 같아서 별도 파싱 없이 비교 가능.
function isDateKeyInPlaceRange(place, dateKey) {
    const startMs = parseAnyDate(place.createdAt || place.date);
    if (startMs <= 0) return false;
    const startKey = toLocalDateKey(startMs);
    const endKey = toLocalDateKey(place.endDate) || startKey;
    return dateKey >= startKey && dateKey <= endKey;
}

// Switch to Dashboard and pan/zoom Naver Love Map to place coordinates
window.viewPlaceOnLoveMap = function(lat, lng, encodedName) {
    const name = decodeURIComponent(encodedName);
    
    // 1. Switch to Dashboard tab
    switchTab("dashboard");
    
    // 2. Smoothly scroll to the map container
    const mapEl = document.getElementById("map");
    if (mapEl) {
        mapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    // 3. Center map & trigger popup
    setTimeout(() => {
        if (isNaverMapActive && map) {
            const pos = new naver.maps.LatLng(lat, lng);
            map.setCenter(pos);
            map.setZoom(16);
            
            // Search for marker at coordinates
            if (Array.isArray(naverMarkers)) {
                const targetMarker = naverMarkers.find(m => {
                    const p = m.getPosition();
                    return Math.abs(p.lat() - lat) < 0.0005 && Math.abs(p.lng() - lng) < 0.0005;
                });
                if (targetMarker) {
                    naver.maps.Event.trigger(targetMarker, "click");
                }
            }
        } else if (map) {
            map.setView([lat, lng], 16);
        }
        showToast(`'${name}' 위치로 러브 맵이 이동했습니다! 📍`, "success");
    }, 300);
};

function escapeHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// A value passed as an argument inside an inline onclick="fn(...)" attribute. Wrapping a name in
// '...' by hand broke every button for names with an apostrophe ("McDonald's") and let a crafted
// name run script; JSON.stringify makes it a valid JS string, escapeHtml keeps it inside the attribute.
function jsArg(value) {
    return escapeHtml(JSON.stringify(value == null ? "" : String(value)));
}

// Links saved on a place are shared with the partner's device — only http(s) may become an href,
// so a "javascript:..." URL can't run when the other person taps it.
function safeUrl(url) {
    const u = String(url || "").trim();
    return /^https?:\/\//i.test(u) ? u : "";
}

function renderCommentsBlock(place) {
    const textA = place.commentA ? escapeHtml(place.commentA) : '<span style="color:var(--color-text-low); font-style:italic;">코멘트 작성하기 ✏️</span>';
    const textB = place.commentB ? escapeHtml(place.commentB) : '<span style="color:var(--color-text-low); font-style:italic;">코멘트 작성하기 ✏️</span>';

    return `
        <div class="place-comments-box" style="font-size:0.78rem; background:rgba(255,255,255,0.75); padding:0.5rem 0.65rem; border-radius:10px; border:1px dashed rgba(255,101,132,0.25); display:flex; flex-direction:column; gap:0.35rem;">
            <div style="display:flex; align-items:flex-start; gap:6px; cursor:pointer;" onclick="quickEditComment(${place.id}, 'A')" title="${escapeHtml(partnerAName)} 코멘트 작성/수정 (클릭)">
                <span style="font-weight:700; color:var(--color-primary); background:rgba(255,101,132,0.12); padding:2px 7px; border-radius:6px; font-size:0.7rem; flex-shrink:0; margin-top:1px;">💬 ${escapeHtml(partnerAName)}</span>
                <div style="flex-grow:1; min-width:0; white-space:pre-wrap; word-break:break-word; line-height:1.4;">${textA}</div>
                <i data-lucide="edit-2" style="width:11px; height:11px; color:var(--color-text-low); flex-shrink:0; margin-top:2px;"></i>
            </div>
            <div style="display:flex; align-items:flex-start; gap:6px; cursor:pointer;" onclick="quickEditComment(${place.id}, 'B')" title="${escapeHtml(partnerBName)} 코멘트 작성/수정 (클릭)">
                <span style="font-weight:700; color:#FF9F1C; background:rgba(255,159,28,0.14); padding:2px 7px; border-radius:6px; font-size:0.7rem; flex-shrink:0; margin-top:1px;">💬 ${escapeHtml(partnerBName)}</span>
                <div style="flex-grow:1; min-width:0; white-space:pre-wrap; word-break:break-word; line-height:1.4;">${textB}</div>
                <i data-lucide="edit-2" style="width:11px; height:11px; color:var(--color-text-low); flex-shrink:0; margin-top:2px;"></i>
            </div>
        </div>
    `;
}

// Personal per-place category overrides: some places should always show a specific custom category
// regardless of what a search engine (Kakao/AI) classified them as — e.g. a family member's home
// showing up as "Restaurant" from POI data. Matched by a normalized (whitespace-stripped,
// lowercased) substring of the place name AND/OR its address (place.notes) — a rule with both set
// matches on either one, so any place named like the apartment complex OR located on its street
// gets caught, even under a completely different name. Add more entries here for other places.
const PLACE_CATEGORY_OVERRIDES = [
    { nameMatch: "그랜드파크2bl", addressMatch: "용성로21", category: "칼립소의 섬" }
];
function applyCategoryOverride(name, address, category) {
    const normName = (name || "").replace(/\s+/g, "").toLowerCase();
    const normAddr = (address || "").replace(/\s+/g, "").toLowerCase();
    const hit = PLACE_CATEGORY_OVERRIDES.find(o =>
        (o.nameMatch && normName.includes(o.nameMatch)) ||
        (o.addressMatch && normAddr.includes(o.addressMatch))
    );
    return hit ? hit.category : category;
}

// One-time-per-place data fix: the "석한이네" category was renamed to "칼립소의 섬" (see
// PLACE_CATEGORY_OVERRIDES above). The override function only patches what a few render call sites
// show live — several others (gallery cards, calendar day details, the AI planner save, the map
// popup summary line) read place.category directly and would keep showing the old name forever.
// Actually rewriting the stored field is what makes the rename permanent instead of a display-only
// mask. Idempotent — once every matching place is migrated there's nothing left to touch — so it's
// safe to run on every startup, same as cleanJunkData().
async function migrateRenamedCategory(oldCategory, newCategory) {
    const places = await getPlaces();
    for (const p of places) {
        if (p.category === oldCategory && p.isDeleted !== 1) {
            await db.places.update(p.id, { category: newCategory });
            if (syncRoomId) triggerSyncUpload(p.id);
        }
    }
}

// Category badges: the 6 built-in categories (Cafe/Restaurant/Bar/Park/Museum/Other) get their
// look from fixed .badge-{category} CSS classes. A custom, freely-typed category (e.g. "영화관")
// doesn't match any of those classes, so it fell back to plain unstyled text — this gives it a
// color too, picked by a stable hash of the category text (not Math.random()) so the same custom
// category always renders the same color, and from hues spaced away from the 6 built-in ones so
// it never looks like it's reusing an existing category's color.
const KNOWN_CATEGORY_KEYS = ['cafe', 'restaurant', 'bar', 'park', 'museum', 'other'];
const CUSTOM_CATEGORY_HUES = [100, 230, 270, 15, 130, 250];
function customCategoryBadgeStyle(category) {
    let hash = 0;
    for (let i = 0; i < category.length; i++) hash = (hash * 31 + category.charCodeAt(i)) >>> 0;
    const hue = CUSTOM_CATEGORY_HUES[hash % CUSTOM_CATEGORY_HUES.length];
    return `background:hsla(${hue},70%,50%,0.15); color:hsl(${hue},60%,38%); border:1px solid hsla(${hue},70%,50%,0.25);`;
}
function categoryBadgeClassAndStyle(category) {
    const cat = category || "Other";
    const key = cat.toLowerCase();
    if (KNOWN_CATEGORY_KEYS.includes(key)) {
        return { cls: `badge-${key}`, style: "" };
    }
    return { cls: "", style: customCategoryBadgeStyle(cat) };
}

// 9b. Daejeon-area Festival/Event Feed (TourAPI, shared Firebase cache — see below)
// TourAPI's own areaCode metadata is unreliable — a direct check found 43 currently-running festivals
// genuinely in 대전/세종/충남/충북 (address text confirms it) whose areacode field was simply blank,
// so filtering by ?areaCode= silently drops most real results. Matching against the addr1 text itself
// is what actually works.
// Must match the START of addr1 (the official 시/도 name is always the first token of a Korean
// address) — a plain .includes() check let "서울특별시 중구 세종대로 99" match "세종" because that's
// also a common Seoul street name (named after King Sejong), pulling in unrelated Seoul events.
const FESTIVAL_AREA_PREFIXES = ["대전광역시", "세종특별자치시", "충청남도", "충청북도", "전북특별자치도", "전라북도"];
const FESTIVAL_MAX_ITEMS = 60; // caps both TourAPI list size and the number of detail (overview) calls
const FESTIVAL_MAX_PAGES = 5; // 5 x 100 rows — comfortably covers the ~200-300 nationwide totalCount seen in testing
const TOUR_API_BASE = "https://apis.data.go.kr/B551011/KorService2";

let festivalItems = [];
let festivalVisibleCount = 20;
let festivalLoadedThisSession = false;

// Users may paste either the "Encoding" or "Decoding" key from data.go.kr's mypage — normalize to
// the raw decoded form and let encodeURIComponent() encode it exactly once. Double-encoding (pasting
// the already-%-encoded key straight into a query string another layer re-encodes) is the single most
// common cause of TourAPI's SERVICE_KEY_IS_NOT_REGISTERED_ERROR for first-time integrators.
function encodedTourApiKey() {
    let key = tourApiKey.trim();
    try {
        if (key.includes("%")) key = decodeURIComponent(key);
    } catch (e) { /* not actually percent-encoded — use as-is */ }
    return encodeURIComponent(key);
}

function toYyyymmdd(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}${m}${d}`;
}

function parseYyyymmdd(str) {
    if (!str || str.length !== 8) return null;
    return new Date(parseInt(str.slice(0, 4), 10), parseInt(str.slice(4, 6), 10) - 1, parseInt(str.slice(6, 8), 10));
}

function formatFestivalDateRange(startStr, endStr) {
    const fmt = (d) => d ? `${d.getMonth() + 1}/${d.getDate()}` : "?";
    const start = parseYyyymmdd(startStr);
    const end = parseYyyymmdd(endStr);
    const todayKey = toYyyymmdd(new Date());
    if (startStr && startStr <= todayKey) {
        return `진행중 · ~${fmt(end)}`;
    }
    return `${fmt(start)} ~ ${fmt(end)}`;
}

// TourAPI returns items.item as "" (empty string) when a call has zero results, and as a bare object
// (not wrapped in an array) when there's exactly one — both break a plain .map()/.forEach() if not
// normalized first.
function normalizeTourApiItems(items) {
    if (!items || !items.item) return [];
    return Array.isArray(items.item) ? items.item : [items.item];
}

async function tourApiFetch(path, params) {
    const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    const url = `${TOUR_API_BASE}/${path}?serviceKey=${encodedTourApiKey()}&${qs}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data?.response?.header?.resultCode !== "0000") {
        throw new Error(data?.response?.header?.resultMsg || "TourAPI 요청 실패");
    }
    return data.response.body;
}

async function fetchFestivalsFromTourAPI() {
    const today = toYyyymmdd(new Date());
    const commonParams = {
        MobileOS: "ETC", MobileApp: "AURA", _type: "json",
        numOfRows: 100, arrange: "A", eventStartDate: today
    };

    // Nationwide, unfiltered by area — see the comment above FESTIVAL_AREA_PREFIXES for why areaCode
    // can't be trusted. Paginate until a short page (fewer than numOfRows) signals the last page.
    const allItems = [];
    for (let page = 1; page <= FESTIVAL_MAX_PAGES; page++) {
        let pageItems;
        try {
            const body = await tourApiFetch("searchFestival2", { ...commonParams, pageNo: page });
            pageItems = normalizeTourApiItems(body.items);
        } catch (e) {
            console.warn(`[Festival] page ${page} 조회 실패:`, e.message);
            break;
        }
        allItems.push(...pageItems);
        if (pageItems.length < commonParams.numOfRows) break;
    }

    // "상시운영" / year-round programs (often 90+ days) would otherwise permanently camp at the top of
    // a start-date sort since their start date is always the earliest — excluding them keeps the list
    // to genuine, time-boxed festivals.
    const FESTIVAL_MAX_DURATION_DAYS = 90;
    function festivalDurationDays(item) {
        const start = parseYyyymmdd(item.eventstartdate);
        const end = parseYyyymmdd(item.eventenddate);
        if (!start || !end) return 0;
        return Math.round((end - start) / 86400000);
    }

    const merged = new Map();
    allItems
        .filter(item => FESTIVAL_AREA_PREFIXES.some(prefix => (item.addr1 || "").startsWith(prefix)))
        .filter(item => festivalDurationDays(item) <= FESTIVAL_MAX_DURATION_DAYS)
        .forEach(item => { if (!merged.has(item.contentid)) merged.set(item.contentid, item); });

    const sorted = Array.from(merged.values())
        .sort((a, b) => (a.eventstartdate || "").localeCompare(b.eventstartdate || ""))
        .slice(0, FESTIVAL_MAX_ITEMS);

    // Description text isn't in the list response — a second call per item is needed for the overview.
    const withOverview = await Promise.all(sorted.map(async (item) => {
        let overview = "";
        try {
            const body = await tourApiFetch("detailCommon2", { MobileOS: "ETC", MobileApp: "AURA", _type: "json", contentId: item.contentid });
            const detail = normalizeTourApiItems(body.items)[0];
            overview = (detail?.overview || "").replace(/<[^>]*>/g, "").trim();
        } catch (e) { /* keep going without a description rather than failing the whole item */ }

        return {
            id: item.contentid,
            title: item.title,
            startDate: item.eventstartdate,
            endDate: item.eventenddate,
            addr: [item.addr1, item.addr2].filter(Boolean).join(" "),
            lat: parseFloat(item.mapy) || null,
            lng: parseFloat(item.mapx) || null,
            overview: overview.length > 150 ? overview.slice(0, 150) + "..." : overview
        };
    }));

    return withOverview;
}

async function loadFestivalData(forceRefresh = false) {
    const listEl = document.getElementById("festival-list");
    const updatedAtEl = document.getElementById("festival-updated-at");
    if (!listEl) return;

    try {
        const cacheRes = await fetch(`${getFirebaseDbUrl()}/festival-cache/daejeon.json`);
        const cache = await cacheRes.json();
        const isStale = forceRefresh || !cache || !cache.fetchedAt ||
            toYyyymmdd(new Date(cache.fetchedAt)) !== toYyyymmdd(new Date());

        if (isStale && tourApiKey) {
            listEl.innerHTML = `<div class="card" style="text-align:center; padding:1.5rem; color:var(--color-text-med); font-size:0.85rem;">축제/행사 정보를 새로 불러오는 중이에요...</div>`;
            try {
                festivalItems = await fetchFestivalsFromTourAPI();
                await fetch(`${getFirebaseDbUrl()}/festival-cache/daejeon.json`, {
                    method: "PUT",
                    body: JSON.stringify({ fetchedAt: Date.now(), items: festivalItems })
                });
            } catch (e) {
                console.error("[Festival] TourAPI 조회 실패, 기존 캐시로 대체:", e);
                festivalItems = cache?.items || [];
            }
        } else {
            festivalItems = cache?.items || [];
        }

        festivalVisibleCount = 20;
        renderFestivalList();

        if (updatedAtEl) {
            const fetchedAt = (isStale && tourApiKey && festivalItems.length) ? Date.now() : cache?.fetchedAt;
            updatedAtEl.textContent = fetchedAt ? formatRelativeTimeAgo(fetchedAt) + " 업데이트됨" : "";
        }
    } catch (e) {
        console.error("[Festival] 로드 실패:", e);
        listEl.innerHTML = `<div class="card" style="text-align:center; padding:1.5rem; color:var(--color-text-med); font-size:0.85rem;">축제/행사 정보를 불러오지 못했어요.</div>`;
    }
}

function formatRelativeTimeAgo(ms) {
    const diffMin = Math.floor((Date.now() - ms) / 60000);
    if (diffMin < 1) return "방금";
    if (diffMin < 60) return `${diffMin}분 전`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}시간 전`;
    return `${Math.floor(diffHour / 24)}일 전`;
}

window.toggleFestivalPanel = function() {
    const body = document.getElementById("festival-panel-body");
    const chevron = document.getElementById("festival-panel-chevron");
    if (!body) return;
    const isOpen = body.style.display !== "none";
    body.style.display = isOpen ? "none" : "block";
    if (chevron) chevron.style.transform = isOpen ? "" : "rotate(180deg)";
};

function renderFestivalList() {
    const listEl = document.getElementById("festival-list");
    const loadMoreBtn = document.getElementById("festival-load-more-btn");
    const countBadge = document.getElementById("festival-count-badge");
    if (!listEl) return;

    if (countBadge) countBadge.textContent = festivalItems.length > 0 ? `${festivalItems.length}건` : "";

    if (festivalItems.length === 0) {
        listEl.innerHTML = tourApiKey
            ? `<div class="card" style="text-align:center; padding:1.5rem; color:var(--color-text-med); font-size:0.85rem;">현재 등록된 축제/행사 정보가 없어요.</div>`
            : `<div class="card" style="text-align:center; padding:1.5rem; color:var(--color-text-med); font-size:0.85rem;">설정 탭에서 <strong>문화축제 정보 API Key</strong>를 등록해주세요 🌸</div>`;
        if (loadMoreBtn) loadMoreBtn.style.display = "none";
        return;
    }

    const badge = categoryBadgeClassAndStyle("축제·행사");
    // festivalItems is already sorted by startDate ascending in fetchFestivalsFromTourAPI, so the
    // nearest-in-time event (an ongoing one, or else the soonest upcoming one) is always first here.
    const visible = festivalItems.slice(0, festivalVisibleCount);

    listEl.innerHTML = visible.map(ev => `
        <div class="place-card">
            <div class="place-card-header">
                <span class="place-category-badge ${badge.cls}" style="${badge.style}">축제·행사</span>
                <span style="font-size:0.75rem; font-weight:700; color:var(--color-primary);">${formatFestivalDateRange(ev.startDate, ev.endDate)}</span>
            </div>
            <h4 class="place-title" style="font-size:1.05rem;">${escapeHtml(ev.title)}</h4>
            <div class="place-meta-item" style="justify-content:space-between; gap:6px;">
                <span style="display:flex; align-items:center; gap:0.5rem; min-width:0;">
                    <i data-lucide="map-pin" style="flex-shrink:0;"></i><span>${escapeHtml(ev.addr) || "위치 정보 없음"}</span>
                </span>
                ${(ev.lat && ev.lng) ? `
                <button type="button" class="btn btn-outline" style="flex-shrink:0; padding:0.15rem 0.5rem; font-size:0.68rem; height:22px; border-radius:8px;" onclick="viewFestivalOnMap(${jsArg(ev.id)})">
                    지도에서 보기
                </button>` : ""}
            </div>
            ${ev.overview ? `
            <button type="button" class="festival-desc-toggle" onclick="toggleFestivalDesc(this)" style="all:unset; cursor:pointer; display:flex; align-items:center; gap:4px; font-size:0.78rem; color:var(--color-text-med);">
                <i data-lucide="chevron-right" style="width:14px;height:14px; transition:transform 0.2s;"></i><span>설명 보기</span>
            </button>
            <p class="place-notes" style="display:none;">${escapeHtml(ev.overview)}</p>` : ""}
            <div class="place-actions" style="flex-wrap:nowrap;">
                <button class="btn btn-outline" style="flex:1; justify-content:center; padding:0.45rem 0.4rem; font-size:0.78rem; white-space:nowrap; gap:4px;" onclick="askAIAboutFestival(${jsArg(ev.id)})">
                    <i data-lucide="sparkles" style="width:14px;height:14px; flex-shrink:0;"></i>AI에게 물어보기
                </button>
                <button class="btn btn-outline" style="flex:1; justify-content:center; padding:0.45rem 0.4rem; font-size:0.78rem; white-space:nowrap; gap:4px;" onclick="addFestivalToWishlist(${jsArg(ev.id)})">
                    <i data-lucide="heart-plus" style="width:14px;height:14px; flex-shrink:0;"></i>위시리스트 담기
                </button>
            </div>
        </div>
    `).join("");

    if (loadMoreBtn) loadMoreBtn.style.display = festivalVisibleCount < festivalItems.length ? "inline-flex" : "none";
    if (window.lucide) lucide.createIcons();
}

window.toggleFestivalDesc = function(btnEl) {
    const notesEl = btnEl.nextElementSibling;
    const icon = btnEl.querySelector("i, svg"); // lucide.createIcons() replaces <i> with an inline <svg>
    const label = btnEl.querySelector("span");
    const isOpen = notesEl.style.display !== "none";
    notesEl.style.display = isOpen ? "none" : "block";
    if (label) label.textContent = isOpen ? "설명 보기" : "설명 접기";
    if (icon) icon.style.transform = isOpen ? "" : "rotate(90deg)";
};

window.showMoreFestivals = function() {
    festivalVisibleCount += 20;
    renderFestivalList();
};

window.askAIAboutFestival = function(id) {
    const ev = festivalItems.find(f => String(f.id) === String(id));
    if (!ev) return;

    const body = document.getElementById("festival-panel-body");
    const chevron = document.getElementById("festival-panel-chevron");
    if (body) body.style.display = "none";
    if (chevron) chevron.style.transform = "";

    if (typeof coursePlanFromFestival === "function") coursePlanFromFestival(ev); // course.js
};

window.addFestivalToWishlist = async function(id) {
    const ev = festivalItems.find(f => String(f.id) === String(id));
    if (!ev) return;

    const startDate = parseYyyymmdd(ev.startDate) || new Date();
    // TourAPI 축제는 기간이 있는 행사가 많으므로, 있으면 그대로 방문 기간(종료일)에 반영한다.
    const festivalEndDate = parseYyyymmdd(ev.endDate);
    const existing = await db.places.where("name").equalsIgnoreCase(ev.title)
        .and(p => p.isDeleted !== 1 && p.isVisited !== -1 && toLocalDateKey(p.createdAt || p.date) === toLocalDateKey(startDate))
        .first();
    if (existing) {
        showToast(`'${ev.title}'은(는) 이미 위시리스트에 있어요! 💖`, "info");
        return;
    }

    const mapUrl = `https://map.naver.com/v5/search/${encodeURIComponent(ev.title)}?c=${ev.lat || defaultMapCoords[0]},${ev.lng || defaultMapCoords[1]},15,0,0,0,dh`;
    // notes is what wishlist/visited cards render as "주소" everywhere else in the app (see
    // cleanAddress in renderPlacesList) — it must hold only the address, not the festival description.
    const notes = ev.addr || "";

    const newPlaceId = await db.places.add({
        name: ev.title,
        category: "축제·행사",
        url: mapUrl,
        lat: ev.lat || defaultMapCoords[0],
        lng: ev.lng || defaultMapCoords[1],
        priority: "medium",
        notes: notes,
        isVisited: 0,
        review: "",
        peopleCount: 2,
        photo: "",
        createdAt: startDate,
        endDate: (festivalEndDate && festivalEndDate.getTime() !== startDate.getTime()) ? festivalEndDate.toISOString() : null
    });

    showToast(`'${ev.title}'을 데이트 위시리스트에 담았습니다! 💖`, "success");
    await updateDashboardStats();
    await renderPlacesList();
    updateMapMarkers();
    triggerSyncUpload(newPlaceId);
};

// Separate from naverMarkers[]/leafletMarkersGroup (which only ever reflect db.places) so a festival
// pin isn't wiped by the next updateMapMarkers() refresh, and so clicking a second festival replaces
// the first pin instead of stacking markers that were never saved anywhere.
let festivalTempMarker = null;

window.viewFestivalOnMap = function(id) {
    const ev = festivalItems.find(f => String(f.id) === String(id));
    if (!ev || !ev.lat || !ev.lng) return;

    switchTab("dashboard");
    const mapEl = document.getElementById("map");
    if (mapEl) mapEl.scrollIntoView({ behavior: "smooth", block: "center" });

    const backBtn = document.getElementById("btn-back-to-ai-planner");
    if (backBtn) backBtn.classList.remove("hidden");

    setTimeout(() => {
        if (festivalTempMarker) {
            if (festivalTempMarker.setMap) festivalTempMarker.setMap(null);
            else festivalTempMarker.remove();
            festivalTempMarker = null;
        }

        const popupHtml = `
            <div style="padding:10px; font-family:var(--font-body); min-width:160px; max-width:220px; background:white; border-radius:12px; border:1px solid rgba(255,112,150,0.15);">
                <strong style="font-size:0.9rem; color:var(--color-text-high);">${escapeHtml(ev.title)}</strong>
                <div style="font-size:0.7rem; color:var(--color-primary); margin-top:2px;">축제·행사</div>
                <p style="font-size:0.75rem; color:var(--color-text-med); margin:4px 0 0 0;">${escapeHtml(ev.addr)}</p>
            </div>
        `;

        if (isNaverMapActive && map) {
            const pos = new naver.maps.LatLng(ev.lat, ev.lng);
            const marker = new naver.maps.Marker({
                position: pos,
                map: map,
                icon: {
                    content: `<div style="background-color:#B5179E; width:16px; height:16px; border-radius:50%; border:2px solid white; box-shadow:0 2px 8px rgba(181,23,158,0.45); transform:translate(-8px, -8px);"></div>`,
                    anchor: new naver.maps.Point(8, 8)
                }
            });
            const infowindow = new naver.maps.InfoWindow({
                content: popupHtml,
                borderWidth: 0,
                backgroundColor: "transparent",
                pixelOffset: new naver.maps.Point(0, -8)
            });
            if (activeInfoWindow) activeInfoWindow.close();
            infowindow.open(map, marker);
            activeInfoWindow = infowindow;
            map.setCenter(pos);
            map.setZoom(16);
            festivalTempMarker = marker;
        } else if (map) {
            const customIcon = L.divIcon({
                className: 'custom-map-marker',
                html: `<div style="background-color:#B5179E; width:14px; height:14px; border-radius:50%; border:2px solid white; box-shadow:0 0 8px rgba(181,23,158,0.45);"></div>`,
                iconSize: [14, 14],
                iconAnchor: [7, 7]
            });
            const marker = L.marker([ev.lat, ev.lng], { icon: customIcon }).addTo(map).bindPopup(popupHtml).openPopup();
            map.setView([ev.lat, ev.lng], 16);
            festivalTempMarker = marker;
        }

        showToast(`'${ev.title}' 위치로 러브 맵이 이동했습니다! 📍`, "success");
    }, 300);
};

// 10. Places Render List
// ── Wishlist rows (v438) ────────────────────────────────────────────────────────────────────────
const PLACE_CATEGORY_LOOK = {
    cafe: ["☕", "#FBEAF0", "카페"], restaurant: ["🍽", "#FAEEDA", "맛집"], bar: ["🍷", "#F6E6F1", "술집"],
    park: ["🌿", "#EAF3DE", "산책"], museum: ["🎨", "#EEEDFE", "전시"], other: ["📍", "#E6F1FB", ""]
};
function placeCategoryLook(category) {
    return PLACE_CATEGORY_LOOK[String(category || "other").toLowerCase()] || ["💗", "#FBEAF0", String(category || "")];
}
// Love-map pin popup text: Korean category label and the address without its "- AURA …" tag
// (the popups used to show "Restaurant" and the raw notes).
function mapPinPopupText(place) {
    const [emoji, , label] = placeCategoryLook(place.category);
    const address = (place.notes || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
    return { category: `${emoji} ${label || "기타"}`, address };
}
// The pin popup body with actions (v450): photos for a visited place, a jump to its card, and Kakao
// directions. Shared by the Naver InfoWindow and the Leaflet popup.
function mapPinPopupActionsHtml(place) {
    const isVisited = place.isVisited === 1 || place.isVisited === true || place.isVisited === "1" || place.isVisited === "true";
    const photoCount = (place.photos || (place.photo ? [place.photo] : [])).length;
    const btn = "flex:1 1 auto; border:0; border-radius:999px; padding:6px 8px; font-size:0.72rem; font-weight:700; cursor:pointer; text-decoration:none; text-align:center; white-space:nowrap; font-family:inherit;";
    const soft = `${btn} background:#FBEAF0; color:var(--color-primary);`;
    const parts = [];
    if (isVisited && photoCount) {
        parts.push(`<button type="button" style="${soft}" onclick="openPlaceFromMap(${place.id}, 'photos')">📷 사진 ${photoCount}</button>`);
    }
    parts.push(`<button type="button" style="${soft}" onclick="openPlaceFromMap(${place.id}, 'card')">${isVisited ? "💗 추억 카드" : "📝 카드 보기"}</button>`);
    const directions = `https://map.kakao.com/link/to/${encodeURIComponent(String(place.name || "목적지").replace(/,/g, " "))},${place.lat},${place.lng}`;
    parts.push(`<a href="${escapeHtml(directions)}" target="_blank" rel="noopener" style="${btn} background:var(--color-primary); color:#fff;">🧭 길찾기</a>`);
    return `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:8px;">${parts.join("")}</div>`;
}
// Pin popup → the place's photos, or its card on the wishlist / visited tab.
window.openPlaceFromMap = async function(id, what) {
    const place = await db.places.get(Number(id));
    if (!place) { showToast("장소를 찾지 못했어요", "error"); return; }
    if (activeInfoWindow) { activeInfoWindow.close(); activeInfoWindow = null; }
    if (map && !isNaverMapActive && typeof map.closePopup === "function") map.closePopup();
    if (what === "photos") { openGallerySliderModal(place.id, 0); return; }
    const isVisited = place.isVisited === 1 || place.isVisited === true || place.isVisited === "1" || place.isVisited === "true";
    switchTab(isVisited ? "visited" : "wishlist");
    // Clear a search filter that would hide the card.
    const search = document.getElementById(isVisited ? "visited-search-input" : "wishlist-search-input");
    if (search && search.value) { search.value = ""; await renderPlacesList(); }
    if (!isVisited) {
        wishOpenRows.add(place.id);
        const row = document.getElementById(`wl-${place.id}`);
        if (row) row.classList.add("is-open");
    }
    setTimeout(() => {
        const el = document.getElementById(isVisited ? `vs-${place.id}` : `wl-${place.id}`);
        if (!el) return;
        el.scrollIntoView({ block: "center" }); // instant: a smooth scroll can stall while photos lazy-load
        el.classList.remove("map-jump-flash");
        void el.offsetWidth;
        el.classList.add("map-jump-flash");
    }, 120);
};
const KOR_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
function shortPlaceDate(startVal, endVal) {
    const s = parseAnyDate(startVal);
    if (!s) return "";
    const f = ms => { const d = new Date(ms); return `${d.getMonth() + 1}.${d.getDate()}`; };
    const e = parseAnyDate(endVal);
    if (e && e !== s) return `${f(s)} ~ ${f(e)}`;
    return `${f(s)} ${KOR_WEEKDAYS[new Date(s).getDay()]}`;
}
function placeRegion(address) {
    const parts = String(address || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim().split(/\s+/).filter(Boolean);
    return parts.find(p => /(구|군)$/.test(p)) || parts.find(p => /(동|읍|면)$/.test(p)) || parts[1] || parts[0] || "";
}
const wishOpenRows = new Set();
window.toggleWishRow = function(id) {
    const el = document.getElementById(`wl-${id}`);
    if (!el) return;
    if (wishOpenRows.has(id)) wishOpenRows.delete(id); else wishOpenRows.add(id);
    el.classList.toggle("is-open", wishOpenRows.has(id));
};
function wishRowHtml(place) {
    const cat = applyCategoryOverride(place.name, place.notes, place.category);
    const [emoji, bg] = placeCategoryLook(cat);
    const address = (place.notes || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
    const when = shortPlaceDate(place.createdAt || place.date, place.endDate);
    const sub = [when || "날짜 미정", placeRegion(address)].filter(Boolean).join(" · ");
    const t = parseAnyDate(place.createdAt || place.date);
    let badge = `<i data-lucide="chevron-down" class="wl-chev"></i>`;
    if (t) {
        const n = localDayDiff(new Date(), new Date(t));
        badge = n >= 0 ? `<span class="wl-dd${n <= 7 ? " is-soon" : ""}">${n === 0 ? "오늘" : `D-${n}`}</span>` : `<span class="wl-dd is-past">지남</span>`;
    }
    const url = safeUrl(place.url);
    return `<div class="wl-item${wishOpenRows.has(place.id) ? " is-open" : ""}" id="wl-${place.id}">
        <button type="button" class="wl-row" onclick="toggleWishRow(${place.id})">
            <span class="wl-em" style="background:${bg}">${emoji}</span>
            <span class="wl-t"><b>${escapeHtml(place.name)}</b><small>${escapeHtml(sub)}</small></span>
            ${badge}
        </button>
        <div class="wl-detail">
            <div class="wl-addr">📍 ${escapeHtml(address) || "주소 정보 없음"}</div>
            ${renderCommentsBlock(place)}
            <div class="wl-actions">
                <button type="button" class="wl-btn" onclick="viewPlaceOnLoveMap(${place.lat || 37.5665}, ${place.lng || 126.9780}, ${jsArg(encodeURIComponent(place.name))})">🗺 지도</button>
                ${url ? `<a class="wl-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener">🔗 링크</a>` : ""}
                <button type="button" class="wl-btn" onclick="openEditPlaceModal(${place.id})">✏️ 수정</button>
                <button type="button" class="wl-btn" onclick="deletePlace(${place.id}, ${jsArg(place.name)})">🗑</button>
                <button type="button" class="wl-btn is-done" onclick="openVisitModal(${place.id}, ${jsArg(place.name)})">✓ 다녀왔어요</button>
            </div>
        </div>
    </div>`;
}
function renderWishlistHero(wishlistPlaces) {
    const hero = document.getElementById("wishlist-hero");
    if (!hero) return;
    const now = todayStartMs();
    const upcoming = wishlistPlaces.filter(p => parseAnyDate(p.createdAt || p.date) >= now)
        .sort((a, b) => parseAnyDate(a.createdAt || a.date) - parseAnyDate(b.createdAt || b.date));
    const undated = wishlistPlaces.filter(p => !parseAnyDate(p.createdAt || p.date)).length;
    let line = "날짜를 정하면 다가오는 약속으로 모여요";
    if (upcoming.length) {
        const n = localDayDiff(new Date(), new Date(parseAnyDate(upcoming[0].createdAt || upcoming[0].date)));
        line = `다음 약속은 ${n === 0 ? "오늘" : n === 1 ? "내일" : `${n}일 뒤`} · ${upcoming[0].name}`;
    }
    hero.innerHTML = `<h3>가고 싶은 곳 ${wishlistPlaces.length}곳</h3><p>${escapeHtml(line)}</p>
        <div class="th-chips"><span>약속 ${upcoming.length}</span><span>날짜 미정 ${undated}</span></div>
        <img src="images/character/sticker-1.webp" alt="">`;
}

// ── Visited cards (v438) ────────────────────────────────────────────────────────────────────────
function visitedCoverIndex(place, list) {
    return (typeof place.coverPhotoIndex === "number" && place.coverPhotoIndex >= 0 && place.coverPhotoIndex < list.length) ? place.coverPhotoIndex : 0;
}
function visitedBubbleHtml(place, who) {
    const text = who === "A" ? place.commentA : place.commentB;
    const name = who === "A" ? partnerAName : partnerBName;
    if (!text) return `<button type="button" class="vs-bub vs-bub-empty${who === "B" ? " is-b" : ""}" onclick="event.stopPropagation(); quickEditComment(${place.id}, '${who}')">＋ ${escapeHtml(name)} 한마디</button>`;
    return `<button type="button" class="vs-bub${who === "B" ? " is-b" : ""}" onclick="event.stopPropagation(); quickEditComment(${place.id}, '${who}')">${escapeHtml(name)} · ${escapeHtml(text)}</button>`;
}
function visitedCardHtml(place, big) {
    const list = place.photos || (place.photo ? [place.photo] : []);
    const cover = visitedCoverIndex(place, list);
    const cat = applyCategoryOverride(place.name, place.notes, place.category);
    const [emoji, bg, catLabel] = placeCategoryLook(cat);
    const address = (place.notes || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
    const when = shortPlaceDate(place.createdAt || place.date, place.endDate);
    const open = list.length ? `openGallerySliderModal(${place.id}, ${cover})` : `openEditPlaceModal(${place.id})`;
    // v446: the cover plus the next photo side by side; each opens the sheet at its own picture.
    const shown = list.length >= 2 ? [cover, (cover + 1) % list.length] : list.length ? [cover] : [];
    const photo = shown.length
        ? shown.map(i => `<img src="${LAZY_PIXEL}" data-vs-id="${place.id}" data-pidx="${i}" alt="" onclick="event.stopPropagation(); openGallerySliderModal(${place.id}, ${i})">`).join("")
        : `<span class="vs-noimg" style="background:${bg}">${emoji}</span>`;
    return `<div class="vs-card card${big ? " is-big" : ""}" id="vs-${place.id}" onclick="${open}">
        <div class="vs-photo${shown.length === 2 ? " is-two" : ""}">${photo}
            ${when ? `<span class="vs-date">${escapeHtml(when)}</span>` : ""}
            ${list.length ? `<span class="vs-count">📷 ${list.length}</span>` : ""}
            <button type="button" class="vs-edit" title="수정" onclick="event.stopPropagation(); openEditPlaceModal(${place.id})">✏️</button>
        </div>
        <div class="vs-body">
            <b>${escapeHtml(place.name)}</b>
            <small>${emoji} ${escapeHtml([catLabel, placeRegion(address)].filter(Boolean).join(" · ") || "위치 없음")}</small>
            ${big ? `<div class="vs-bubs">${visitedBubbleHtml(place, "A")}${visitedBubbleHtml(place, "B")}</div>` : ""}
        </div>
    </div>`;
}
function renderVisitedHero(visitedPlaces) {
    const hero = document.getElementById("visited-hero");
    if (!hero) return;
    const now = new Date();
    const thisMonth = visitedPlaces.filter(p => { const t = parseAnyDate(p.createdAt || p.date); if (!t) return false; const d = new Date(t); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); }).length;
    const photos = visitedPlaces.reduce((n, p) => n + (p.photos ? p.photos.length : (p.photo ? 1 : 0)), 0);
    hero.innerHTML = `<h3>함께 다녀온 곳 ${visitedPlaces.length}곳</h3>
        <p>${thisMonth ? `이번 달에만 ${thisMonth}곳, ` : ""}사진 ${photos.toLocaleString()}장을 남겼어요</p>
        <div class="th-chips"><span>${now.getMonth() + 1}월 ${thisMonth}곳</span><span>사진 ${photos.toLocaleString()}</span></div>
        <img src="images/character/sticker-4.webp" alt="">`;
}

async function renderPlacesList() {
    const mainContent = document.querySelector(".main-content");
    const savedScrollTop = mainContent ? mainContent.scrollTop : 0;
    const savedWindowY = window.scrollY || document.documentElement.scrollTop;

    // 1. Render Wishlist Tab
    const wishlistContainer = document.getElementById("wishlist-list-container");
    if (wishlistContainer) {
        wishlistContainer.innerHTML = "";
        const searchInput = document.getElementById("wishlist-search-input");
        const searchVal = searchInput ? searchInput.value.toLowerCase() : "";
        
        const allPlaces = await getPlaces();
        const wishlistPlaces = allPlaces.filter(p => (p.isVisited === 0 || p.isVisited === false || p.isVisited === "0" || p.isVisited === "false") && p.isDeleted !== 1 && p.isVisited !== -1);
        // 방문 예정일이 오늘과 가까운 순서로 정렬 (미정은 항상 맨 아래)
        //  1) 다가오는 날짜: 오늘에 가까운 순 (오늘 → 내일 → ...)
        //  2) 이미 지난 날짜: 그 뒤에, 최근에 지난 순
        //  3) 날짜 미정: 맨 아래 (최근 등록순)
        const nowMs = todayStartMs();
        wishlistPlaces.sort((a, b) => {
            const timeA = parseAnyDate(a.createdAt || a.date);
            const timeB = parseAnyDate(b.createdAt || b.date);
            const hasA = timeA > 0;
            const hasB = timeB > 0;

            if (!hasA && !hasB) return (b.id || 0) - (a.id || 0);
            if (!hasA) return 1;
            if (!hasB) return -1;

            const upcomingA = timeA >= nowMs;
            const upcomingB = timeB >= nowMs;
            if (upcomingA !== upcomingB) return upcomingA ? -1 : 1;

            if (timeA !== timeB) return upcomingA ? timeA - timeB : timeB - timeA;
            return (b.id || 0) - (a.id || 0);
        });

        const filteredWishlist = wishlistPlaces.filter(place => {
            return place.name.toLowerCase().includes(searchVal) || 
                   (place.notes && place.notes.toLowerCase().includes(searchVal)) ||
                   (place.commentA && place.commentA.toLowerCase().includes(searchVal)) ||
                   (place.commentB && place.commentB.toLowerCase().includes(searchVal));
        });
        
        renderWishlistHero(wishlistPlaces);
        if (filteredWishlist.length === 0) {
            wishlistContainer.innerHTML = `<div class="tab-empty">${!searchVal ? "가고 싶은 데이트 스팟을 ＋로 담아 보세요 🌸"
                : placeSearchName(searchVal).length >= 2 ? "위시리스트에는 없어요 · 아래에서 바로 담을 수 있어요 👇" : "찾는 장소가 없어요 🔍"}</div>`;
        } else {
            // v438: one-line rows grouped by date; a row opens in place for memo + actions.
            const groups = [["upcoming", "다가오는 약속"], ["undated", "언젠가 가고 싶은 곳"], ["past", "날짜가 지났어요"]];
            const byGroup = { upcoming: [], undated: [], past: [] };
            filteredWishlist.forEach(place => {
                const t = parseAnyDate(place.createdAt || place.date);
                byGroup[!t ? "undated" : (t >= nowMs || parseAnyDate(place.endDate) >= nowMs ? "upcoming" : "past")].push(place);
            });
            wishlistContainer.innerHTML = groups.filter(([k]) => byGroup[k].length).map(([k, title]) => `
                <div class="wl-sec"><span>${title}</span><b>${byGroup[k].length}</b></div>
                <div class="wl-list card">${byGroup[k].map(wishRowHtml).join("")}</div>`).join("");
        }
        if (wishHits.q) wishHitsRender();   // refresh the "담겨 있어요" tags after a save
    }

    // 2. Render Visited Tab
    const visitedContainer = document.getElementById("visited-list-container");
    if (visitedContainer) {
        visitedContainer.innerHTML = "";
        const searchInput = document.getElementById("visited-search-input");
        const searchVal = searchInput ? searchInput.value.toLowerCase() : "";
        
        const allVisitedPlaces = await getPlaces();
        const visitedPlaces = allVisitedPlaces.filter(p => (p.isVisited === 1 || p.isVisited === true || p.isVisited === "1" || p.isVisited === "true") && p.isDeleted !== 1);
        // Strict Descending Sort by visit date (createdAt/date) with ID tie-breaker for 1st, 2nd, 3rd ... Nth
        visitedPlaces.sort((a, b) => {
            const timeA = parseAnyDate(a.createdAt || a.date);
            const timeB = parseAnyDate(b.createdAt || b.date);
            if (timeB !== timeA) return timeB - timeA;
            return (b.id || 0) - (a.id || 0);
        });

        const filteredVisited = visitedPlaces.filter(place => {
            return place.name.toLowerCase().includes(searchVal) || 
                   (place.notes && place.notes.toLowerCase().includes(searchVal)) ||
                   (place.review && place.review.toLowerCase().includes(searchVal)) ||
                   (place.commentA && place.commentA.toLowerCase().includes(searchVal)) ||
                   (place.commentB && place.commentB.toLowerCase().includes(searchVal));
        });
        
        renderVisitedHero(visitedPlaces);
        if (filteredVisited.length === 0) {
            visitedContainer.innerHTML = `<div class="tab-empty">${searchVal ? "찾는 장소가 없어요 🔍" : "데이트를 다녀오면 위시리스트에서 ✓ 다녀왔어요를 눌러 주세요 💕"}</div>`;
        } else {
            // v438: photo-first cards grouped by month. v446: every card full width with both comments.
            const months = [];
            filteredVisited.forEach(place => {
                const t = parseAnyDate(place.createdAt || place.date);
                const key = t ? `${new Date(t).getFullYear()}년 ${new Date(t).getMonth() + 1}월` : "날짜 없음";
                let g = months.find(m => m.key === key);
                if (!g) months.push(g = { key, places: [] });
                g.places.push(place);
            });
            visitedContainer.innerHTML = months.map(g => `
                <div class="wl-sec"><span>${g.key}</span><b>${g.places.length}곳</b></div>
                ${g.places.map(p => visitedCardHtml(p, true)).join("")}`).join("");
            visitedContainer.querySelectorAll("img[data-vs-id]").forEach(img => {
                const place = filteredVisited.find(p => String(p.id) === img.dataset.vsId);
                const list = place && (place.photos || (place.photo ? [place.photo] : []));
                if (list && list[Number(img.dataset.pidx)]) setLazyPhoto(img, list[Number(img.dataset.pidx)]);
            });
        }
    }

    lucide.createIcons();

    // The dashboard's "우리의 러블리 메모리" widget also shows every visited place's photos, but it
    // used to render only at startup/its own upload — so a photo added, deleted, or synced in from
    // the partner's device never showed up there until a full reload. Anything that re-renders the
    // place list has (or may have) changed those photos, so refresh the widget alongside it.
    scheduleMemoryWidgetRefresh();

    // Preserve scroll position
    if (mainContent && savedScrollTop > 0) {
        mainContent.scrollTop = savedScrollTop;
    }
    if (savedWindowY > 0) {
        window.scrollTo(0, savedWindowY);
    }

    // Auto-update active tab if calendar or gallery
    if (document.getElementById("tab-calendar") && document.getElementById("tab-calendar").classList.contains("active")) {
        await renderCalendar();
    }
    if (document.getElementById("tab-gallery") && document.getElementById("tab-gallery").classList.contains("active")) {
        await renderGallery();
    }
}

async function deletePlace(id, name) {
    if (!(await showConfirmModal(`'${name}' 장소를 영구히 삭제하시겠습니까?`))) return;
    
    try {
        await markPlaceDeleted(id);
        showToast("장소가 영구 삭제되었습니다.", "success");
        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();
    } catch(err) {
        showToast("삭제 오류: " + err.message, "danger");
    }
}

// The one way a place gets deleted (card trash button and the edit screen's delete both use it).
// It only writes a local tombstone and queues its upload. The cloud photos are removed by
// savePlaceToCloud() AFTER the tombstone has landed — deleting them first meant a failed tombstone
// upload left the partner's device showing the place with its photos gone.
async function markPlaceDeleted(id) {
    const place = await db.places.get(id);
    if (!place) return null;
    await db.places.update(id, { isVisited: -1, isDeleted: 1, deletedAt: Date.now() });
    // Remember this name in session so loadFromCloud won't re-add it if the upload fails
    try {
        const _sd = JSON.parse(sessionStorage.getItem('aura_session_deleted') || '[]');
        _sd.push((place.name || '').trim().toLowerCase());
        sessionStorage.setItem('aura_session_deleted', JSON.stringify(_sd));
    } catch(_) {}
    triggerSyncUpload(id);
    return place;
}

// 11a. Couple Dates — D-day, anniversaries & birthdays
// Stored per room in the cloud (aura-rooms/{room}/dates, synced like the partner names) and cached
// per room in localStorage. Shape: { anniversary: "YYYY-MM-DD", birthdayA: { md: "MM-DD", lunar },
// birthdayB: {...} } — A/B follow partnerAName/partnerBName. Day counting follows the Korean
// convention: the day you started dating is day 1, so "100일" falls on start + 99 days.
function coupleDatesStorageKey() { return `aura_couple_dates_${syncRoomId}`; }

function normalizeCoupleDates(value) {
    const out = { anniversary: "", birthdayA: { md: "", lunar: false }, birthdayB: { md: "", lunar: false } };
    if (!value || typeof value !== "object") return out;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value.anniversary || "")) out.anniversary = value.anniversary;
    for (const k of ["birthdayA", "birthdayB"]) {
        const b = value[k];
        if (b && /^\d{2}-\d{2}$/.test(b.md || "")) out[k] = { md: b.md, lunar: b.lunar === true };
    }
    return out;
}

function loadCoupleDates() {
    try { return normalizeCoupleDates(JSON.parse(localStorage.getItem(coupleDatesStorageKey()) || "null")); }
    catch (e) { return normalizeCoupleDates(null); }
}

function storeCoupleDates(dates) {
    coupleDates = normalizeCoupleDates(dates);
    try { localStorage.setItem(coupleDatesStorageKey(), JSON.stringify(coupleDates)); } catch (e) {}
}

// Accepts "2-17", "02-17", "2/17", "0217", "2월 17일" → "02-17"; "" for empty; null when invalid.
function parseMonthDayInput(text, lunar) {
    const s = String(text || "").trim();
    if (!s) return "";
    const m = s.match(/^(\d{1,2})\D+(\d{1,2})\D*$/) || s.match(/^(\d{2})(\d{2})$/);
    if (!m) return null;
    const month = parseInt(m[1], 10), day = parseInt(m[2], 10);
    if (month < 1 || month > 12 || day < 1 || day > (lunar ? 30 : 31)) return null;
    if (!lunar && day > new Date(2024, month, 0).getDate()) return null; // 2024: leap year, so 02-29 is allowed
    return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function startOfLocalDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function parseYmdLocal(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function addLocalDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
function localDayDiff(from, to) { return Math.round((startOfLocalDay(to) - startOfLocalDay(from)) / 86400000); }

// Lunar → solar uses the browser's own Korean lunar calendar (Intl "dangi", same astronomical basis
// as KASI's 음력), falling back to "chinese" — no lookup table to maintain. null if neither exists.
let lunarDateFormatter;
function getLunarDateFormatter() {
    if (lunarDateFormatter !== undefined) return lunarDateFormatter;
    lunarDateFormatter = null;
    for (const cal of ["dangi", "chinese"]) {
        try {
            const f = new Intl.DateTimeFormat(`en-u-ca-${cal}`, { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" });
            if (f.resolvedOptions().calendar === cal) { lunarDateFormatter = f; break; }
        } catch (e) {}
    }
    return lunarDateFormatter;
}

const lunarToSolarCache = new Map();
// The solar date of lunar month/day (never a leap month) in the lunar year that starts in `lunarYear`.
// A lunar 30th that the month doesn't have that year is celebrated on the 29th.
// Korean lunar calendar 1940–2100, built in so lunar birthdays work on every phone (v428). Many phone
// browsers (Samsung Internet, some Android WebViews) ship without ICU's dangi/chinese calendars, so the
// Intl path below returned nothing there and a lunar birthday never showed on the calendar.
// One entry per lunar year from 1940: "<days from Jan 1 to lunar new year>[.<leap month>].<month bits>",
// month bits in base 36, one per month in order (leap month in its place), 1 = 30 days, 0 = 29.
// Generated from ICU's dangi calendar (Korean, KST — e.g. 2027 Seollal is Feb 7, not China's Feb 6).
const KOREAN_LUNAR_FIRST_YEAR = 1940;
const KOREAN_LUNAR_TABLE = "38.2mi 26.6.5e2 45.295 35.12l 25.4.123 43.gt 32.1t9 21.2.4yz 40.239 28.7.591 47.28a 36.28l 26.5.251 44.yj 34.gr 23.3.3mf 42.10r 30.8.46j 49.1at 38.1be 27.6.4a2 45.245 35.xi 24.4.432 43.21j 32.10n 21.3.2li 39.2ol 29.7.2mt 47.12i 36.1wt 26.5.1ul 45.xa 33.21a 22.4.571 41.2lh 30.8.59l 48.28k 37.2ne 27.6.3q2 46.1uj 35.wr 24.4.42j 43.217 32.10.4ej 50.1b9 39.1ck 28.6.4hh 48.ja 36.1uj 26.5.1tj 45.wn 34.18r 22.3.2mi 40.2w5 30.8.2p5 49.14d 38.ja 27.5.3n2 46.1ta 35.2hi 23.4.5n9 42.2mi 31.2p1 21.2.28l 39.12k 28.7.47v 48.gt 37.1t9 25.5.4yz 44.239 33.28a 22.3.4lm 40.28l 30.9.245 49.xm 38.21n 27.5.3mf 46.10r 35.239 24.4.4gl 42.1be 31.251 21.2.245 40.xi 28.6.432 47.21j 37.10n 26.5.2li 43.2oj 33.14a 22.3.48a 41.1v1 30.11.1ul 49.xa 38.219 27.6.571 45.2lh 34.2mq 23.5.5ec 42.296 31.1v1 21.2.1uj 40.wr 29.7.42f 47.217 36.279 25.5.4h1 44.1ck 32.256 22.3.3p2 41.1tn 31.8.1tj 49.wn 38.18r 27.6.2mi 45.2w5 34.1bm 23.4.4a4 42.246 32.1tj 21.3.1ta 39.2hi 28.7.591 47.2mi 35.2p1 25.5.28l 44.12i 33.23x 22.4.3ml 41.1t9 30.8.4yz 49.239 37.28a 26.6.4h6 45.251 35.122 23.4.43e 42.21n 32.10r 21.3.46j 39.237 28.7.2vp 47.1be 36.251 25.5.1x1 44.xi 33.21j 23.4.21b 41.10m 29.8.5ra 48.2mr 38.14a 26.6.48a 45.1v1 35.xa 24.4.432 42.219 31.2li 20.3.5r9 39.2mq".split(" ");
function lunarToSolarFromTable(lunarYear, month, day) {
    const entry = KOREAN_LUNAR_TABLE[lunarYear - KOREAN_LUNAR_FIRST_YEAR];
    if (!entry) return undefined; // outside the table: let Intl try
    const f = entry.split(".");
    const offset = parseInt(f[0], 10);
    const leap = f.length === 3 ? parseInt(f[1], 10) : 0;
    const count = leap ? 13 : 12;
    const bits = parseInt(f[f.length - 1], 36).toString(2).padStart(count, "0");
    let days = offset;
    for (let i = 0; i < count; i++) {
        const isLeapMonth = leap && i === leap;          // the leap month comes right after month `leap`
        const monthNo = i < (leap ? leap + 1 : 99) ? i + 1 : i; // regular month number of slot i
        const len = bits[i] === "1" ? 30 : 29;
        if (!isLeapMonth && monthNo === month) {
            const d = Math.min(day, len);                // a "30th" in a 29-day month → the 29th
            return new Date(lunarYear, 0, 1 + days + d - 1);
        }
        days += len;
    }
    return null;
}

function lunarToSolar(lunarYear, month, day) {
    const cacheKey = `${lunarYear}-${month}-${day}`;
    if (lunarToSolarCache.has(cacheKey)) return lunarToSolarCache.get(cacheKey);
    const fromTable = lunarToSolarFromTable(lunarYear, month, day);
    if (fromTable !== undefined) {
        lunarToSolarCache.set(cacheKey, fromTable);
        return fromTable;
    }
    const f = getLunarDateFormatter();
    let result = null;
    if (f) {
        // Lunar new year falls Jan 21–Feb 20 and a leap month can push later months ~30 days on, so
        // scanning from 20 days before to 75 days after this estimate always covers the real date.
        // Scanning forward means a regular month is found before a leap month with the same number.
        const approx = Date.UTC(lunarYear, 0, 21) + ((month - 1) * 29.53 + day - 1) * 86400000;
        outer:
        for (const dd of (day === 30 ? [30, 29] : [day])) {
            for (let off = -20; off <= 75; off++) {
                const t = new Date(approx + off * 86400000);
                const parts = {};
                f.formatToParts(t).forEach(p => { parts[p.type] = p.value; });
                if (parts.relatedYear && parts.relatedYear !== String(lunarYear)) continue;
                if (parts.month === String(month) && parts.day === String(dd)) {
                    result = new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
                    break outer;
                }
            }
        }
    }
    lunarToSolarCache.set(cacheKey, result);
    return result;
}

// The birthday's solar dates that could fall in `solarYear` (a late lunar-12th-month date of the
// previous lunar year can land in January, so both are checked).
function birthdayDatesInYear(b, solarYear) {
    const [m, d] = b.md.split("-").map(Number);
    if (!b.lunar) {
        const lastDay = new Date(solarYear, m, 0).getDate(); // Feb 29 → Feb 28 in common years
        return [new Date(solarYear, m - 1, Math.min(d, lastDay))];
    }
    return [lunarToSolar(solarYear - 1, m, d), lunarToSolar(solarYear, m, d)]
        .filter(x => x && x.getFullYear() === solarYear);
}

// Days-together count for a date (day 1 = the anniversary date itself); 0 before it.
function coupleDayNumber(date) {
    if (!coupleDates.anniversary) return 0;
    const n = localDayDiff(parseYmdLocal(coupleDates.anniversary), date) + 1;
    return n > 0 ? n : 0;
}

// Events on one calendar day: the anniversary itself, 100-day multiples, yearly anniversaries and
// birthdays. `short` is what fits a phone-width calendar cell; `label` is the full name.
function coupleEventsOnDate(date) {
    const events = [];
    if (coupleDates.anniversary) {
        const start = parseYmdLocal(coupleDates.anniversary);
        const n = coupleDayNumber(date);
        if (n === 1) events.push({ kind: "anniv", icon: "💞", label: "사귄 날", short: "사귄날" });
        else if (n > 0 && n % 100 === 0) events.push({ kind: "anniv", icon: "💯", label: `${n}일`, short: `${n}일` });
        const years = date.getFullYear() - start.getFullYear();
        if (years > 0 && date.getMonth() === start.getMonth() && date.getDate() === start.getDate()) {
            events.push({ kind: "anniv", icon: "💍", label: `${years}주년`, short: `${years}주년` });
        }
    }
    [["birthdayA", partnerAName], ["birthdayB", partnerBName]].forEach(([k, name]) => {
        const b = coupleDates[k];
        if (b.md && birthdayDatesInYear(b, date.getFullYear()).some(x => x.getTime() === date.getTime())) {
            events.push({ kind: "bday", icon: "🎂", label: `${name} 생일`, short: `🎂${name}` });
        }
    });
    return events;
}

// Calendar-cell badges for those events (full label on wide screens, short one on phones — see CSS).
function coupleEventBadgesHtml(events) {
    if (events.length === 0) return "";
    return `<div class="cal-couple-badges">${events.map(e => `
        <span class="cal-couple-badge kind-${e.kind}" title="${escapeHtml(e.label)}">
            <span class="ccb-full">${e.icon} ${escapeHtml(e.label)}</span><span class="ccb-short">${escapeHtml(e.short)}</span>
        </span>`).join("")}</div>`;
}

// Dashboard hero (v430): days together, the next milestones as chips, and 명똑똑 waving in the corner.
// The 오늘의 우리 toggle no longer lives here; it's in couple.js's 명똑똑 row (coupleRenderMini).
function nextBirthdayDday(b, today) {
    if (!b || !b.md) return null;
    const y = today.getFullYear();
    const dates = birthdayDatesInYear(b, y).concat(birthdayDatesInYear(b, y + 1))
        .filter(d => localDayDiff(today, d) >= 0).sort((p, q) => p - q);
    return dates.length ? localDayDiff(today, dates[0]) : null;
}
function ddayChipText(label, n) { return `${label} ${n === 0 ? "오늘!" : `D-${n}`}`; }
function renderDdayCard() {
    const card = document.getElementById("dday-card");
    if (!card) return;
    card.classList.remove("hidden");
    const today = startOfLocalDay(new Date());
    let stage = 4;
    try { stage = typeof couplePoints === "function" && typeof coupleStageFor === "function" && couple.pollId ? coupleStageFor(couplePoints()) : (parseInt(localStorage.getItem(`aura_couple_stage_${syncRoomId}`), 10) || 0); } catch (_) {}
    const petSrc = stage > 0 ? `images/character/wave-${stage}-1.webp` : "images/character/stage-0.webp";
    const pet = `<img id="dday-pet" class="dh-pet" src="${petSrc}" alt="" onclick="if (typeof coupleToggleCard === 'function') coupleToggleCard()">`;

    if (!coupleDates.anniversary) {
        card.innerHTML = `<div class="dh-main"><span class="dh-names">${escapeHtml(partnerAName)}<i>♥</i>${escapeHtml(partnerBName)}</span></div>
            <a href="#" class="dh-set" onclick="switchTab('settings'); return false;">사귄 날을 넣으면 D-day가 보여요 ›</a>${pet}`;
        if (typeof coupleApplyOpen === "function") coupleApplyOpen();
        return;
    }
    const dayNum = coupleDayNumber(today);
    const chips = [];
    if (dayNum > 0) {
        const next100 = Math.ceil((dayNum + 1) / 100) * 100;
        const d100 = next100 - dayNum;
        // the next yearly anniversary, if it comes before the next 100-day mark
        const start = parseYmdLocal(coupleDates.anniversary);
        let years = Math.max(1, today.getFullYear() - start.getFullYear());
        let ann = new Date(start.getFullYear() + years, start.getMonth(), start.getDate());
        if (localDayDiff(today, ann) < 0) { years++; ann = new Date(start.getFullYear() + years, start.getMonth(), start.getDate()); }
        const dAnn = localDayDiff(today, ann);
        chips.push(dAnn < d100 ? ddayChipText(`💞 ${years}주년`, dAnn) : ddayChipText(`💯 ${next100}일`, d100));
    }
    [["birthdayA", partnerAName], ["birthdayB", partnerBName]].forEach(([k, name]) => {
        const n = nextBirthdayDday(coupleDates[k], today);
        if (n != null) chips.push(ddayChipText(`🎂 ${name}`, n));
    });
    const names = `<span class="dh-names">${escapeHtml(partnerAName)}<i>♥</i>${escapeHtml(partnerBName)}</span>`;
    const main = names + (dayNum > 0
        ? `<span class="dh-num">${dayNum.toLocaleString()}</span><span class="dh-unit">일째 함께</span>`
        : `<span class="dh-num">D-${localDayDiff(today, parseYmdLocal(coupleDates.anniversary))}</span><span class="dh-unit">사귀는 날까지</span>`);
    card.innerHTML = `<div class="dh-main">${main}</div>
        <div class="dh-chips">${chips.map(c => `<span class="dh-chip">${escapeHtml(c)}</span>`).join("")}</div>${pet}`;
    if (typeof coupleHeroBubbleRestore === "function") coupleHeroBubbleRestore(); // couple.js speech bubble
    if (typeof coupleApplyOpen === "function") coupleApplyOpen(); // couple.js
    auraFitMap();
}

// Phone dashboard: size the love map so that everything from the D-day card down to the bottom of the
// map card fits the first screen above the bottom nav (min AURA_MAP_MIN_H). The 오늘의 우리 card, when
// open, is left out of the sum: opening it pushes the map down instead of squashing it.
const AURA_MAP_MIN_H = 220;
let auraFitMapTimer = null;
function auraFitMap() {
    clearTimeout(auraFitMapTimer);
    auraFitMapTimer = setTimeout(() => {
        const wrap = document.querySelector("#tab-dashboard .map-container-wrapper");
        const pane = document.getElementById("tab-dashboard");
        if (!wrap || !pane || !pane.classList.contains("active")) return;
        if (window.innerWidth > 768) { document.documentElement.style.removeProperty("--map-fit-h"); return; }
        const scroller = document.querySelector(".main-content");
        const scrollTop = (scroller ? scroller.scrollTop : 0) + (window.scrollY || 0);
        const coupleCard = document.getElementById("couple-card");
        const coupleH = coupleCard && !coupleCard.classList.contains("hidden") ? coupleCard.getBoundingClientRect().height + 8 : 0;
        const top = wrap.getBoundingClientRect().top + scrollTop - coupleH;
        const card = wrap.closest(".map-card");
        const below = card ? card.getBoundingClientRect().bottom - wrap.getBoundingClientRect().bottom : 0;
        const nav = document.querySelector(".mobile-bottom-nav");
        const navH = nav && getComputedStyle(nav).display !== "none" ? nav.getBoundingClientRect().height : 0;
        // end 4px above the nav: the next card's top margin (8px) then starts under the nav, so the calendar
        // doesn't peek into the first screen
        const h = Math.max(AURA_MAP_MIN_H, Math.floor(window.innerHeight - navH - 4 - top - below));
        if (Math.abs((parseInt(getComputedStyle(wrap).height, 10) || 0) - h) < 2) return;
        document.documentElement.style.setProperty("--map-fit-h", `${h}px`);
        try {
            if (isNaverMapActive && map && window.naver) map.setSize(new naver.maps.Size(wrap.clientWidth, h));
            else if (map && map.invalidateSize) map.invalidateSize();
        } catch (_) {}
    }, 60);
}
window.addEventListener("resize", auraFitMap);
window.addEventListener("load", auraFitMap);

function fillCoupleDateSettings() {
    const ann = document.getElementById("settings-anniversary");
    if (ann) ann.value = coupleDates.anniversary;
    [["a", "birthdayA"], ["b", "birthdayB"]].forEach(([s, k]) => {
        const input = document.getElementById(`settings-birthday-${s}`);
        const lunar = document.getElementById(`settings-birthday-${s}-lunar`);
        if (input) input.value = coupleDates[k].md;
        if (lunar) lunar.checked = coupleDates[k].lunar;
    });
    const lblA = document.getElementById("label-birthday-a");
    const lblB = document.getElementById("label-birthday-b");
    if (lblA) lblA.textContent = `🎂 ${partnerAName} 생일`;
    if (lblB) lblB.textContent = `🎂 ${partnerBName} 생일`;
}

// Reads the 설정 form; returns the dates, or null (after a toast) when a birthday can't be parsed.
function readCoupleDateSettings() {
    const ann = (document.getElementById("settings-anniversary")?.value || "").trim();
    const out = { anniversary: /^\d{4}-\d{2}-\d{2}$/.test(ann) ? ann : "" };
    for (const [s, k, name] of [["a", "birthdayA", partnerAName], ["b", "birthdayB", partnerBName]]) {
        const lunar = !!document.getElementById(`settings-birthday-${s}-lunar`)?.checked;
        const md = parseMonthDayInput(document.getElementById(`settings-birthday-${s}`)?.value, lunar);
        if (md === null) {
            showToast(`${name} 생일을 '월-일' 형식으로 입력해 주세요 (예: 02-17).`, "warning");
            return null;
        }
        out[k] = { md, lunar };
    }
    return out;
}

// 11. Dashboard Analytics
async function updateDashboardStats() {
    renderDdayCard();
    const places = await getPlaces();

    const wishlistCount = places.filter(p => (p.isVisited === 0 || p.isVisited === false || p.isVisited === "0" || p.isVisited === "false") && p.isDeleted !== 1 && p.isVisited !== -1).length;
    const visitedCount = places.filter(p => (p.isVisited === 1 || p.isVisited === true || p.isVisited === "1" || p.isVisited === "true") && p.isDeleted !== 1).length;

    const wishlistEl = document.getElementById("stat-wishlist-count");
    if (wishlistEl) wishlistEl.textContent = wishlistCount;
    const visitedEl = document.getElementById("stat-visited-count");
    if (visitedEl) visitedEl.textContent = visitedCount;

    // D-Day update
    // 날짜 미정 항목, 그리고 이미 지난 항목은 "다음 약속" 후보에서 제외 (오늘 포함, 오늘 이후만)
    const dashNowMs = todayStartMs();
    const upcomingCandidates = places
        .filter(p => p.isVisited === 0 && !p.isDeleted && parseAnyDate(p.createdAt || p.date) >= dashNowMs)
        .sort((a, b) => parseAnyDate(a.createdAt || a.date) - parseAnyDate(b.createdAt || b.date));

    let nextDday = "D-Day";
    let sidebarTitle = "아직 약속이 없어요 😢";

    const dashItemsEl = document.getElementById("dashboard-next-schedule-items");
    const dashNextDdayEl = document.getElementById("dashboard-next-schedule-dday");

    if (upcomingCandidates.length > 0) {
        // 가장 가까운 날짜를 찾고, 같은 날짜의 항목 전부 수집
        const nearestMs = parseAnyDate(upcomingCandidates[0].createdAt || upcomingCandidates[0].date);
        const nearestDateKey = toLocalDateKey(nearestMs);
        const nearestItems = upcomingCandidates.filter(p => toLocalDateKey(parseAnyDate(p.createdAt || p.date)) === nearestDateKey);

        const diffDays = Math.round((nearestMs - dashNowMs) / 86400000);
        nextDday = diffDays === 0 ? "오늘! 💗" : diffDays > 0 ? `D-${diffDays}` : `D+${Math.abs(diffDays)}`;
        sidebarTitle = nearestItems[0].name;
        const dateText = formatDisplayDate(nearestMs);

        if (dashItemsEl) {
            dashItemsEl.innerHTML = "";
            // 날짜 한 줄 (공통)
            const dateRow = document.createElement("div");
            dateRow.style.cssText = "font-size:0.78rem; color:var(--color-text-med); margin-bottom:2px;";
            dateRow.textContent = dateText;
            dashItemsEl.appendChild(dateRow);

            // "선택한 날짜의 데이트 기록" 카드(renderSelectedDateDetails)와 동일한 카드 양식 —
            // 배지-이름-코멘트를 같은 스타일로 맞춰서 두 카드가 다른 디자인처럼 보이지 않게 한다.
            nearestItems.forEach(p => {
                const commentA = (p.commentA || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
                const commentB = (p.commentB || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();

                let commentsHtml = '';
                if (commentA) {
                    commentsHtml += `<div style="font-size:0.78rem; color:var(--color-text-med); margin-top:2px; display:flex; align-items:flex-start; gap:5px;">
                        <span style="font-weight:700; color:var(--color-primary); background:rgba(255,101,132,0.12); padding:1px 6px; border-radius:5px; font-size:0.7rem; flex-shrink:0;">💬 ${escapeHtml(partnerAName)}</span>
                        <span>${escapeHtml(commentA)}</span>
                    </div>`;
                }
                if (commentB) {
                    commentsHtml += `<div style="font-size:0.78rem; color:var(--color-text-med); margin-top:2px; display:flex; align-items:flex-start; gap:5px;">
                        <span style="font-weight:700; color:#FF9F1C; background:rgba(255,159,28,0.14); padding:1px 6px; border-radius:5px; font-size:0.7rem; flex-shrink:0;">💬 ${escapeHtml(partnerBName)}</span>
                        <span>${escapeHtml(commentB)}</span>
                    </div>`;
                }

                const row = document.createElement("div");
                row.style.cssText = "display:flex; flex-direction:column; align-items:flex-start; padding:0.75rem 0.9rem; background:rgba(255,101,132,0.04); border:1px solid rgba(255,101,132,0.12); border-radius:12px; margin-bottom:0.5rem; gap:4px; width:100%;";
                row.innerHTML = `
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="font-size:0.7rem; padding:0.15rem 0.55rem; border-radius:6px; background:rgba(255,101,132,0.15); color:var(--color-primary); border:1px solid rgba(255,101,132,0.3); font-weight:700; width:fit-content;">📍 위시리스트</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; margin-top:2px;">
                        <strong style="font-size:0.95rem; color:var(--color-text-dark);">${escapeHtml(p.name)}</strong>
                        <span style="font-size:0.75rem; color:var(--color-primary); background:rgba(255,101,132,0.08); padding:1px 6px; border-radius:4px;">${escapeHtml(p.category)}</span>
                    </div>
                    ${commentsHtml}
                `;
                dashItemsEl.appendChild(row);
            });
        }
    } else {
        if (dashItemsEl) {
            dashItemsEl.innerHTML = `<span style="font-size:0.85rem; color:var(--color-text-med);">아직 약속이 없어요 😢</span>`;
        }
    }

    if (dashNextDdayEl) dashNextDdayEl.textContent = nextDday;

    // 사이드바 카드 (데스크톱 전용, 한 줄만)
    const nextTitleEl = document.getElementById("next-date-title");
    if (nextTitleEl) nextTitleEl.textContent = sidebarTitle;
    const nextDdayEl = document.getElementById("next-date-dday");
    if (nextDdayEl) nextDdayEl.textContent = nextDday;
    
}

// Open & Close API Guide Modal (Gemini, Naver Maps, Naver Search)
window.openApiGuideModal = function(type) {
    const titleEl = document.getElementById("modal-api-guide-title");
    const bodyEl = document.getElementById("modal-api-guide-body");
    const modal = document.getElementById("modal-api-guide");
    if (!modal || !bodyEl || !titleEl) return;

    if (type === 'gemini') {
        titleEl.innerHTML = `🔑 Gemini API Key 발급 가이드`;
        bodyEl.innerHTML = `
            <ol style="padding-left:1.2rem; margin-top:0.5rem;">
                <li style="margin-bottom:0.6rem;"><strong>Google AI Studio 접속</strong><br>
                <a href="https://aistudio.google.com/app/apikey" target="_blank" style="color:var(--color-primary); text-decoration:underline;">aistudio.google.com/app/apikey</a>에 접속하여 구글 계정으로 로그인합니다.</li>
                <li style="margin-bottom:0.6rem;"><strong>[Create API Key] 클릭</strong><br>
                화면 중앙의 Create API Key 버튼을 누르고 새 프로젝트 생성을 선택합니다.</li>
                <li style="margin-bottom:0.6rem;"><strong>API Key 복사 및 저장</strong><br>
                생성된 API 키를 복사하여 AURA의 'Gemini API Key' 란에 붙여넣고 저장하세요.</li>
            </ol>
            <div style="background:rgba(255,101,132,0.08); padding:0.6rem; border-radius:6px; margin-top:0.6rem; font-size:0.8rem; color:var(--color-primary);">
                💡 무료 티어로 일 수천 건 이상 사용 가능하며 무제한 데이트 코스를 추천받을 수 있습니다.
            </div>`;
    } else if (type === 'firebase-rules') {
        const currentRoom = syncRoomId || "77";
        const rulesJson = `{
  "rules": {
    "aura-rooms": {
      "${currentRoom}": {
        ".read": "auth != null && (auth.token.email == '기존 파트너1@gmail.com' || auth.token.email == '기존 파트너2@gmail.com')",
        ".write": "auth != null && (auth.token.email == '기존 파트너1@gmail.com' || auth.token.email == '기존 파트너2@gmail.com')"
      },
      "새로운방번호": {
        ".read": "auth != null && (auth.token.email == '친구1@gmail.com' || auth.token.email == '친구2@gmail.com')",
        ".write": "auth != null && (auth.token.email == '친구1@gmail.com' || auth.token.email == '친구2@gmail.com')"
      }
    }
  }
}`;
        titleEl.innerHTML = `💌 지인 커플 초대하는 방법`;
        bodyEl.innerHTML = `
            <ol style="padding-left:1.2rem; margin-top:0.5rem;">
                <li style="margin-bottom:0.6rem;"><strong>방 번호 정하기</strong><br>
                아무 숫자/영문(예: 55)이나 정해서 초대할 커플에게 <code>?room=55</code>가 붙은 링크를 전달할 계획을 세웁니다.</li>
                <li style="margin-bottom:0.6rem;"><strong>Firebase 콘솔 → Realtime Database → 규칙(Rules)</strong><br>
                아래 문구에서 <strong>기존 방 블록은 지금 콘솔에 있는 실제 이메일로 유지</strong>하고, <code>"새로운방번호"</code> 블록만 정한 방 번호와 초대할 두 명의 Gmail 주소로 바꿔 넣은 뒤 게시(Publish)하세요.</li>
                <li style="margin-bottom:0.6rem;"><strong>링크 전달</strong><br>
                <code>https://soulrsp.github.io/Dating-Planning-Agent/?room=55</code> 형태로 전달하면 끝입니다.</li>
            </ol>
            <textarea readonly id="firebase-rules-template" style="width:100%; min-height:220px; font-family:monospace; font-size:0.78rem; padding:0.6rem; border-radius:8px; border:1px solid rgba(255,101,132,0.25); background:rgba(255,101,132,0.04); color:var(--color-text-high); resize:vertical; margin-top:0.4rem;">${rulesJson}</textarea>
            <button type="button" class="btn btn-outline" style="width:100%; justify-content:center; margin-top:0.5rem;" onclick="copyFirebaseRulesTemplate()">📋 복사하기</button>
            <div style="background:rgba(255,101,132,0.08); padding:0.6rem; border-radius:6px; margin-top:0.6rem; font-size:0.8rem; color:var(--color-primary);">
                💡 위 문구는 예시입니다 — 실제 콘솔에 이미 등록된 기존 방/이메일 내용을 그대로 유지한 채, 새 블록만 추가해서 게시해야 기존 커플 접근이 끊기지 않습니다.
            </div>`;
    } else if (type === 'tourapi') {
        titleEl.innerHTML = `🔑 문화축제 정보 API Key 발급 가이드`;
        bodyEl.innerHTML = `
            <ol style="padding-left:1.2rem; margin-top:0.5rem;">
                <li style="margin-bottom:0.6rem;"><strong>공공데이터포털 접속 및 회원가입</strong><br>
                <a href="https://www.data.go.kr" target="_blank" style="color:var(--color-primary); text-decoration:underline;">data.go.kr</a>에서 회원가입 후 로그인합니다.</li>
                <li style="margin-bottom:0.6rem;"><strong>"한국관광공사_국문 관광정보 서비스_GW" 검색 후 활용신청</strong><br>
                오픈 API 탭에서 검색해 [활용신청] → 활용 목적을 간단히 작성하면 보통 즉시~1일 내 자동 승인됩니다. 무료입니다.</li>
                <li style="margin-bottom:0.6rem;"><strong>마이페이지 → 인증키 복사</strong><br>
                승인 후 마이페이지에서 발급된 "일반 인증키(Encoding)" 또는 "(Decoding)" 값을 복사해 아래 '문화축제 정보 API Key' 란에 붙여넣으세요. 둘 중 어느 쪽을 넣어도 동작합니다.</li>
            </ol>
            <div style="background:rgba(255,101,132,0.08); padding:0.6rem; border-radius:6px; margin-top:0.6rem; font-size:0.8rem; color:var(--color-primary);">
                💡 이 키는 개인 발급키라 다른 커플과 공유되지 않고 이 기기의 localStorage에만 저장됩니다. 하루 1회 정도만 호출하므로 무료 할당량으로 충분합니다.
            </div>`;
    } else {
        titleEl.innerHTML = `🔑 네이버 지도 Client ID 발급 가이드`;
        bodyEl.innerHTML = `
            <ol style="padding-left:1.2rem; margin-top:0.5rem;">
                <li style="margin-bottom:0.6rem;"><strong>네이버 클라우드 플랫폼 접속</strong><br>
                <a href="https://www.ncloud.com" target="_blank" style="color:var(--color-primary); text-decoration:underline;">ncloud.com</a> 로그인 후 콘솔로 이동합니다.</li>
                <li style="margin-bottom:0.6rem;"><strong>Maps 서비스 신청</strong><br>
                [Services] ➔ [AI·NAVER API] ➔ [Maps] ➔ [Application 등록] ➔ <strong>Web Dynamic Map</strong> 및 <strong>Geocoding</strong> 체크</li>
                <li style="margin-bottom:0.6rem;"><strong>Client ID 복사</strong><br>
                인증 정보(Client ID)를 복사하여 아래 '네이버 지도 Client ID' 란에 붙여넣으세요!</li>
            </ol>`;
    }

    modal.classList.add("active");
};

window.copyFirebaseRulesTemplate = async function() {
    const el = document.getElementById("firebase-rules-template");
    if (!el) return;
    await copyShareLinkToClipboard(el.value);
    showToast("규칙 문구가 클립보드에 복사되었습니다! 📋", "success");
};

window.closeApiGuideModal = function() {
    const modal = document.getElementById("modal-api-guide");
    if (modal) modal.classList.remove("active");
};

// 12. Real-Time Couple Sync Engine (Firebase REST Polling)
function startCloudSyncLoop() {
    if (syncIntervalId) clearInterval(syncIntervalId);
    if (photoSyncIntervalId) clearInterval(photoSyncIntervalId);
    
    const banner = document.getElementById("sync-status-banner");
    const statusText = document.getElementById("sync-status-text");
    const pulse = document.getElementById("sync-status-pulse");
    const mobileStatusText = document.getElementById("mobile-sync-text");
    const mobilePulse = document.getElementById("mobile-sync-pulse");

    if (!syncRoomId) {
        if (pulse) pulse.style.display = "none";
        if (mobilePulse) mobilePulse.style.display = "none";
        if (statusText) statusText.innerHTML = `실시간 동기화 연결하기 🔗`;
        if (mobileStatusText) mobileStatusText.textContent = "동기화 🔗";
        if (banner) {
            banner.style.background = "rgba(124, 92, 104, 0.1)";
            banner.style.color = "var(--color-text-med)";
            banner.style.borderColor = "rgba(124, 92, 104, 0.25)";
        }
        return;
    }

    loadRoomKeys(); // Gemini / TourAPI keys shared through the room (v425)

    if (pulse) pulse.style.display = "inline-block";
    if (mobilePulse) mobilePulse.style.display = "inline-block";
    if (statusText) statusText.innerHTML = `연결 룸: <strong>${escapeHtml(syncRoomId)}</strong> 🔗`;
    if (mobileStatusText) mobileStatusText.textContent = `룸:${syncRoomId} 🔗`;
    if (banner) {
        banner.style.background = "rgba(255, 101, 132, 0.1)";
        banner.style.color = "var(--color-primary)";
        banner.style.borderColor = "rgba(255, 101, 132, 0.25)";
    }

    // Polling this often per open device/tab is what exhausted the Firebase free-tier download
    // quota. This is a 2-person app, not real-time collaboration — 20s/45s is still responsive
    // enough while cutting request volume by 4x, and loadPhotosFromCloud() now skips the actual
    // download entirely unless photosVersion changed, so this interval mostly costs a few bytes.
    syncIntervalId = setInterval(async () => {
        if (document.visibilityState !== 'visible') return;
        await loadFromCloud();
    }, 20000);

    photoSyncIntervalId = setInterval(async () => {
        if (document.visibilityState !== 'visible') return;
        // Retry photo uploads that never finished (a no-op when nothing is pending) before pulling —
        // pulling skips those places, so this is what eventually gets them out.
        await flushPendingPhotoUploads();
        await loadPhotosFromCloud();
        await loadMemoryPhotosFromCloud();
        if (typeof syncCreations === "function") await syncCreations(); // studio.js
    }, 45000);

    // A pending edit from before the last reload never got a chance to retry (the JS context that
    // scheduled it was torn down). Flush it now, before the first loadFromCloud() below runs, so
    // the guard's protection actually results in the edit reaching the cloud instead of just
    // sitting there un-synced until the user happens to make another edit.
    if (localMutationTimestamp > lastSyncedTimestamp) {
        const pendingPlaceIds = JSON.parse(localStorage.getItem('aura_pending_place_ids') || '[]');
        pendingPlaceIds.forEach(id => savePlaceToCloud(id));
        if (localStorage.getItem('aura_pending_settings')) {
            saveSettingsToCloud();
        }
    }

    // Run immediately on start
    loadFromCloud();
    loadPhotosFromCloud();
    loadMemoryPhotosFromCloud();
    if (typeof syncCreations === "function") syncCreations(); // studio.js
    if (typeof coupleStartSync === "function") coupleStartSync(); // couple.js
    if (typeof courseInit === "function") courseInit(); // course.js
}

// Derives the same per-place cloud key used by uploadPhotoToCloud/photoVersions, so a place's
// text data and its photos live under consistent, independently-writable paths.
function placeNameKey(name) {
    return (name || "").trim().toLowerCase().replace(/[/\\?%*:|"<>. ]/g, "_");
}

// Pushes ONE place to its own cloud node (/aura-rooms/{room}/places/{nameKey}), never the whole
// collection. This is the fix for the "date rolls back overnight" bug: the old saveToCloud() PATCHed
// a single placesData string containing the ENTIRE local places array on every edit. If a device's
// local copy was even slightly stale (hadn't pulled a change another device already made to some
// OTHER place), saving anything at all silently pushed that stale copy of every other place too,
// clobbering edits the other device had already synced. Writing only the changed place's own path
// makes that structurally impossible — this device can never overwrite a place it didn't touch.
async function savePlaceToCloud(placeId, attempt = 1) {
    if (!syncRoomId) return;
    const MAX_ATTEMPTS = 4;
    try {
        const place = await db.places.get(placeId);
        if (!place) return;

        const copy = { ...place };
        sanitizePlaceObject(copy);
        delete copy.photo;
        delete copy.photos;
        delete copy.photoVersion; // local-only bookkeeping for loadPhotosFromCloud's gating
        delete copy.id; // local Dexie auto-increment id, meaningless (and possibly colliding) across devices

        const nameKey = placeNameKey(copy.name);
        if (!nameKey) return;

        // A place deleted and later added again under the same name leaves two local rows sharing one
        // cloud node. The live row owns it: writing the old tombstone (e.g. from pushAllLocalPlacesToCloud)
        // would delete the re-added place — and its photos — on every device.
        const isTombstone = place.isDeleted === 1 || place.isVisited === -1;
        if (isTombstone) {
            const liveTwin = await db.places
                .filter(p => p.id !== placeId && p.isDeleted !== 1 && p.isVisited !== -1 && placeNameKey(p.name) === nameKey)
                .first();
            if (liveTwin) { clearPendingPlaceId(placeId); return; }
        }

        const ts = Date.now();
        const nodeUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/places/${encodeURIComponent(nameKey)}`;

        // Already a tombstone in the cloud (pushAllLocalPlacesToCloud re-sends every old deletion):
        // nothing to write, and its photos were cleaned up when that tombstone first landed.
        if (isTombstone) {
            const cloudDeleted = await fetchJsonWithTimeout(`${nodeUrl}/isDeleted.json?t=${Date.now()}`, 15000);
            if (cloudDeleted === 1) { clearPendingPlaceId(placeId); return; }
        }
        const url = `${nodeUrl}.json?print=silent`;

        // Writing the WHOLE place over its cloud node means every field this device holds replaces the
        // cloud's — including ones the person never touched. If this device's copy of them is blank or
        // stale (a place it hadn't finished syncing, a second copy of the app on an old address...), an
        // unrelated edit such as adding photos wipes the date and both comments for everyone. So when the
        // caller knows exactly which fields changed (see triggerSyncUpload) and the node already exists,
        // PATCH just those. Anything else — a new place, a rename (new key), a delete tombstone, a
        // retry that lost track of the fields — still writes the whole record.
        const pendingFields = getPendingPlaceFields()[placeId];
        let fieldsToWrite = Array.isArray(pendingFields) && pendingFields.length > 0 ? pendingFields : null;
        if (fieldsToWrite) {
            const existing = await fetchJsonWithTimeout(`${nodeUrl}.json?shallow=true&t=${Date.now()}`, 15000);
            if (!existing || typeof existing !== 'object') fieldsToWrite = null;
        }
        let response;
        if (fieldsToWrite) {
            const patch = {};
            // null deletes the key in Firebase — that's how a cleared date (미정) or comment is written.
            fieldsToWrite.forEach(f => { patch[f] = copy[f] === undefined ? null : copy[f]; });
            response = await fetch(url, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch)
            });
        } else {
            response = await fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(copy)
            });
        }
        if (!response.ok) throw new Error(`place write failed: ${response.status}`);

        // Cheap top-level marker other devices' loadFromCloud() polls to know something changed.
        await fetch(`${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/timestamp.json?print=silent`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ts)
        });
        lastSyncedTimestamp = ts;
        localStorage.removeItem('aura_pending_mutation_ts');
        clearPendingPlaceId(placeId);

        // The tombstone is in the cloud now, so its photos can go: both the list and its version
        // marker (same pair deleteOrphanedPlaceCloudNode removes on a rename). Best effort — a failure
        // only leaves unreachable data behind, never a visible problem.
        if (isTombstone) {
            const roomBase = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}`;
            try {
                await fetch(`${roomBase}/photos/${encodeURIComponent(nameKey)}.json?print=silent`, { method: 'DELETE' });
                await fetch(`${roomBase}/photoVersions/${encodeURIComponent(nameKey)}.json?print=silent`, { method: 'DELETE' });
            } catch (e) {
                console.error('[Place Sync] Cloud photo cleanup after delete failed:', e);
            }
        }
    } catch (e) {
        console.error(`[Place Sync] Save failed (attempt ${attempt}/${MAX_ATTEMPTS}) for place ${placeId}:`, e);
        if (attempt < MAX_ATTEMPTS) {
            setTimeout(() => savePlaceToCloud(placeId, attempt + 1), 3000 * attempt);
        } else {
            console.error('[Place Sync] Giving up after max retries — place stayed local-only.');
        }
    }
}

// Pulls just ONE place's text fields (comments/notes/category/etc — never photo/photos, same
// separation as savePlaceToCloud) fresh from its own cloud node, right before an edit/visit modal
// opens and pre-fills its form from the local copy. Without this, editing a place purely to add
// photos — while the local copy is a poll interval or two behind the partner's latest comment —
// re-submits that stale commentA/commentB back into the form's payload and silently overwrites the
// partner's newer comment on save. A single small per-place GET here closes that window.
async function refreshSinglePlaceFromCloud(placeId) {
    if (!syncRoomId) return;
    try {
        const place = await db.places.get(placeId);
        if (!place || place.isDeleted === 1 || place.isVisited === -1) return;
        // This place has its own edit still queued/retrying — a cloud copy that predates that edit
        // must not overwrite the local copy out from under it (same guard loadFromCloud() uses).
        const pendingPlaceIdsNow = new Set(JSON.parse(localStorage.getItem('aura_pending_place_ids') || '[]'));
        if (pendingPlaceIdsNow.has(placeId)) return;

        const nameKey = placeNameKey(place.name);
        if (!nameKey) return;
        const url = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/places/${encodeURIComponent(nameKey)}.json?t=${Date.now()}`;
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) return;
        const cloudPlace = await resp.json();
        if (!cloudPlace) return;

        sanitizePlaceObject(cloudPlace);
        const updatePayload = { ...cloudPlace };
        delete updatePayload.id;
        delete updatePayload.photo;
        delete updatePayload.photos;
        delete updatePayload.photoVersion;
        // Same null-drop handling as loadFromCloud() — Firebase omits a key entirely when it was
        // written as null, so re-add it explicitly or a cleared date/range never overwrites locally.
        if (!('createdAt' in cloudPlace)) updatePayload.createdAt = null;
        if (!('endDate' in cloudPlace)) updatePayload.endDate = null;

        let isDifferent = false;
        for (const key of Object.keys(updatePayload)) {
            if (JSON.stringify(place[key]) !== JSON.stringify(updatePayload[key])) { isDifferent = true; break; }
        }
        if (isDifferent) {
            await db.places.update(placeId, updatePayload);
        }
    } catch (e) {
        console.error('[Place Sync] Pre-edit refresh failed (continuing with local copy):', e);
    }
}

// A place's cloud node is keyed by its name (see placeNameKey), so renaming a place makes
// savePlaceToCloud() write a brand-new node instead of updating the old one, orphaning the old one.
//
// This used to hard-DELETE the old /places/{nameKey} node, which fixed the orphan for any device
// that pulls AFTER the delete — but a device that had already downloaded the pre-rename place has
// its own local Dexie row for the old name, and loadFromCloud() only upserts places it currently
// sees in the cloud; it never notices a place disappearing from there. So that device's stale local
// copy just sat there forever, and the next loadFromCloud() added the new-named node as a totally
// separate place — the exact "renamed place shows up twice, once under each name" bug. Writing a
// tombstone (isDeleted:1) instead — same shape deletePlace() already uses for real deletions — fixes
// this the same way: any device's next pull matches its stale local row by the old name, sees
// isDeleted:1, and hides it, while a device with no local copy of the old name skips creating one.
//
// Also cleans up the old name's /photos and /photoVersions nodes — those are keyed by name too, so
// a rename otherwise leaves them behind as permanently unreachable dead data. Safe to delete here
// because the caller (handleEditPlaceSubmit) always re-uploads the place's current photos under the
// NEW name first, whether or not this particular edit touched them.
async function deleteOrphanedPlaceCloudNode(oldName) {
    if (!syncRoomId) return;
    const nameKey = placeNameKey(oldName);
    if (!nameKey) return;
    try {
        await fetch(`${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/places/${encodeURIComponent(nameKey)}.json?print=silent`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ isVisited: -1, isDeleted: 1, deletedAt: Date.now() })
        });
        await fetch(`${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photos/${encodeURIComponent(nameKey)}.json?print=silent`, { method: 'DELETE' });
        await fetch(`${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photoVersions/${encodeURIComponent(nameKey)}.json?print=silent`, { method: 'DELETE' });
    } catch (e) {
        console.error('[Place Sync] Failed to tombstone orphaned cloud node for rename:', e);
    }
}

// One-time (or rare) bulk seed: pushes every local place individually, e.g. when the cloud room is
// completely empty. Still per-place writes underneath — never a wholesale array overwrite.
async function pushAllLocalPlacesToCloud() {
    const places = await db.places.toArray();
    for (const p of places) {
        await savePlaceToCloud(p.id);
    }
}

// ── Room-shared API keys (v425) ─────────────────────────────────────────────────────────────────
// Gemini and TourAPI keys used to be typed into 설정 on every phone and kept in that phone's
// localStorage only. Now they live in aura-rooms/{room}/keys {gemini, tourapi, updatedAt}: entered
// once (auraSaveRoomKeys), read by both partners' phones (loadRoomKeys). The room path is protected
// by the database rule's email allowlist, so only the two signed-in people can read it. localStorage
// still caches them so the app works offline and before the first pull.
// Migration: a phone that has a key locally and finds none in the room uploads its own.
function roomKeysUrl() { return `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/keys.json`; }
function auraApplyKeys(gemini, tourapi) {
    if (typeof gemini === "string" && gemini && gemini !== geminiApiKey) {
        geminiApiKey = gemini;
        localStorage.setItem("aura_gemini_key", gemini);
        if (typeof checkApiKeyAlert === "function") checkApiKeyAlert();
    }
    if (typeof tourapi === "string" && tourapi && tourapi !== tourApiKey) {
        tourApiKey = tourapi;
        localStorage.setItem("aura_tourapi_key", tourapi);
    }
    auraRenderKeyStatus();
}
async function loadRoomKeys() {
    if (!syncRoomId || ROOM_IS_FALLBACK) return;
    try {
        const r = await fetch(`${roomKeysUrl()}?t=${Date.now()}`, { cache: "no-store" });
        if (!r.ok) return;
        const k = (await r.json()) || {};
        auraApplyKeys(k.gemini, k.tourapi);
        const up = {};
        if (!k.gemini && geminiApiKey) up.gemini = geminiApiKey;
        if (!k.tourapi && tourApiKey) up.tourapi = tourApiKey;
        if (Object.keys(up).length) {
            up.updatedAt = Date.now();
            await fetch(`${roomKeysUrl()}?print=silent`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(up) });
            console.log("[Keys] shared this phone's keys with the room:", Object.keys(up).filter(x => x !== "updatedAt").join(", "));
        }
    } catch (e) {
        console.warn("[Keys] room keys load failed:", e);
    }
}
function auraRenderKeyStatus() {
    const set = (id, has) => {
        const el = document.getElementById(id);
        if (el) el.textContent = has ? "✅ 등록돼 있어요. 바꿀 때만 새로 입력하세요." : "아직 없어요. 한 번만 입력하면 두 사람 폰이 같이 써요.";
    };
    set("settings-gemini-status", !!geminiApiKey);
    set("settings-tourapi-status", !!tourApiKey);
    const line = document.getElementById("settings-room-line");
    if (line) line.textContent = ROOM_IS_FALLBACK ? "방 번호 없이 열려 있어요. 대시보드 맨 위에서 우리 방 번호를 넣어주세요." : `우리 방: ${syncRoomId} · 자동으로 동기화되고 있어요.`;
}
window.auraSaveRoomKeys = async function() {
    const gEl = document.getElementById("settings-gemini-key");
    const tEl = document.getElementById("settings-tourapi-key");
    const gemini = gEl ? gEl.value.trim() : "";
    const tourapi = tEl ? tEl.value.trim() : "";
    if (!gemini && !tourapi) { showToast("바꿀 키를 입력해주세요.", "info"); return; }
    const tourChanged = !!tourapi && tourapi !== tourApiKey;
    auraApplyKeys(gemini, tourapi);
    if (gEl) gEl.value = "";
    if (tEl) tEl.value = "";
    if (tourChanged) loadFestivalData(true);
    if (!syncRoomId || ROOM_IS_FALLBACK) { showToast("이 폰에만 저장했어요. 방에 연결되면 함께 쓸 수 있어요.", "info"); return; }
    const up = { updatedAt: Date.now() };
    if (gemini) up.gemini = gemini;
    if (tourapi) up.tourapi = tourapi;
    try {
        const r = await fetch(`${roomKeysUrl()}?print=silent`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(up) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        showToast("키를 우리 방에 저장했어요. 상대방 폰도 곧 같이 써요 🔑", "success");
    } catch (e) {
        showToast("이 폰에는 저장했지만 방에 올리지 못했어요: " + e.message, "warning");
    }
};

// Settings-only save — partner names & public client keys. Small, rarely-conflicting scalars, so a
// wholesale PATCH here is fine; place data must never travel through this path (see savePlaceToCloud).
async function saveSettingsToCloud(attempt = 1) {
    if (!syncRoomId) return;
    const MAX_ATTEMPTS = 4;
    try {
        const now = Date.now();
        // The sync room is an unauthenticated Firebase path — anyone who knows the room id can read it.
        // Public client keys (Naver Client ID, Kakao JS key) are safe to sync and are domain-restricted.
        // Real secrets are not synced, and are explicitly nulled so PATCH deletes any copy already stored
        // in the room by earlier builds. Enter those per-device in 설정 instead.
        const payload = {
            partnerAName: partnerAName,
            partnerBName: partnerBName,
            // Pinned rooms (PINNED_MAP_KEYS) don't keep map keys in the cloud at all; null deletes an old copy.
            naverClientId: PINNED_MAP_KEYS[syncRoomId] ? null : naverClientId,
            kakaoApiKey: PINNED_MAP_KEYS[syncRoomId] ? null : kakaoApiKey,
            dates: coupleDates,
            naverSearchId: null,
            naverSearchSecret: null,
            geminiApiKey: null,
            timestamp: now
        };

        const bodyStr = JSON.stringify(payload);
        // print=silent — the response body (which Firebase otherwise echoes back in full) is never
        // read below, so there's no reason to pay for downloading it.
        const url = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}.json?print=silent`;
        const response = await fetch(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: bodyStr
        });
        if (response.ok) {
            lastSyncedTimestamp = now;
            localStorage.removeItem('aura_pending_mutation_ts');
            localStorage.removeItem('aura_pending_settings');
        } else {
            throw new Error(`settings write failed: ${response.status}`);
        }
    } catch (e) {
        console.error(`[Settings Sync] Save failed (attempt ${attempt}/${MAX_ATTEMPTS}):`, e);
        if (attempt < MAX_ATTEMPTS) {
            setTimeout(() => saveSettingsToCloud(attempt + 1), 3000 * attempt);
        }
    }
}

// Destructive db.places.clear() REMOVED! Replaced with safe Union Merge Engine.
async function loadFromCloud() {
    if (!syncRoomId || isDownloading || isUploading) return;
    // A local edit hasn't been confirmed uploaded yet — pulling now would merge in the cloud's
    // stale pre-edit copy and silently undo the edit. Stay blocked until savePlaceToCloud()/
    // saveSettingsToCloud() succeeds (they retry on failure), not just for a fixed window.
    if (localMutationTimestamp > lastSyncedTimestamp) return;

    isDownloading = true;

    try {
        // Cheap check first (a few bytes) — full placesData can run tens of KB, and re-downloading
        // it in full on every poll across multiple always-open devices is what drove Firebase
        // download usage into the tens of GB/day range. Only pull the full room when it changed.
        const tsUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/timestamp.json?t=${Date.now()}`;
        const tsResp = await fetch(tsUrl, { cache: 'no-store' });
        if (tsResp.ok) {
            const remoteTs = await tsResp.json();
            if (remoteTs && remoteTs === lastSyncedTimestamp) return;
        }

        // Fetch only the specific fields this function actually uses, one small request each — NOT
        // the parent /aura-rooms/{room}.json. That single request pulls down every child node,
        // including photos/photoVersions/memoryPhotos (megabytes of base64), even though none of
        // that is read below. This was the real source of the multi-MB "full room" fetches: the
        // per-place/per-gallery version-gating elsewhere never protected this path at all.
        // `places` is an OBJECT of individual place records ({nameKey: place}), not a single
        // stringified array — see savePlaceToCloud for why.
        const roomBase = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}`;
        const roomFields = ['places', 'partnerAName', 'partnerBName', 'naverClientId', 'kakaoApiKey', 'dates', 'timestamp'];
        const fieldResults = await Promise.all(roomFields.map(f =>
            fetch(`${roomBase}/${f}.json?t=${Date.now()}`, { cache: 'no-store' })
                .then(r => r.ok ? r.json() : undefined)
                .catch(() => undefined)
        ));
        // A failed request (offline, expired sign-in, permission error) comes back as `undefined`;
        // a node that really is empty comes back as `null`. Treating a failure as "the room is
        // empty" made every poll re-upload this phone's whole stale copy of every place, and if
        // the network returned during the retries it overwrote the partner's edits. Skip this
        // pull entirely and let the next one try again.
        if (fieldResults.some(v => v === undefined)) {
            console.warn("[Sync Engine] Room fetch failed; skipping this pull instead of treating the room as empty.");
            return;
        }
        const resData = {};
        roomFields.forEach((f, i) => { resData[f] = fieldResults[i]; });

        // Something was edited on this phone WHILE the requests above were out (e.g. [설정 저장] right
        // as a poll started). What came back is older than that edit, so applying it would undo it —
        // which is how a saved lunar birthday kept disappearing (v427). Drop this pull; the next one
        // runs after the edit has been uploaded.
        if (localMutationTimestamp > lastSyncedTimestamp) return;

        const localPlaces = await getPlaces();

        if (resData.places == null && resData.timestamp == null) {
            // Room empty in cloud, initialize cloud with local data
            if (localPlaces.length > 0) {
                await pushAllLocalPlacesToCloud();
            }
            return;
        }

        // ALWAYS process room settings metadata (Naver Client ID, Gemini Key, Partner Names)
        if (typeof resData === 'object') {
            let namesChanged = false;
            if (resData.partnerAName && resData.partnerAName !== partnerAName) {
                partnerAName = resData.partnerAName;
                localStorage.setItem("aura_partner_a_name", partnerAName);
                const el = document.getElementById("settings-partner-a-name");
                if (el) el.value = partnerAName;
                namesChanged = true;
            }
            if (resData.partnerBName && resData.partnerBName !== partnerBName) {
                partnerBName = resData.partnerBName;
                localStorage.setItem("aura_partner_b_name", partnerBName);
                const el = document.getElementById("settings-partner-b-name");
                if (el) el.value = partnerBName;
                namesChanged = true;
            }
            if (namesChanged) {
                updatePartnerNamesUI();
            }

            // Anniversary/birthdays: the room's copy wins, like the partner names above. A room that
            // never had them (undefined) leaves this device's copy alone.
            // An all-blank cloud copy never wipes dates this phone still has: that is how a phone that
            // first opened an empty room erased the couple's dates (v426). Instead this phone puts its
            // copy back.
            const datesBlank = d => !d.anniversary && !d.birthdayA.md && !d.birthdayB.md;
            if (resData.dates && typeof resData.dates === 'object'
                && datesBlank(normalizeCoupleDates(resData.dates)) && !datesBlank(coupleDates)) {
                console.warn("[Settings Sync] room has blank dates but this phone has them — restoring the room's copy");
                triggerSyncUpload();
            } else if (resData.dates && typeof resData.dates === 'object') {
                const cloudDates = normalizeCoupleDates(resData.dates);
                if (JSON.stringify(cloudDates) !== JSON.stringify(coupleDates)) {
                    storeCoupleDates(cloudDates);
                    fillCoupleDateSettings();
                    renderDdayCard();
                    renderCalendar();
                }
            } else if (namesChanged) {
                renderDdayCard();
            }

            if (!PINNED_MAP_KEYS[syncRoomId] && resData.naverClientId && resData.naverClientId !== naverClientId) {
                naverClientId = resData.naverClientId;
                localStorage.setItem("aura_naver_client_id", naverClientId);
                const el = document.getElementById("settings-naver-client-id");
                if (el) el.value = naverClientId;
                if (naverClientId) {
                    loadNaverMapScript(naverClientId);
                }
            }

            // naverSearchSecret / geminiApiKey are deliberately NOT restored from the room — see the
            // saveSettingsToCloud payload. Secrets pulled from an unauthenticated path would re-plant
            // themselves in localStorage on every device that opens the room.

            if (!PINNED_MAP_KEYS[syncRoomId] && resData.kakaoApiKey && resData.kakaoApiKey !== kakaoApiKey) {
                kakaoApiKey = resData.kakaoApiKey;
                localStorage.setItem("aura_kakao_key", kakaoApiKey);
                const el = document.getElementById("settings-kakao-api-key");
                if (el) el.value = kakaoApiKey;
            }

            // memoryPhotos is no longer read here — see loadMemoryPhotosFromCloud(), its own
            // version-gated path. (Legacy rooms may still have a stray resData.memoryPhotos field
            // from before this fix; it's simply ignored now.)
        }

        if (resData.places) {
            if (resData.timestamp) {
                lastSyncedTimestamp = resData.timestamp;
            }

            const fetchedPlaces = Object.values(resData.places);

            if (Array.isArray(fetchedPlaces)) {
                // Filter out any junk/duplicate places directly from fetched cloud data
                const seenCloudNames = new Set();
                const placesToApply = [];

                fetchedPlaces.forEach(fp => {
                    sanitizePlaceObject(fp);
                    const cleanName = (fp.name || "").trim();
                    if (cleanName && cleanName.length >= 2 && cleanName.toLowerCase() !== "undefined" && cleanName.toLowerCase() !== "null") {
                        const nameKey = cleanName.toLowerCase();
                        if (!seenCloudNames.has(nameKey)) {
                            seenCloudNames.add(nameKey);
                            placesToApply.push(fp);
                        }
                    }
                });

                const localPlaces = await getPlaces();

                // Preserve local tombstones. (This used to also copy localMatch.photo/photos onto fp
                // "to avoid wiping them" — but that's exactly the race the comment below describes:
                // localPlaces is a snapshot taken before this function's own await, so copying from it
                // reintroduces a stale photo into updatePayload every time. photo/photos belong to
                // loadPhotosFromCloud() alone now; fp must never carry them.)
                placesToApply.forEach(fp => {
                    const localMatch = localPlaces.find(lp => (lp.name || "").trim().toLowerCase() === (fp.name || "").trim().toLowerCase());
                    if (localMatch && (localMatch.isDeleted === 1 || localMatch.isVisited === -1)) {
                        fp.isDeleted = 1;
                        fp.isVisited = -1;
                    }
                });

                // Safe Cloud Sync Guard: Prevent wiping local DB if cloud returns empty places while local DB has data
                if (placesToApply.length === 0 && localPlaces.some(p => !p.isDeleted)) {
                    console.warn("[Sync Engine] Cloud returned empty places, but local DB has active data. Pushing local places to cloud instead of clearing local DB.");
                    await pushAllLocalPlacesToCloud();
                    return;
                }

                // Smart Upsert Engine: Upsert places to Dexie DB safely without clearing DB
                let hasChanges = false;
                const sessionDeletedNames = new Set(JSON.parse(sessionStorage.getItem('aura_session_deleted') || '[]'));
                // A save for one place completing bumps lastSyncedTimestamp globally, which can
                // wrongly satisfy the guard at the top of this function while a DIFFERENT place's
                // edit is still mid-retry. Re-check the pending list itself (not just the single
                // timestamp) so an unconfirmed edit can never be clobbered by this pull.
                const pendingPlaceIdsNow = new Set(JSON.parse(localStorage.getItem('aura_pending_place_ids') || '[]'));
                for (const fp of placesToApply) {
                    const cleanFpName = (fp.name || "").trim().toLowerCase();
                    const existing = localPlaces.find(lp => (lp.name || "").trim().toLowerCase() === cleanFpName);

                    if (existing) {
                        // Local tombstone is terminal — never let a stale (pre-delete) cloud copy revive it.
                        // It stays local-only until savePlaceToCloud() successfully pushes the deletion out.
                        if (existing.isDeleted === 1 || existing.isVisited === -1) continue;
                        // This place has its own edit still queued/retrying — don't let a cloud copy that
                        // predates that edit overwrite it out from under the pending upload.
                        if (pendingPlaceIdsNow.has(existing.id)) continue;

                        const updatePayload = { ...fp };
                        delete updatePayload.id;
                        // Firebase deletes a key entirely when it's written as null (there's no stored
                        // "null", only "absent"). savePlaceToCloud() sets createdAt: null for undated
                        // places, so on the way back down that key is simply missing from fp — re-add it
                        // explicitly so the diff below (which only compares keys present in updatePayload)
                        // actually detects and applies "미정" to a device whose local copy still has a date.
                        if (!('createdAt' in fp)) updatePayload.createdAt = null;
                        // Same null-drop issue for endDate: turning a range back into a single day sets
                        // endDate: null locally, Firebase drops the key on write, so it's absent from fp
                        // here too — re-add it explicitly or other devices keep showing the stale range.
                        if (!('endDate' in fp)) updatePayload.endDate = null;
                        // photo/photos are deliberately absent from fp (stripped before this place's own
                        // node was written — see savePlaceToCloud) and must stay absent from updatePayload
                        // too, so Dexie's update() leaves them untouched. They used to be explicitly re-added here
                        // from `existing`, but `existing` is a snapshot taken before this function's own
                        // call, and loadFromCloud()/loadPhotosFromCloud() run concurrently (both fired
                        // unawaited from startCloudSyncLoop) — so this was overwriting a photo
                        // loadPhotosFromCloud() had *just* correctly written with the stale pre-sync value,
                        // silently reverting it back to empty every time any other field also changed.

                        let isDifferent = false;
                        for (const key of Object.keys(updatePayload)) {
                            if (JSON.stringify(existing[key]) !== JSON.stringify(updatePayload[key])) {
                                isDifferent = true;
                                break;
                            }
                        }

                        if (isDifferent) {
                            await db.places.update(existing.id, updatePayload);
                            hasChanges = true;
                        }
                    } else {
                        // Never re-create an entry the cloud marks deleted, or that this session deleted
                        if (fp.isDeleted === 1 || sessionDeletedNames.has(cleanFpName)) continue;
                        const newData = { ...fp };
                        delete newData.id;
                        await db.places.add(newData);
                        hasChanges = true;
                    }
                }

                if (hasChanges) {
                    console.log("[Sync Engine] Local DB updated from cloud diff.");
                    await updateDashboardStats();
                    await renderPlacesList();
                    updateMapMarkers();
                    // Not awaited: on a first load this is the whole photo library, and startup must
                    // not sit on a blank screen until it's done. Photos fill in as they arrive.
                    loadPhotosFromCloud();
                }
            }
        }
    } catch (e) {
        console.error('Firebase load error:', e);
    } finally {
        isDownloading = false;
    }
}

// Standalone trigger to force immediate sync uploads on local edits.
// Pass the changed place's id for any place mutation (add/edit/delete/comment/etc) — that pushes
// only that place's own cloud node (see savePlaceToCloud). Call with no argument only for
// settings-only changes (partner names, API keys) — never for place data.
// Pass `fields` (the place keys this edit actually changed) to have only those written to the cloud;
// omit it to write the whole record (new place, rename, delete, anything unsure).
function triggerSyncUpload(placeId, fields) {
    localMutationTimestamp = Date.now();
    // Survives a reload/close before the upload (or its retry) finishes — see the init comment above.
    localStorage.setItem('aura_pending_mutation_ts', String(localMutationTimestamp));

    if (placeId != null) {
        notePendingPlaceFields(placeId, fields);
        const pending = JSON.parse(localStorage.getItem('aura_pending_place_ids') || '[]');
        if (!pending.includes(placeId)) {
            pending.push(placeId);
            localStorage.setItem('aura_pending_place_ids', JSON.stringify(pending));
        }
        setTimeout(() => savePlaceToCloud(placeId), 50);
    } else {
        localStorage.setItem('aura_pending_settings', '1');
        setTimeout(() => saveSettingsToCloud(), 50);
    }
}

// Removes a place id from the "not yet confirmed uploaded" list once its save actually succeeds.
// Which fields of a pending place still need writing: an array of keys, or "*" for the whole record.
// Kept in localStorage next to the pending ids so a retry after a reload writes the same thing.
function getPendingPlaceFields() {
    try { return JSON.parse(localStorage.getItem('aura_pending_place_fields') || '{}') || {}; } catch (e) { return {}; }
}
function setPendingPlaceFields(map) {
    if (Object.keys(map).length > 0) localStorage.setItem('aura_pending_place_fields', JSON.stringify(map));
    else localStorage.removeItem('aura_pending_place_fields');
}
function notePendingPlaceFields(placeId, fields) {
    const map = getPendingPlaceFields();
    if (!Array.isArray(fields)) {
        map[placeId] = "*";                       // caller didn't say what changed: write everything
    } else if (map[placeId] !== "*") {
        map[placeId] = [...new Set([...(map[placeId] || []), ...fields])];
    }
    setPendingPlaceFields(map);
}

function clearPendingPlaceId(placeId) {
    const fieldMap = getPendingPlaceFields();
    if (placeId in fieldMap) { delete fieldMap[placeId]; setPendingPlaceFields(fieldMap); }
    const pending = JSON.parse(localStorage.getItem('aura_pending_place_ids') || '[]').filter(id => id !== placeId);
    if (pending.length > 0) {
        localStorage.setItem('aura_pending_place_ids', JSON.stringify(pending));
    } else {
        localStorage.removeItem('aura_pending_place_ids');
    }
}

// Same "not yet confirmed uploaded" tracking as aura_pending_place_ids, but for PHOTO uploads
// specifically — kept separate because photos sync on their own path/version marker
// (uploadPhotoToCloud/loadPhotosFromCloud), independent of the place-text save above. Without this,
// a large photo upload (e.g. 20 photos) that's still retrying in the background had no way to stop
// loadPhotosFromCloud()'s next poll from pulling the still-stale cloud copy and overwriting the
// photos this device just added but hasn't confirmed out yet — the exact "photos vanish after
// reopening the app" bug. Persisted to localStorage for the same reload-survival reason as
// aura_pending_place_ids/aura_pending_mutation_ts.
function markPendingPhotoPlaceId(placeId) {
    const pending = JSON.parse(localStorage.getItem('aura_pending_photo_place_ids') || '[]');
    if (!pending.includes(placeId)) {
        pending.push(placeId);
        localStorage.setItem('aura_pending_photo_place_ids', JSON.stringify(pending));
    }
}
function clearPendingPhotoPlaceId(placeId) {
    const pending = JSON.parse(localStorage.getItem('aura_pending_photo_place_ids') || '[]').filter(id => id !== placeId);
    if (pending.length > 0) {
        localStorage.setItem('aura_pending_photo_place_ids', JSON.stringify(pending));
    } else {
        localStorage.removeItem('aura_pending_photo_place_ids');
    }
}
function getPendingPhotoPlaceIds() {
    return new Set(JSON.parse(localStorage.getItem('aura_pending_photo_place_ids') || '[]'));
}

// ── Firebase Photos REST API sync ──
// A failed attempt retries a few times with a short delay — this used to fail silently and
// permanently on any hiccup (a 401 during the rules lockdown, a 400 from the old oversized-payload
// bug, a dropped connection), leaving the place's photo stuck locally with nothing to show it was
// ever lost. Real place: 한국전통문화대학교's photo never reached the cloud at all until this was added.
// Each upload replaces the place's whole cloud photo list, and a failed one retries later with the list
// it captured. If the person saved again in between (a newer list, already uploaded), the old retry
// would land afterwards and put the OLDER, smaller list back over it. Every call takes a sequence number
// for its place and a retry gives up as soon as a newer call exists.
const photoUploadSeq = new Map();
async function uploadPhotoToCloud(placeIdOrName, base64ImagesArray, attempt = 1, seq = null) {
    if (!syncRoomId) return;
    if (seq === null) {
        seq = (photoUploadSeq.get(placeIdOrName) || 0) + 1;
        photoUploadSeq.set(placeIdOrName, seq);
    } else if (photoUploadSeq.get(placeIdOrName) !== seq) {
        console.warn('[Photo Sync] Dropping a stale retry — a newer photo save for this place superseded it.');
        return;
    }
    const MAX_ATTEMPTS = 4;
    // Only numeric place ids participate in the pending-photo guard (see markPendingPhotoPlaceId) —
    // every real call site passes one; a bare name string (no local place row) has nothing for
    // loadPhotosFromCloud() to protect anyway.
    const placeId = typeof placeIdOrName === 'number' ? placeIdOrName : null;
    if (placeId != null && attempt === 1) markPendingPhotoPlaceId(placeId);
    try {
        let placeKey = placeIdOrName;
        if (typeof placeIdOrName === 'number') {
            const p = await db.places.get(placeIdOrName);
            if (p && p.name) placeKey = p.name.trim().toLowerCase().replace(/[/\\?%*:|"<>. ]/g, "_");
        } else if (typeof placeIdOrName === 'string') {
            placeKey = placeIdOrName.trim().toLowerCase().replace(/[/\\?%*:|"<>. ]/g, "_");
        }

        const ts = Date.now();
        // print=silent — Firebase otherwise echoes the written value back in the response, which
        // for a PUT of image data means downloading the photo a second time for nothing. We verify
        // the write with our own read-back below instead (see "double-check" comment further down).
        const url = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photos/${encodeURIComponent(placeKey)}.json?print=silent`;

        // No photos left (last one deleted) — clear the cloud node instead of no-op'ing, otherwise
        // the stale non-empty entry survives and the next loadPhotosFromCloud() poll restores it.
        const isDelete = !base64ImagesArray || base64ImagesArray.length === 0;
        let mainOk;
        if (isDelete) {
            const r = await fetch(url, { method: 'DELETE' });
            mainOk = r.ok;
        } else {
            const body = JSON.stringify({
                img: base64ImagesArray[0] || "",
                imgList: base64ImagesArray,
                ts
            });
            const r = await fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body
            });
            mainOk = r.ok;
        }

        if (!mainOk) throw new Error('photo write failed');

        // Double-check the write actually landed instead of trusting a 200 alone — Firebase can
        // return ok on a request that got truncated/rejected server-side for size, and a large
        // multi-photo PUT (e.g. ~20 photos on one place) is exactly the payload most likely to hit
        // that. Read the node back and confirm the photo count round-tripped before declaring success;
        // a mismatch is treated as a failed attempt and retried like any other failure.
        if (!isDelete) {
            const verifyResp = await fetch(`${url.split('?')[0]}?t=${Date.now()}`, { cache: 'no-store' });
            if (!verifyResp.ok) throw new Error('photo verify fetch failed');
            const verifyData = await verifyResp.json();
            const verifyCount = verifyData && Array.isArray(verifyData.imgList) ? verifyData.imgList.length : 0;
            if (!verifyData || verifyData.ts !== ts || verifyCount !== base64ImagesArray.length) {
                throw new Error(`photo verify mismatch (expected ${base64ImagesArray.length}, got ${verifyCount})`);
            }
        }

        // Per-place version index (just a number, no image bytes) so other devices can tell WHICH
        // place changed without downloading every place's photos to find out — lets
        // loadPhotosFromCloud() fetch only that one place instead of the whole library.
        const versionsEntryUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photoVersions/${encodeURIComponent(placeKey)}.json?print=silent`;
        await fetch(versionsEntryUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ts)
        });

        // Cheap top-level marker so devices can skip even the photoVersions map when nothing changed.
        const versionUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photosVersion.json?print=silent`;
        await fetch(versionUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ts)
        });
        // This device already has the change it just made — remember the version now so its own
        // next poll doesn't immediately re-download the photo library it just uploaded.
        setLastKnownPhotosVersion(ts);
        if (placeId != null) {
            clearPendingPhotoPlaceId(placeId);
            // This device just uploaded exactly these photos; record that version on the row too, or the
            // next photo poll sees "cloud version != local version" and downloads this place's whole
            // photo list back down just to find out it's identical.
            if (!isDelete) await db.places.update(placeId, { photoVersion: ts });
        }
    } catch (e) {
        console.error(`[Photo Sync] Save failed (attempt ${attempt}/${MAX_ATTEMPTS}):`, e);
        if (attempt < MAX_ATTEMPTS) {
            setTimeout(() => uploadPhotoToCloud(placeIdOrName, base64ImagesArray, attempt + 1, seq), 3000 * attempt);
        } else {
            console.error('[Photo Sync] Giving up after max retries — photo stayed local-only.');
            // Surface this instead of failing silently — a couple otherwise has no way to know a
            // photo upload never made it to the cloud until it's already gone after a reload.
            // The pending-photo flag stays set (not cleared here) so loadPhotosFromCloud() keeps
            // refusing to overwrite this place's local photos with the stale cloud copy, and this
            // device's own next successful edit/retry gets another chance to push it out.
            showToast("사진 동기화에 실패했어요. 인터넷 연결을 확인 후 다시 시도해주세요 😢", "danger");
        }
    }
}

// A first load on a new device/origin pulls the whole photo library (80MB+ in the couple's room), which
// takes minutes on a phone connection. loadFromCloud() no longer waits for it, so the 45s poller (or a
// second loadFromCloud) can easily start another pass while one is still running — don't let two
// passes download the same places at once. And show photos as they arrive instead of all at the end.
let photoLoadInFlight = false;
let photoProgressTimer = null;
function schedulePlacesRefresh() {
    clearTimeout(photoProgressTimer);
    photoProgressTimer = setTimeout(() => renderPlacesList(), 1500);
}

// A place's photos are stored in the cloud as ONE list, and every photo add/remove uploads this
// device's whole list over it — last write wins. That's only safe if this device's list IS the cloud's
// current list. It isn't while photos are still downloading (the app shows the card before they all
// arrive), nor when another device changed the photos since this one last synced; saving then
// silently replaces the cloud's list with a partial or stale one and the missing photos are gone for
// good. So before replacing a place's cloud photo list, check that the version this device last
// synced for the place is still the cloud's. Returns a message for the person when it isn't (the
// caller must stop without writing anything), or null when it's safe to go ahead.
async function photoBaselineProblem(place) {
    if (!syncRoomId || !place) return null;
    if (photoLoadInFlight) {
        return "사진을 아직 내려받는 중이에요. 다 받은 뒤에 다시 시도해주세요. (그대로 저장하면 클라우드의 사진이 사라질 수 있어요)";
    }
    let remoteTs;
    for (let attempt = 1; ; attempt++) {
        try {
            remoteTs = await fetchJsonWithTimeout(
                `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photoVersions/${encodeURIComponent(placeNameKey(place.name))}.json?t=${Date.now()}`,
                15000
            );
            break;
        } catch (e) {
            console.warn(`[Photo Sync] Version check failed (attempt ${attempt}):`, e.message);
            const status = (/^HTTP (\d+)/.exec(e.message || "") || [])[1];
            if (status === "401") return "로그인이 만료돼서 사진을 저장하지 못했어요. 앱을 완전히 닫았다가 다시 열고 시도해주세요.";
            if (status && status < "500") return `클라우드가 사진 확인을 거절했어요 (오류 ${status}). 장소 이름에 # $ [ ] 기호가 있으면 빼고 다시 시도해주세요.`;
            if (attempt >= 2) return "클라우드의 사진 상태를 확인하지 못했어요. 인터넷 연결을 확인하고 다시 시도해주세요.";
        }
    }
    if (!remoteTs) return null;                       // the cloud has no photos for this place yet
    if (place.photoVersion === remoteTs) return null; // this device's list is exactly the cloud's
    return "이 기기의 사진 목록이 클라우드와 달라요 (다른 기기에서 사진이 바뀌었거나 아직 다 받지 못했어요). 그대로 저장하면 클라우드의 사진이 사라질 수 있어서 막았어요. 최신 사진을 받아오는 중이니 잠시 후 다시 시도해주세요.";
}

// After a blocked save: make sure the missing/stale photos actually get fetched (clearing the
// "photos are current" marker forces a per-place pass instead of an early return).
function kickPhotoResync() {
    lastKnownPhotosVersion = 0;
    localStorage.removeItem(photosVersionStorageKey());
    loadPhotosFromCloud();
}

// ── Photo download: one photo per request, resumable, with visible progress ───────────────────────
// A place's photos used to come down as ONE request for the whole list (the biggest place is 84 photos,
// ~19MB). On a weak LTE connection a single request that size often dies partway, the whole place
// restarted from zero on the next try, and since the place never finished nothing ever marked photos as
// up to date — so the phone kept retrying (and hogging the connection) forever, with no sign of it.
// Now each photo is its own ~200KB request. Every photo that arrives is saved right away in a small
// separate IndexedDB (so closing the app or losing signal only costs the photo in flight, and the next
// launch continues where this one stopped), and the count is shown on screen.
const photoPartsDb = new Dexie("AuraPhotoPartsDB");
photoPartsDb.version(1).stores({ parts: "key" });

async function fetchJsonWithTimeout(url, ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        const r = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!r.ok) throw new Error("HTTP " + r.status);
        return await r.json();
    } finally {
        clearTimeout(timer);
    }
}

async function fetchPhotoPart(url) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            return await fetchJsonWithTimeout(url, 40000);
        } catch (e) {
            lastErr = e;
            await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
        }
    }
    throw lastErr;
}

// Photos requested at once. Many small requests are latency-bound, so a few in parallel is much
// faster than one at a time; more than ~6 per host doesn't help a browser and just starves the rest of
// the page on a slow link.
const PHOTO_DOWNLOAD_CONCURRENCY = 6;

const photoSyncProgress = { total: 0, done: 0, bytes: 0, startedAt: 0, lastLogged: 0 };

function updatePhotoSyncBanner() {
    let el = document.getElementById("photo-sync-progress");
    // Only worth showing for a real batch; one newly added photo shouldn't flash a banner.
    if (photoSyncProgress.total - photoSyncProgress.done <= 0 || photoSyncProgress.total < 10) {
        if (el) el.remove();
        return;
    }
    if (!el) {
        el = document.createElement("div");
        el.id = "photo-sync-progress";
        el.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:78px;z-index:9000;background:rgba(40,40,40,.88);color:#fff;font-size:12px;padding:6px 12px;border-radius:999px;pointer-events:none;white-space:nowrap";
        document.body.appendChild(el);
    }
    const pct = Math.round(photoSyncProgress.done * 100 / photoSyncProgress.total);
    el.textContent = `📷 사진 내려받는 중 ${photoSyncProgress.done}/${photoSyncProgress.total} (${pct}%)`;
}

function tickPhotoSync(bytes) {
    photoSyncProgress.done++;
    photoSyncProgress.bytes += bytes;
    updatePhotoSyncBanner();
    if (photoSyncProgress.done - photoSyncProgress.lastLogged >= 20) {
        photoSyncProgress.lastLogged = photoSyncProgress.done;
        const sec = Math.max(1, Math.round((Date.now() - photoSyncProgress.startedAt) / 1000));
        const mb = photoSyncProgress.bytes / 1048576;
        window.auraDbg(`사진 ${photoSyncProgress.done}/${photoSyncProgress.total} · ${mb.toFixed(1)}MB · ${sec}초 · ${(mb * 1024 / sec).toFixed(0)}KB/s`);
    }
}

// What does the cloud hold for this place, and how much of it do we already have saved from an
// earlier, interrupted attempt at this same version?
async function planPlacePhotoDownload(nameKey, remoteTs) {
    const base = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photos/${encodeURIComponent(nameKey)}`;
    const shallow = await fetchJsonWithTimeout(`${base}/imgList.json?shallow=true&t=${Date.now()}`, 20000);
    let indexes = [];
    if (shallow && typeof shallow === "object") {
        indexes = Object.keys(shallow).map(Number).filter(Number.isInteger).sort((a, b) => a - b).map(String);
    }
    const partPrefix = `${syncRoomId}|${nameKey}|${remoteTs}|`;
    const held = new Map();
    (await photoPartsDb.parts.where("key").startsWith(partPrefix).toArray())
        .forEach(r => held.set(r.key.slice(partPrefix.length), r.data));
    return { base, nameKey, remoteTs, indexes, partPrefix, held };
}

// Returns the place's full photo list, or null if any photo couldn't be fetched yet (what did arrive
// stays saved, so the next attempt only fetches the rest).
async function downloadPlacePhotos(plan) {
    const { base, indexes, partPrefix, held } = plan;

    // Older nodes store a single photo as `img` with no list.
    if (indexes.length === 0) {
        const single = await fetchPhotoPart(`${base}/img.json?t=${Date.now()}`);
        if (typeof single === "string" && single) {
            tickPhotoSync(single.length);
            return [single];
        }
        return [];
    }

    const todo = indexes.filter(i => !held.has(i));
    let nextIdx = 0, incomplete = false;
    const worker = async () => {
        while (!incomplete && nextIdx < todo.length) {
            const i = todo[nextIdx++];
            try {
                const data = await fetchPhotoPart(`${base}/imgList/${i}.json?t=${Date.now()}`);
                if (typeof data !== "string" || !data) throw new Error("empty photo " + i);
                held.set(i, data);
                await photoPartsDb.parts.put({ key: partPrefix + i, data });
                tickPhotoSync(data.length);
            } catch (e) {
                console.warn(`[Photo Sync] ${plan.nameKey} photo ${i} failed, will resume later:`, e);
                incomplete = true;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(PHOTO_DOWNLOAD_CONCURRENCY, todo.length) }, worker));
    if (incomplete) return null;

    const list = indexes.map(i => held.get(i));
    // Whole place assembled — the saved pieces have done their job.
    await photoPartsDb.parts.where("key").startsWith(`${syncRoomId}|${plan.nameKey}|`).delete();
    return list;
}

// A photo upload that gave up (weak signal, app closed mid-upload) leaves the place marked pending and
// its photos only on this device — and loadPhotosFromCloud() deliberately skips pending places, so
// nothing ever retried them. Retry them at startup, but only when this device's list is still based on
// the cloud's current version (photoBaselineProblem); if another device changed the photos meanwhile,
// leave it pending rather than overwrite theirs.
async function flushPendingPhotoUploads() {
    if (!syncRoomId) return;
    for (const id of [...getPendingPhotoPlaceIds()]) {
        try {
            const place = await db.places.get(id);
            if (!place) { clearPendingPhotoPlaceId(id); continue; }
            const problem = await photoBaselineProblem(place);
            if (problem) {
                console.warn(`[Photo Sync] Not retrying pending photos for '${place.name}': ${problem}`);
                continue;
            }
            window.auraDbg(`끝나지 않은 사진 업로드 이어서 올리는 중: ${place.name}`);
            await uploadPhotoToCloud(id, place.photos || (place.photo ? [place.photo] : []));
        } catch (e) {
            console.warn('[Photo Sync] Pending photo retry failed:', e);
        }
    }
}

async function loadPhotosFromCloud() {
    if (!syncRoomId) return;
    // Same pending-edit guard as loadFromCloud() — a local photo add/delete not yet confirmed
    // uploaded shouldn't be clobbered by a stale cloud snapshot pulled in the meantime.
    if (localMutationTimestamp > lastSyncedTimestamp) return;
    if (photoLoadInFlight) return;
    photoLoadInFlight = true;
    try {
        // Cheap check first (a few bytes) — skip everything else when nothing changed since our
        // last pull. This is what was blowing through Firebase's download quota: every device
        // re-fetched every photo, every 10 seconds, forever.
        const versionUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photosVersion.json?t=${Date.now()}`;
        const versionResp = await fetch(versionUrl, { cache: 'no-store' });
        // Recorded only AFTER every place below has downloaded. It used to be recorded right here,
        // before any photo arrived, so closing/reloading the app partway through a slow download left
        // "photos are up to date" on record with half of them missing — and nothing ever fetched the
        // rest. (Each place's own photoVersion still lets a retry skip the ones already done.)
        let versionToRecord;
        if (versionResp.ok) {
            const remoteVersion = await versionResp.json();
            if (remoteVersion && remoteVersion === lastKnownPhotosVersion) return;
            versionToRecord = remoteVersion;
        }
        let allPlacesFetched = true;

        // Second cheap check: a placeKey -> timestamp map (numbers only, no image bytes) tells us
        // exactly WHICH place changed, so only that place's actual photos get downloaded below —
        // "낱장으로" instead of re-pulling the whole photo library on every change.
        const versionsUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photoVersions.json?t=${Date.now()}`;
        const versionsResp = await fetch(versionsUrl, { cache: 'no-store' });
        if (!versionsResp.ok) return;
        const remoteVersions = await versionsResp.json();
        if (!remoteVersions || typeof remoteVersions !== 'object') return;

        const places = await getPlaces();
        let changed = false;
        // A place with a photo upload still in flight/retrying (see uploadPhotoToCloud) must never
        // be overwritten by this pull — its local photos are newer than whatever the cloud has right
        // now, even though the coarse localMutationTimestamp/lastSyncedTimestamp guard above may have
        // already been satisfied by an unrelated, already-confirmed place-text save.
        const pendingPhotoPlaceIdsNow = getPendingPhotoPlaceIds();

        // Which places have photos we don't have yet? Newest visits first, so the cards at the top of
        // the list fill in before the older ones.
        const work = [];
        for (const place of places) {
            if (pendingPhotoPlaceIdsNow.has(place.id)) continue;
            const cleanName = (place.name || "").trim().toLowerCase();
            const nameKey = cleanName.replace(/[/\\?%*:|"<>. ]/g, "_");
            const encodedKey = encodeURIComponent(nameKey);
            const remoteTs = remoteVersions[nameKey] ?? remoteVersions[encodedKey] ?? remoteVersions[cleanName] ?? remoteVersions[place.id];
            if (!remoteTs || place.photoVersion === remoteTs) continue;
            work.push({ place, nameKey, remoteTs });
        }
        work.sort((a, b) => parseAnyDate(b.place.createdAt || b.place.date) - parseAnyDate(a.place.createdAt || a.place.date));

        // Size up the whole batch first (a tiny request per place) so progress can say "120/404".
        let planCursor = 0;
        await Promise.all(Array.from({ length: Math.min(6, work.length) }, async () => {
            while (planCursor < work.length) {
                const item = work[planCursor++];
                try {
                    item.plan = await planPlacePhotoDownload(item.nameKey, item.remoteTs);
                } catch (e) {
                    console.warn(`[Photo Sync] couldn't size up ${item.nameKey}:`, e);
                    allPlacesFetched = false;
                }
            }
        }));
        const plans = work.filter(item => item.plan);

        photoSyncProgress.total = plans.reduce((n, it) => n + Math.max(1, it.plan.indexes.length), 0);
        photoSyncProgress.done = plans.reduce((n, it) => n + it.plan.held.size, 0);
        photoSyncProgress.bytes = 0;
        photoSyncProgress.lastLogged = photoSyncProgress.done;
        photoSyncProgress.startedAt = Date.now();
        if (plans.length > 0) {
            window.auraDbg(`사진 받기 시작: ${plans.length}곳, ${photoSyncProgress.total}장 (기기에 이미 받아둔 조각 ${photoSyncProgress.done}장)`);
            updatePhotoSyncBanner();
        }

        // Two places in a row failing means the connection is bad, not that one place is special:
        // stop here (what arrived is saved) instead of burning minutes retrying every remaining place.
        let consecutiveFailedPlaces = 0;
        for (const item of plans) {
            const { place, remoteTs } = item;
            let serverImgList;
            try {
                serverImgList = await downloadPlacePhotos(item.plan);
            } catch (e) {
                console.warn(`[Photo Sync] ${item.nameKey} failed:`, e);
                serverImgList = null;
            }
            if (serverImgList === null) {
                allPlacesFetched = false;
                if (++consecutiveFailedPlaces >= 2) break;
                continue;
            }
            consecutiveFailedPlaces = 0;

            const localImgList = place.photos || (place.photo ? [place.photo] : []);
            const sameAsLocal = serverImgList.length === localImgList.length && serverImgList.every((s, i) => s === localImgList[i]);

            if (serverImgList.length > 0 && !sameAsLocal) {
                await db.places.update(place.id, {
                    photo: serverImgList[0] || "",
                    photos: serverImgList,
                    photoVersion: remoteTs
                });
                changed = true;
                schedulePlacesRefresh();
            } else {
                // Content already matches — just remember the version so this place isn't re-fetched every poll.
                await db.places.update(place.id, { photoVersion: remoteTs });
            }
        }

        if (plans.length > 0) {
            const sec = Math.round((Date.now() - photoSyncProgress.startedAt) / 1000);
            window.auraDbg(allPlacesFetched
                ? `사진 받기 끝: ${photoSyncProgress.done}/${photoSyncProgress.total}장, ${(photoSyncProgress.bytes / 1048576).toFixed(1)}MB, ${sec}초`
                : `사진 받기 중단(다음에 이어받음): ${photoSyncProgress.done}/${photoSyncProgress.total}장`);
        }

        if (allPlacesFetched && versionToRecord !== undefined) setLastKnownPhotosVersion(versionToRecord);

        if (changed) {
            console.log("[Photo Sync] Photos successfully synchronized across devices.");
            clearTimeout(photoProgressTimer);
            await renderPlacesList();
            if (currentActiveTab === "gallery") {
                renderGallery();
            }
        }
    } catch (e) {
        console.error('[Photo Sync] Load failed:', e);
    } finally {
        photoLoadInFlight = false;
        photoSyncProgress.total = 0;
        photoSyncProgress.done = 0;
        updatePhotoSyncBanner();
    }
}

// ── Memory gallery photos (the dashboard's "우리의 러블리 메모리" widget) ──
// Same anti-pattern as place photos used to have: this used to be embedded whole in every
// placesData save/load, so any unrelated edit re-downloaded the entire gallery as base64.
// Synced through its own path with its own version marker instead, same as place photos.
async function uploadMemoryPhotosToCloud() {
    if (!syncRoomId) return;
    try {
        const ts = Date.now();
        const url = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/memoryPhotos.json?print=silent`;
        await fetch(url, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(customMemoryPhotos)
        });

        const versionUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/memoryPhotosVersion.json?print=silent`;
        await fetch(versionUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ts)
        });
        // Avoid immediately re-downloading the gallery this device just uploaded.
        setLastKnownMemoryPhotosVersion(ts);
    } catch (e) {
        console.error('[Memory Photos Sync] Save failed:', e);
    }
}

async function loadMemoryPhotosFromCloud() {
    if (!syncRoomId) return;
    if (localMutationTimestamp > lastSyncedTimestamp) return;
    try {
        const versionUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/memoryPhotosVersion.json?t=${Date.now()}`;
        const versionResp = await fetch(versionUrl, { cache: 'no-store' });
        if (!versionResp.ok) return;
        const remoteVersion = await versionResp.json();
        if (remoteVersion && remoteVersion === lastKnownMemoryPhotosVersion) return;
        if (remoteVersion) setLastKnownMemoryPhotosVersion(remoteVersion);

        const url = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/memoryPhotos.json?t=${Date.now()}`;
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) return;
        const cloudMemories = await response.json();

        // No version marker exists yet (data predates this versioning scheme, or a write was
        // interrupted before the marker was set) — self-heal by writing one now, so every poll
        // after this one (on any device) has something to compare against instead of unconditionally
        // re-downloading the whole gallery forever.
        if (!remoteVersion) {
            const healedVersion = Date.now();
            fetch(`${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/memoryPhotosVersion.json?print=silent`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(healedVersion)
            }).catch(() => {});
            setLastKnownMemoryPhotosVersion(healedVersion);
        }

        if (!Array.isArray(cloudMemories) || cloudMemories.length === 0) return;
        if (JSON.stringify(customMemoryPhotos) === JSON.stringify(cloudMemories)) return;

        customMemoryPhotos = cloudMemories;
        persistMemoryPhotosLocally();
        await renderLovelyMemoryGallery();
    } catch (e) {
        console.error('[Memory Photos Sync] Load failed:', e);
    }
}

// Checks every local place's photo directly against the cloud, bypassing the photoVersions index
// entirely. loadPhotosFromCloud()'s normal per-place diffing depends on that index existing for a
// place — if a place's entry was never written into it (e.g. its photo was uploaded before this
// versioning scheme existed, or a write silently failed), that place is invisible to the version
// check forever and its photo never syncs, even though the actual /photos/{key} data is fine. This
// is a deliberate one-time full check — acceptable cost for an explicit, rare, user-triggered action.
async function forceResyncAllPlacePhotos() {
    if (!syncRoomId) return;
    const places = await db.places.toArray();
    let changed = false;
    const pendingPhotoPlaceIdsNow = getPendingPhotoPlaceIds();
    for (const place of places) {
        if (place.isDeleted === 1 || place.isVisited === -1) continue;
        if (pendingPhotoPlaceIdsNow.has(place.id)) continue;
        const nameKey = (place.name || "").trim().toLowerCase().replace(/[/\\?%*:|"<>. ]/g, "_");
        if (!nameKey) continue;
        try {
            const photoUrl = `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}/photos/${encodeURIComponent(nameKey)}.json?t=${Date.now()}`;
            const resp = await fetch(photoUrl, { cache: 'no-store' });
            if (!resp.ok) continue;
            const entry = await resp.json();
            const serverImgList = entry ? (entry.imgList || (entry.img ? [entry.img] : [])) : [];
            const localImgList = place.photos || (place.photo ? [place.photo] : []);
            if (JSON.stringify(serverImgList) !== JSON.stringify(localImgList)) {
                await db.places.update(place.id, {
                    photo: serverImgList[0] || "",
                    photos: serverImgList,
                    photoVersion: entry ? entry.ts : undefined
                });
                changed = true;
            }
        } catch (e) {
            console.error(`[Force Sync] Photo check failed for '${place.name}':`, e);
        }
    }
    return changed;
}

// Manual "지금 클라우드와 강제 동기화" button — for troubleshooting when another device's edit
// (place, photo, or memory gallery) isn't showing up. Resets the cheap "did anything change"
// markers so the next check can't short-circuit on a stale cached version, then re-runs all sync
// paths plus a full per-place photo check that bypasses the photoVersions index. Does NOT touch
// localMutationTimestamp, so an unconfirmed local edit is still protected.
window.forceCloudSync = async function() {
    if (!syncRoomId) {
        showToast("동기화 룸이 설정되어 있지 않습니다.", "warning");
        return;
    }
    showToast("클라우드와 강제 동기화 중... 🔄", "info");
    lastSyncedTimestamp = 0;
    setLastKnownPhotosVersion(0);
    setLastKnownMemoryPhotosVersion(0);
    try {
        await loadFromCloud();
        await forceResyncAllPlacePhotos();
        await loadMemoryPhotosFromCloud();
        if (typeof syncCreations === "function") await syncCreations(true); // studio.js
        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();
        if (currentActiveTab === "gallery") renderGallery();
        showToast("동기화 확인이 끝났습니다! 💖", "success");
    } catch (e) {
        console.error('[Force Sync] Failed:', e);
        showToast("동기화 중 오류가 발생했습니다: " + e.message, "danger");
    }
};

// 13. AI 플래너 — the planner itself is course.js (날씨 맞춤 코스); what stays here is the API-key
// banner, the JSON cleaner and the map/wishlist helpers its course cards call.
function checkApiKeyAlert() {
    const warning = document.getElementById("api-key-warning");
    if (!geminiApiKey) {
        warning.classList.remove("hidden");
    } else {
        warning.classList.add("hidden");
    }
}

function cleanAndParseJSON(rawText) {
    let cleanText = rawText.trim();
    if (cleanText.startsWith("```json")) {
        cleanText = cleanText.substring(7);
    }
    if (cleanText.startsWith("```")) {
        cleanText = cleanText.substring(3);
    }
    if (cleanText.endsWith("```")) {
        cleanText = cleanText.substring(0, cleanText.length - 3);
    }
    return JSON.parse(cleanText.trim());
}

// Course places keyed by their card's id (course.js fills it) — looked up by both the per-place "지도에서
// 보기" buttons and the save-to-wishlist flow, instead of round-tripping the whole array through an
// encodeURIComponent(JSON.stringify(...)) onclick attribute.
const aiCoursePlacesStore = {};

// Separate from naverMarkers[]/leafletMarkersGroup and from festivalTempMarker so a course-place pin
// isn't wiped by updateMapMarkers() and doesn't fight the festival panel's own temp marker.
let aiCourseTempMarker = null;

window.viewCoursePlaceOnMap = function(courseId, idx) {
    const places = aiCoursePlacesStore[courseId];
    const place = places && places[idx];
    if (!place || typeof place.lat !== "number" || typeof place.lng !== "number") return;

    switchTab("dashboard");
    const mapEl = document.getElementById("map");
    if (mapEl) mapEl.scrollIntoView({ behavior: "smooth", block: "center" });

    const backBtn = document.getElementById("btn-back-to-ai-planner");
    if (backBtn) backBtn.classList.remove("hidden");

    setTimeout(() => {
        if (aiCourseTempMarker) {
            if (aiCourseTempMarker.setMap) aiCourseTempMarker.setMap(null);
            else aiCourseTempMarker.remove();
            aiCourseTempMarker = null;
        }

        const popupHtml = `
            <div style="padding:10px; font-family:var(--font-body); min-width:160px; max-width:220px; background:white; border-radius:12px; border:1px solid rgba(255,112,150,0.15);">
                <strong style="font-size:0.9rem; color:var(--color-text-high);">${escapeHtml(place.name)}</strong>
                <div style="font-size:0.7rem; color:var(--color-primary); margin-top:2px;">${escapeHtml(place.category)}</div>
                <p style="font-size:0.75rem; color:var(--color-text-med); margin:4px 0 0 0;">${escapeHtml(place.address)}</p>
            </div>
        `;

        if (isNaverMapActive && map) {
            const pos = new naver.maps.LatLng(place.lat, place.lng);
            const marker = new naver.maps.Marker({
                position: pos,
                map: map,
                icon: {
                    content: `<div style="background-color:#FF6584; width:16px; height:16px; border-radius:50%; border:2px solid white; box-shadow:0 2px 8px rgba(255,101,132,0.45); transform:translate(-8px, -8px);"></div>`,
                    anchor: new naver.maps.Point(8, 8)
                }
            });
            const infowindow = new naver.maps.InfoWindow({
                content: popupHtml,
                borderWidth: 0,
                backgroundColor: "transparent",
                pixelOffset: new naver.maps.Point(0, -8)
            });
            if (activeInfoWindow) activeInfoWindow.close();
            infowindow.open(map, marker);
            activeInfoWindow = infowindow;
            map.setCenter(pos);
            map.setZoom(16);
            aiCourseTempMarker = marker;
        } else if (map) {
            const customIcon = L.divIcon({
                className: 'custom-map-marker',
                html: `<div style="background-color:#FF6584; width:14px; height:14px; border-radius:50%; border:2px solid white; box-shadow:0 0 8px rgba(255,101,132,0.45);"></div>`,
                iconSize: [14, 14],
                iconAnchor: [7, 7]
            });
            const marker = L.marker([place.lat, place.lng], { icon: customIcon }).addTo(map).bindPopup(popupHtml).openPopup();
            map.setView([place.lat, place.lng], 16);
            aiCourseTempMarker = marker;
        }

        showToast(`'${place.name}' 위치로 러브 맵이 이동했습니다! 📍`, "success");
    }, 300);
};

// "뒤로가기" — returns to the AI 플래너 tab; switchTab() only toggles a CSS class, so the course
// cards are still there.
window.backToAIPlannerFromMap = function() {
    const backBtn = document.getElementById("btn-back-to-ai-planner");
    if (backBtn) backBtn.classList.add("hidden");
    switchTab("ai-planner");
};

// Holds whatever set of AI-course places the open date modal is about to save — either the full
// course (openCourseSaveDateModal) or a single place (openSinglePlaceSaveDateModal). Both flows share
// the same modal/confirm handler since saving is otherwise identical either way.
let pendingSavePlaces = null;

function openCourseDateModalCommon() {
    const dateInput = document.getElementById("course-save-date-input");
    if (dateInput) {
        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, "0");
        const dd = String(today.getDate()).padStart(2, "0");
        dateInput.value = `${yyyy}-${mm}-${dd}`;
    }
    const modal = document.getElementById("modal-course-save-date");
    if (modal) modal.classList.add("active");
}

window.openCourseSaveDateModal = function(courseId) {
    const places = aiCoursePlacesStore[courseId];
    if (!places) return;
    pendingSavePlaces = places;
    openCourseDateModalCommon();
};

window.openSinglePlaceSaveDateModal = function(courseId, idx) {
    const places = aiCoursePlacesStore[courseId];
    const place = places && places[idx];
    if (!place) return;
    pendingSavePlaces = [place];
    openCourseDateModalCommon();
};

window.closeCourseSaveDateModal = function() {
    const modal = document.getElementById("modal-course-save-date");
    if (modal) modal.classList.remove("active");
    pendingSavePlaces = null;
};

window.confirmSaveAICourseToWishlist = async function() {
    const places = pendingSavePlaces;
    if (!places) { closeCourseSaveDateModal(); return; }

    const dateInput = document.getElementById("course-save-date-input");
    const chosenDate = dateInputToStored(dateInput ? dateInput.value : "") || new Date().toISOString();

    closeCourseSaveDateModal();

    let savedCount = 0;
    try {
        const newIds = [];
        for(const place of places) {
            const newId = await db.places.add({
                name: place.name,
                category: place.category || "Other",
                url: "",
                lat: place.lat || (37.5665 + (Math.random() - 0.5) * 0.02),
                lng: place.lng || (126.9780 + (Math.random() - 0.5) * 0.02),
                priority: "medium",
                // notes is what wishlist/visited cards render as "주소" everywhere else in the app —
                // it must hold only the address, not the AI's atmosphere description (place.notes).
                notes: place.address || "",
                isVisited: 0,
                review: "",
                peopleCount: 2,
                photo: "",
                createdAt: chosenDate
            });
            newIds.push(newId);
            savedCount++;
        }

        const successMsg = places.length === 1
            ? `'${places[0].name}'을(를) 위시리스트에 담았습니다! 💖`
            : `${savedCount}개의 데이트 코스가 보관함(위시리스트)에 추가되었습니다!`;
        showToast(successMsg, "success");
        await updateDashboardStats();
        await renderPlacesList();
        updateMapMarkers();
        newIds.forEach(id => triggerSyncUpload(id));
        switchTab("wishlist");
    } catch(err) {
        showToast("코스 저장 실패: " + err.message, "danger");
    }
};

// 14. Settings Logic
async function saveSettings() {
    // Keys have their own save (auraSaveRoomKeys); the map keys are built in / come from the room.
    const partnerAVal = document.getElementById("settings-partner-a-name").value.trim() || "SH";
    const partnerBVal = document.getElementById("settings-partner-b-name").value.trim() || "SA";
    const syncRoomVal = sanitizeRoomId(document.getElementById("settings-sync-room-id").value.trim());
    const firebaseUrInput = document.getElementById("settings-firebase-url").value.trim();
    const firebaseUrVal = normalizeFirebaseDbUrl(firebaseUrInput);
    if (firebaseUrInput && !firebaseUrVal) {
        showToast("Firebase Database URL은 https://...firebasedatabase.app 또는 https://...firebaseio.com 주소만 쓸 수 있어요. 비워 두면 기본 DB를 씁니다.", "warning");
        return;
    }
    document.getElementById("settings-firebase-url").value = firebaseUrVal;
    const coupleDatesVal = readCoupleDateSettings();
    if (!coupleDatesVal) return;

    localStorage.setItem("aura_partner_a_name", partnerAVal);
    localStorage.setItem("aura_partner_b_name", partnerBVal);
    localStorage.setItem("aura_sync_room_id", syncRoomVal);
    localStorage.setItem("aura_firebase_url", firebaseUrVal);
    
    partnerAName = partnerAVal;
    partnerBName = partnerBVal;
    const roomChanged = syncRoomId !== syncRoomVal;
    syncRoomId = syncRoomVal;
    customFirebaseUrl = firebaseUrVal;

    if (roomChanged) {
        // Memory gallery / photo-version caches are keyed by room (see memoryPhotosStorageKey etc.) —
        // reload them for the new room now, otherwise the widget keeps showing the old room's photos
        // until a cloud poll happens to overwrite it.
        customMemoryPhotos = getStoredMemoryPhotos();
        lastKnownMemoryPhotosVersion = parseInt(localStorage.getItem(memoryPhotosVersionStorageKey()) || '0', 10) || 0;
        lastKnownPhotosVersion = parseInt(localStorage.getItem(photosVersionStorageKey()) || '0', 10) || 0;
        // The local places table isn't room-scoped, so the old room's places/photos must go too (and
        // the new room's pulled in), or they keep showing under the new room — this includes the
        // photos the memory widget collects from visited places.
        if (await ensureLocalDbMatchesRoom()) {
            await updateDashboardStats();
            await renderPlacesList();
            await renderCalendar();
            loadFromCloud();
        }
        await renderLovelyMemoryGallery();
    }

    // After a room switch this writes the form's dates into the NEW room — the form showed the old
    // room's values, which is what the person just chose to save.
    storeCoupleDates(coupleDatesVal);
    fillCoupleDateSettings();
    await renderCalendar();

    updatePartnerNamesUI();

    showToast("AURA 환경 설정이 안전하게 저장되었습니다 💖", "success");
    checkApiKeyAlert();
    await updateDashboardStats();
    await renderPlacesList();
    
    // Dynamic map reload if client ID changed
    if (naverClientId) {
        loadNaverMapScript(naverClientId);
    } else {
        initLeafletMap();
    }

    if (kakaoApiKey) {
        loadKakaoPlacesScript(kakaoApiKey);
    }
    
    // Push first, then restart the loop: startCloudSyncLoop() pulls right away, and that pull must
    // already see this save as a pending local edit (localMutationTimestamp) or it brings the room's
    // old names/dates straight back over what was just saved.
    triggerSyncUpload();
    startCloudSyncLoop();
}

async function exportData() {
    const places = await db.places.toArray();
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(places));
    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `aura_couple_backup_${new Date().toISOString().slice(0,10)}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    showToast("데이터 백업 파일 다운로드 중...", "success");
}

function importData(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async function(event) {
        try {
            const places = JSON.parse(event.target.result);
            if (!Array.isArray(places)) throw new Error("유효한 데이터 리스트가 아닙니다.");
            
            await db.places.clear();
            
            invalidatePlacesSnapshot();
            await db.places.bulkAdd(places.map(p => {
                delete p.id;
                return p;
            }));
            
            showToast("보관함 복원이 무사히 완료되었습니다! 🌸", "success");
            await updateDashboardStats();
            await renderPlacesList();
            updateMapMarkers();
            if (syncRoomId) await pushAllLocalPlacesToCloud();
        } catch(err) {
            showToast("가져오기 실패: " + err.message, "danger");
        }
    };
    reader.readAsText(file);
}



// 15. UI Helpers
function formatCurrency(amount) {
    return new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW' }).format(amount).replace("₩", "") + "원";
}

// Replaces window.confirm() — many mobile browsers block/no-op native confirm() dialogs when
// the app is running installed as a standalone PWA, which made every delete button silently
// do nothing (confirm() returns false without ever showing a prompt).
function showConfirmModal(message) {
    return new Promise((resolve) => {
        const modal = document.getElementById("modal-confirm");
        const msgEl = document.getElementById("modal-confirm-message");
        const okBtn = document.getElementById("modal-confirm-ok-btn");
        const cancelBtn = document.getElementById("modal-confirm-cancel-btn");
        if (!modal || !msgEl || !okBtn || !cancelBtn) {
            resolve(window.confirm ? confirm(message) : true);
            return;
        }
        msgEl.textContent = message;
        modal.classList.add("active");

        const cleanup = (result) => {
            modal.classList.remove("active");
            okBtn.removeEventListener("click", onOk);
            cancelBtn.removeEventListener("click", onCancel);
            resolve(result);
        };
        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        okBtn.addEventListener("click", onOk);
        cancelBtn.addEventListener("click", onCancel);
    });
}

function showToast(message, type = "success") {
    const toast = document.createElement("div");
    toast.className = `toast-banner toast-${type}`;
    toast.style.cssText = `
        position: fixed;
        bottom: 2rem;
        right: 2rem;
        background: rgba(255, 255, 255, 0.95);
        color: var(--color-text-high);
        border: 1px solid rgba(255, 101, 132, 0.2);
        padding: 0.85rem 1.5rem;
        border-radius: 16px;
        font-size: 0.85rem;
        font-weight: 700;
        z-index: 10000;
        backdrop-filter: blur(10px);
        box-shadow: 0 8px 30px rgba(255,101,132,0.15);
        display: flex;
        align-items: center;
        gap: 0.5rem;
        animation: toastIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
    `;
    
    let icon = "heart";
    let color = "var(--color-primary)";
    if (type === "warning") {
        icon = "alert-circle";
        color = "var(--color-warning)";
    } else if (type === "danger") {
        icon = "alert-triangle";
        color = "var(--color-danger)";
    }
    
    toast.innerHTML = `<i data-lucide="${icon}" style="color:${color}; fill:${type === 'success' ? color : 'none'}; width:16px; height:16px;"></i><span>${escapeHtml(message)}</span>`;
    document.body.appendChild(toast);
    lucide.createIcons();
    
    setTimeout(() => {
        toast.style.animation = "toastOut 0.3s ease-in forwards";
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

// Dynamic styles for Toast & Marker animations
const styleSheet = document.createElement("style");
styleSheet.innerText = `
@keyframes toastIn {
    from { transform: translateY(20px) scale(0.9); opacity: 0; }
    to { transform: translateY(0) scale(1); opacity: 1; }
}
@keyframes toastOut {
    from { transform: translateY(0) scale(1); opacity: 1; }
    to { transform: translateY(20px) scale(0.9); opacity: 0; }
}
.thinking-spinner {
    border: 2px solid rgba(255, 101, 132, 0.1);
    border-radius: 50%;
    border-top: 2px solid var(--color-primary);
    width: 16px;
    height: 16px;
    animation: spin 1s linear infinite;
    display: inline-block;
    vertical-align: middle;
    margin-right: 0.5rem;
}
@keyframes spin {
    0% { transform: rotate(0deg); }
    100% { transform: rotate(360deg); }
}
@keyframes markerBounce {
    from { transform: translate(-9px, -9px); }
    to { transform: translate(-9px, -15px); }
}
.custom-map-marker {
    display: flex;
    align-items: center;
    justify-content: center;
}
`;
document.head.appendChild(styleSheet);

// The shared photo viewer (#modal-photo-viewer). With more than one photo it shows ‹ › buttons and an
// "n / total" count, and moves on a sideways swipe or the arrow keys (v466).
const lightboxNav = { list: [], i: 0, token: 0 };
function lightboxShow() {
    const img = document.getElementById("lightbox-img");
    if (!img) return;
    const { list, i } = lightboxNav, many = list.length > 1;
    img.src = list[i] || "";
    const count = document.getElementById("lightbox-count");
    if (count) count.textContent = many ? `${i + 1} / ${list.length}` : "";
    ["lightbox-prev", "lightbox-next"].forEach(id => { const b = document.getElementById(id); if (b) b.hidden = !many; });
}
// Opens the viewer on photo i of a list; returns a token that lightboxSetList uses to tell whether the
// same viewing is still open when a slower, fuller list arrives.
window.openLightboxSet = function(list, i = 0) {
    const lightbox = document.getElementById("modal-photo-viewer");
    const photos = (Array.isArray(list) ? list : [list]).filter(Boolean);
    if (!lightbox || !photos.length) return 0;
    lightboxNav.list = photos;
    lightboxNav.i = Math.max(0, Math.min(photos.length - 1, i));
    lightboxShow();
    lightbox.classList.add("active");
    return ++lightboxNav.token;
};
// Swap in a fuller list (e.g. full-size photos after the thumbnails) without moving off the current photo.
window.lightboxSetList = function(token, list) {
    const lightbox = document.getElementById("modal-photo-viewer");
    if (token !== lightboxNav.token || !lightbox || !lightbox.classList.contains("active")) return;
    const photos = (list || []).filter(Boolean);
    if (!photos.length) return;
    lightboxNav.list = photos;
    lightboxNav.i = Math.min(lightboxNav.i, photos.length - 1);
    lightboxShow();
};
window.lightboxStep = function(d) {
    const n = lightboxNav.list.length;
    if (n < 2) return;
    lightboxNav.i = (lightboxNav.i + d + n) % n;
    lightboxShow();
};
window.openLightbox = function(imgSrc) { window.openLightboxSet([imgSrc], 0); };
(function wireLightboxGestures() {
    const card = document.getElementById("lightbox-card");
    if (card) {
        let sx = 0, sy = 0, on = false;
        card.addEventListener("touchstart", e => {
            on = e.touches.length === 1;
            if (on) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }
        }, { passive: true });
        card.addEventListener("touchend", e => {
            if (!on) return;
            on = false;
            const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
            if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) window.lightboxStep(dx < 0 ? 1 : -1);
        }, { passive: true });
    }
    document.addEventListener("keydown", e => {
        if (!document.getElementById("modal-photo-viewer")?.classList.contains("active")) return;
        if (e.key === "ArrowLeft") window.lightboxStep(-1);
        else if (e.key === "ArrowRight") window.lightboxStep(1);
        else if (e.key === "Escape") document.getElementById("modal-photo-viewer").classList.remove("active");
    });
})();

// Download all memory photos in a ZIP file
async function downloadAllPhotos() {
    const places = await db.places.where("isVisited").equals(1).toArray();
    
    // Gather all photos
    const allPhotos = [];
    places.forEach(place => {
        const placeNameClean = place.name.replace(/[/\\?%*:|"<>. ]/g, "_");
        const photosList = place.photos || (place.photo ? [place.photo] : []);
        photosList.forEach((photo, pIdx) => {
            if (photo) {
                allPhotos.push({
                    filename: `${placeNameClean}_${pIdx + 1}.jpg`,
                    dataUrl: photo
                });
            }
        });
    });
    
    if (allPhotos.length === 0) {
        showToast("다운로드할 사진이 없습니다 📷", "warning");
        return;
    }
    
    showToast("사진 압축 및 다운로드를 시작합니다...", "info");
    
    try {
        const zip = new JSZip();
        
        allPhotos.forEach(item => {
            const base64Data = item.dataUrl.split(',')[1];
            zip.file(item.filename, base64Data, { base64: true });
        });
        
        const content = await zip.generateAsync({ type: "blob" });
        const downloadAnchor = document.createElement("a");
        downloadAnchor.href = URL.createObjectURL(content);
        downloadAnchor.download = `AURA_Date_Photos_${new Date().toISOString().slice(0, 10)}.zip`;
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        document.body.removeChild(downloadAnchor);
        
        showToast("모든 사진 다운로드 완료! 💖", "success");
    } catch (e) {
        showToast("다운로드 중 오류가 발생했습니다: " + e.message, "danger");
        console.error("ZIP download failed:", e);
    }
}

// Copy sharing link with fallback for non-secure/file contexts
async function copyShareLinkToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch (err) {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.style.position = "fixed";
        document.body.appendChild(textarea);
        textarea.select();
        try {
            document.execCommand("copy");
        } catch (e) {
            console.error("Fallback copy failed", e);
        }
        document.body.removeChild(textarea);
    }
}

// One-time junk-data guard against two specific spam phrases that got into old data
// ("이선아의 위시리스트 충족", "물멍하기 좋은 카페 선아 바보") — scrubbed here so they can't resurface
// via a cloud sync. This USED to match the bare substrings "선아"/"바보" too, which silently blanked
// any real, legitimate comment that happened to mention "선아" (one of the two partners' own names)
// — e.g. every future sync of a comment like "선아가 만든 라구파스타 진짜 맛있었어" got wiped to "" both
// in the cloud and, on the next pull, locally too. Match only the exact known junk phrases now.
function sanitizePlaceObject(p) {
    if (!p) return p;
    const stripJunkPhrases = (str) => {
        if (typeof str !== 'string' || !str) return str;
        return str.replace(/이선아의 위시리스트 충족!?/gi, "")
                  .replace(/물멍하기 좋은 카페 선아 바보/gi, "")
                  .trim();
    };
    p.review = stripJunkPhrases(p.review);
    p.commentA = stripJunkPhrases(p.commentA);
    p.commentB = stripJunkPhrases(p.commentB);
    if (p.notes && typeof p.notes === 'string') {
        p.notes = stripJunkPhrases(p.notes);
    }
    return p;
}

async function cleanupLegacyComments() {
    await cleanJunkData(false);
}

async function cleanJunkData(showToastMsg = false) {
    try {
        const places = await db.places.toArray();
        const seenNames = new Set();
        const cleanList = [];
        let removedCount = 0;

        for (const p of places) {
            // 1. Keep tombstones (deleted items) as-is. Purging them here — before the deletion
            //    has synced to the cloud — erases all local memory that they were deleted, so the
            //    next cloud pull resurrects them from the stale pre-delete cloud copy as a "new" place.
            //    They're already excluded from every render/list query via isDeleted !== 1 checks.
            if (p.isDeleted === 1 || p.isVisited === -1) {
                cleanList.push(p);
                continue;
            }

            // 2. Strip legacy test strings
            sanitizePlaceObject(p);

            // 3. Filter out invalid/junk places
            const cleanName = (p.name || "").trim();
            if (!cleanName || cleanName.length < 2 || cleanName.toLowerCase() === "undefined" || cleanName.toLowerCase() === "null") {
                removedCount++;
                continue;
            }

            // 4. Deduplicate by lowercased place name
            const nameKey = cleanName.toLowerCase();
            if (seenNames.has(nameKey)) {
                removedCount++;
                continue;
            }

            seenNames.add(nameKey);
            cleanList.push(p);
        }

        if (removedCount > 0 || cleanList.length !== places.length) {
            await db.places.clear();
            invalidatePlacesSnapshot();
            if (cleanList.length > 0) {
                await db.places.bulkAdd(cleanList);
            }
            await updateDashboardStats();
            await renderPlacesList();
            updateMapMarkers();
            if (syncRoomId) await pushAllLocalPlacesToCloud();

            if (showToastMsg) {
                showToast(`${removedCount}개의 유령/삭제/중복 데이터가 완벽하게 정제 및 클라우드 소멸되었습니다! 🧹`, "success");
            }
        } else if (showToastMsg) {
            showToast("이상 데이터가 없으며 목록이 매우 깨끗합니다! 💖", "info");
        }
    } catch(e) {
        console.error("Clean junk data error:", e);
    }
}
window.cleanJunkData = cleanJunkData;

window.toggleCustomCategoryInput = function(type) {
    const selectEl = document.getElementById(`${type}-place-category`);
    const customInput = document.getElementById(`${type}-place-custom-category`);
    if (selectEl && customInput) {
        if (selectEl.value === "custom") {
            customInput.style.display = "block";
            customInput.focus();
        } else {
            customInput.style.display = "none";
        }
    }
};

window.toggleCardPhotos = function(placeId) {
    const container = document.getElementById(`card-photos-container-${placeId}`);
    const textEl = document.getElementById(`toggle-photo-text-${placeId}`);
    if (!container) return;
    
    if (container.style.display === "none") {
        container.style.display = "flex";
        if (textEl) textEl.textContent = textEl.textContent.replace("보기 🔼", "숨기기 🔽");
    } else {
        container.style.display = "none";
        if (textEl) textEl.textContent = textEl.textContent.replace("숨기기 🔽", "보기 🔼");
    }
};



// ==========================================
// 13. Date Calendar & Memory Gallery Engines
// ==========================================
let currentCalendarYear = new Date().getFullYear();
let currentCalendarMonth = new Date().getMonth();
let selectedCalendarDateStr = new Date().toISOString().split("T")[0];

window.changeCalendarMonth = function(delta) {
    currentCalendarMonth += delta;
    if (currentCalendarMonth > 11) {
        currentCalendarMonth = 0;
        currentCalendarYear++;
    } else if (currentCalendarMonth < 0) {
        currentCalendarMonth = 11;
        currentCalendarYear--;
    }
    renderCalendar();
};

window.goTodayCalendar = function() {
    const today = new Date();
    currentCalendarYear = today.getFullYear();
    currentCalendarMonth = today.getMonth();
    selectedCalendarDateStr = today.toISOString().split("T")[0];
    renderCalendar();
};

async function renderCalendar() {
    const monthTitle = document.getElementById("calendar-month-title");
    if (monthTitle) {
        monthTitle.textContent = `${currentCalendarYear}년 ${currentCalendarMonth + 1}월`;
    }

    const gridContainer = document.getElementById("calendar-days-grid");
    if (!gridContainer) return;
    gridContainer.innerHTML = "";

    const places = await getPlaces();

    const firstDay = new Date(currentCalendarYear, currentCalendarMonth, 1).getDay();
    const daysInMonth = new Date(currentCalendarYear, currentCalendarMonth + 1, 0).getDate();
    const prevMonthDays = new Date(currentCalendarYear, currentCalendarMonth, 0).getDate();

    const todayStr = toLocalDateKey(Date.now());

    // 1. Fill previous month tail days
    for (let i = firstDay - 1; i >= 0; i--) {
        const dayNum = prevMonthDays - i;
        const cell = document.createElement("div");
        cell.className = "calendar-day-cell other-month";
        cell.innerHTML = `<div class="day-number-row"><span class="day-number">${dayNum}</span></div>`;
        gridContainer.appendChild(cell);
    }

    // 2. Fill current month days
    for (let d = 1; d <= daysInMonth; d++) {
        const monthStr = String(currentCalendarMonth + 1).padStart(2, '0');
        const dayStr = String(d).padStart(2, '0');
        const fullDateStr = `${currentCalendarYear}-${monthStr}-${dayStr}`;

        const cell = document.createElement("div");
        cell.className = "calendar-day-cell";
        cell.setAttribute("data-date", fullDateStr);
        if (fullDateStr === todayStr) cell.classList.add("today");
        if (fullDateStr === selectedCalendarDateStr) cell.classList.add("selected");

        cell.addEventListener("click", () => {
            selectCalendarDateAndRender(fullDateStr, 'all');
        });

        // Match places with date & group by type (Visited vs Wishlist)
        // 기간(여러 날짜)으로 등록된 장소는 그 기간에 속한 모든 날짜 칸에 표시한다.
        const datePlaces = places.filter(p => {
            return isDateKeyInPlaceRange(p, fullDateStr);
        });

        const visitedPlaces = datePlaces.filter(p => p.isVisited === 1 || p.isVisited === "1" || p.isVisited === true || p.isVisited === "true");
        const wishlistPlaces = datePlaces.filter(p => (p.isVisited === 0 || p.isVisited === "0" || p.isVisited === false || p.isVisited === "false") && p.isVisited !== -1 && p.isDeleted !== 1);

        let badgesHtml = "";
        if (visitedPlaces.length > 0 || wishlistPlaces.length > 0) {
            badgesHtml += `<div class="cal-badges-container" style="display:flex; flex-direction:column; gap:3px; margin-top:2px; align-items:center; width:100%;">`;
            if (visitedPlaces.length > 0) {
                badgesHtml += `
                    <button type="button" class="cal-btn-visited" title="다녀온 곳 ${visitedPlaces.length}개" onclick="event.stopPropagation(); selectCalendarDateAndRender('${fullDateStr}', 'visited')" style="background:rgba(116,185,255,0.18); color:#74B9FF; border:1px solid rgba(116,185,255,0.35); border-radius:6px; font-size:0.75rem; padding:4px 6px; min-height:24px; font-weight:700; cursor:pointer; width:100%; text-align:center;">
                        <span class="badge-emoji">${auraCheckSvg(14)}</span> <span class="badge-text">다녀옴 (${visitedPlaces.length})</span>${visitedPlaces.length > 1 ? `<span class="badge-count">${visitedPlaces.length}</span>` : ""}
                    </button>
                `;
            }
            if (wishlistPlaces.length > 0) {
                badgesHtml += `
                    <button type="button" class="cal-btn-wishlist" title="위시리스트 ${wishlistPlaces.length}개" onclick="event.stopPropagation(); selectCalendarDateAndRender('${fullDateStr}', 'wishlist')" style="background:rgba(255,101,132,0.18); color:var(--color-primary); border:1px solid rgba(255,101,132,0.35); border-radius:6px; font-size:0.75rem; padding:4px 6px; min-height:24px; font-weight:700; cursor:pointer; width:100%; text-align:center;">
                        <span class="badge-emoji">${auraHeartSvg(14)}</span> <span class="badge-text">위시 (${wishlistPlaces.length})</span>${wishlistPlaces.length > 1 ? `<span class="badge-count">${wishlistPlaces.length}</span>` : ""}
                    </button>
                `;
            }
            badgesHtml += `</div>`;
        }

        const specialDays = coupleEventsOnDate(new Date(currentCalendarYear, currentCalendarMonth, d));
        if (specialDays.length > 0) cell.classList.add("has-couple-event");

        cell.innerHTML = `
            <div class="day-number-row">
                <span class="day-number">${d}</span>
            </div>
            ${coupleEventBadgesHtml(specialDays)}
            ${badgesHtml}
        `;

        gridContainer.appendChild(cell);
    }

    // 3. Fill next month head days
    const totalCells = gridContainer.children.length;
    const remainingCells = (totalCells <= 35 ? 35 : 42) - totalCells;
    for (let i = 1; i <= remainingCells; i++) {
        const cell = document.createElement("div");
        cell.className = "calendar-day-cell other-month";
        cell.innerHTML = `<div class="day-number-row"><span class="day-number">${i}</span></div>`;
        gridContainer.appendChild(cell);
    }

    renderSelectedDateDetails(selectedCalendarDateStr, places);
}

window.selectCalendarDateAndRender = async function(dateStr, filterType = 'all') {
    selectedCalendarDateStr = dateStr;
    document.querySelectorAll(".calendar-day-cell").forEach(c => c.classList.remove("selected"));
    const targetCell = document.querySelector(`.calendar-day-cell[data-date="${dateStr}"]`);
    if (targetCell) targetCell.classList.add("selected");
    
    const places = await getPlaces();
    renderSelectedDateDetails(dateStr, places, filterType);

    const detailsEl = document.getElementById("selected-date-title");
    if (detailsEl) {
        detailsEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
};

function renderSelectedDateDetails(dateStr, places, filterType = 'all') {
    const titleEl = document.getElementById("selected-date-title");
    const itemsEl = document.getElementById("selected-date-items");
    if (!titleEl || !itemsEl) return;

    const dateObj = new Date(dateStr);
    const formattedTitle = !isNaN(dateObj.getTime()) ? `${dateObj.getFullYear()}년 ${dateObj.getMonth() + 1}월 ${dateObj.getDate()}일 데이트 기록` : `${dateStr} 데이트 기록`;
    const dayEvents = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? coupleEventsOnDate(parseYmdLocal(dateStr)) : [];
    titleEl.textContent = dayEvents.length > 0
        ? `${formattedTitle} · ${dayEvents.map(e => `${e.icon} ${e.label}`).join(" · ")}`
        : formattedTitle;

    const allDatePlaces = places.filter(p => {
        if (p.isDeleted === 1 || p.isVisited === -1) return false;
        // 기간(여러 날짜)으로 등록된 장소는 그 기간에 속한 모든 날짜에서 상세 목록에도 함께 나온다.
        return isDateKeyInPlaceRange(p, dateStr);
    });

    const datePlaces = allDatePlaces.filter(p => {
        if (filterType === 'visited') return parseInt(p.isVisited) === 1;
        if (filterType === 'wishlist') return parseInt(p.isVisited) === 0;
        return true;
    });

    if (datePlaces.length === 0) {
        itemsEl.innerHTML = `
            <div style="text-align:center; padding:1.2rem; color:var(--color-text-med); font-size:0.85rem;">
                이 날짜에는 아직 등록된 데이트 일정이나 다녀온 기록이 없습니다. 🌸
            </div>
        `;
        return;
    }

    itemsEl.innerHTML = "";
    datePlaces.forEach(p => {
        const isVis = parseInt(p.isVisited) === 1;
        const statusBadge = isVis 
            ? `<span class="badge-visited" style="font-size:0.7rem; padding:0.15rem 0.55rem; border-radius:6px; background:rgba(116,185,255,0.15); color:#74B9FF; border:1px solid rgba(116,185,255,0.3); font-weight:700; width:fit-content;">📍 다녀온 곳</span>` 
            : `<span class="badge-wish" style="font-size:0.7rem; padding:0.15rem 0.55rem; border-radius:6px; background:rgba(255,101,132,0.15); color:var(--color-primary); border:1px solid rgba(255,101,132,0.3); font-weight:700; width:fit-content;">📍 위시리스트</span>`;

        const commentA = (p.commentA || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();
        const commentB = (p.commentB || "").replace(/\s*-\s*AURA.*$/, "").replace(/^💡\s*메모:\s*/, "").trim();

        const div = document.createElement("div");
        div.style.cssText = `
            display: flex;
            flex-direction: column;
            align-items: flex-start;
            padding: 0.75rem 0.9rem;
            background: rgba(255, 101, 132, 0.04);
            border: 1px solid rgba(255, 101, 132, 0.12);
            border-radius: 12px;
            margin-bottom: 0.5rem;
            gap: 4px;
            width: 100%;
        `;

        let commentsHtml = '';
        if (commentA) {
            commentsHtml += `<div style="font-size:0.78rem; color:var(--color-text-med); margin-top:2px; display:flex; align-items:flex-start; gap:5px;">
                <span style="font-weight:700; color:var(--color-primary); background:rgba(255,101,132,0.12); padding:1px 6px; border-radius:5px; font-size:0.7rem; flex-shrink:0;">💬 ${escapeHtml(partnerAName)}</span>
                <span>${escapeHtml(commentA)}</span>
            </div>`;
        }
        if (commentB) {
            commentsHtml += `<div style="font-size:0.78rem; color:var(--color-text-med); margin-top:2px; display:flex; align-items:flex-start; gap:5px;">
                <span style="font-weight:700; color:#FF9F1C; background:rgba(255,159,28,0.14); padding:1px 6px; border-radius:5px; font-size:0.7rem; flex-shrink:0;">💬 ${escapeHtml(partnerBName)}</span>
                <span>${escapeHtml(commentB)}</span>
            </div>`;
        }

        div.innerHTML = `
            <div style="display:flex; align-items:center; gap:6px;">
                ${statusBadge}
            </div>
            <div style="display:flex; align-items:center; gap:6px; margin-top:2px;">
                <strong style="font-size:0.95rem; color:var(--color-text-dark);">${escapeHtml(p.name)}</strong>
                <span style="font-size:0.75rem; color:var(--color-primary); background:rgba(255,101,132,0.08); padding:1px 6px; border-radius:4px;">${escapeHtml(p.category)}</span>
            </div>
            ${commentsHtml}

        `;
        itemsEl.appendChild(div);
    });
}

// 갤러리 segments (v438): 추억 앨범 / 꾸민 사진, remembered per device.
window.setGallerySeg = function(seg) {
    const box = document.getElementById("gallery-container");
    if (!box) return;
    box.dataset.seg = seg === "made" ? "made" : "album";
    box.querySelectorAll(".tab-seg button").forEach(b => b.classList.toggle("is-on", b.dataset.seg === box.dataset.seg));
    try { localStorage.setItem("aura_gallery_seg", box.dataset.seg); } catch (_) {}
};
document.addEventListener("DOMContentLoaded", () => { try { const s = localStorage.getItem("aura_gallery_seg"); if (s) setGallerySeg(s); } catch (_) {} });

async function renderGallery() {
    scheduleMemoryWidgetRefresh();
    const mainContent = document.querySelector(".main-content");
    const savedScrollTop = mainContent ? mainContent.scrollTop : 0;
    const savedWindowY = window.scrollY || document.documentElement.scrollTop;

    const container = document.getElementById("gallery-photos-grid");
    const countEl = document.getElementById("gallery-photo-count");
    if (!container) return;

    container.innerHTML = "";
    if (typeof renderCreationsSection === "function") await renderCreationsSection(); // studio.js
    const allPlaces = await getPlaces();
    const places = allPlaces.filter(p => (p.isVisited === 1 || p.isVisited === true || p.isVisited === "1" || p.isVisited === "true") && p.isDeleted !== 1);
    
    // Filter places with photos
    const galleryPlaces = places.filter(p => {
        const photos = p.photos || (p.photo ? [p.photo] : []);
        return photos.length > 0;
    });

    // 가장 최근 항목이 맨 위로 (방문일 기준, 같으면 최근 등록순)
    galleryPlaces.sort((a, b) => {
        const timeA = parseAnyDate(a.createdAt || a.date);
        const timeB = parseAnyDate(b.createdAt || b.date);
        if (timeB !== timeA) return timeB - timeA;
        return (b.id || 0) - (a.id || 0);
    });

    let totalPhotoCount = 0;
    galleryPlaces.forEach(p => {
        const photos = p.photos || (p.photo ? [p.photo] : []);
        totalPhotoCount += photos.length;
    });

    // v438 hero + album grouped by place (up to 6 photos each; the 6th tile says "+N" when there are more)
    const hero = document.getElementById("gallery-hero");
    const madeCount = typeof creationsShown !== "undefined" && Array.isArray(creationsShown) ? creationsShown.length : 0;
    if (hero) hero.innerHTML = `<h3>우리의 추억 ${totalPhotoCount.toLocaleString()}장</h3>
        <p>${galleryPlaces.length}곳의 데이트 사진${madeCount ? ` · 꾸민 사진 ${madeCount}장` : ""}</p>
        <div class="th-chips"><button type="button" onclick="openPhotoStudio()">✨ 꾸미기 시작 ›</button></div>
        <img src="images/character/sticker-2.webp" alt="">`;
    const empty = document.getElementById("creations-empty");
    if (empty) empty.classList.toggle("hidden", madeCount > 0);

    if (galleryPlaces.length === 0) {
        container.innerHTML = `<div class="tab-empty">아직 추억 사진이 없어요.<br>다녀온 곳에 사진을 올리면 여기에 모여요 🌸</div>`;
        lucide.createIcons();
        return;
    }

    container.innerHTML = galleryPlaces.map(p => {
        const photos = p.photos || (p.photo ? [p.photo] : []);
        const coverIdx = (typeof p.coverPhotoIndex === 'number' && p.coverPhotoIndex >= 0 && p.coverPhotoIndex < photos.length) ? p.coverPhotoIndex : 0;
        const order = [coverIdx, ...photos.map((_, i) => i).filter(i => i !== coverIdx)];
        const shown = order.slice(0, 6);
        const when = shortPlaceDate(p.createdAt || p.date, p.endDate); // "11.15 토" or "11.28 ~ 11.29"
        return `<div class="wl-sec ga-sec" onclick="openGallerySliderModal(${p.id}, ${coverIdx})"><span>${when ? `${escapeHtml(when)} · ` : ""}${escapeHtml(p.name)}</span><b>${photos.length}장 ›</b></div>
            <div class="ga-grid">${shown.map((pIdx, k) => `<button type="button" class="ga-tile" onclick="openGallerySliderModal(${p.id}, ${pIdx})">
                <img src="${LAZY_PIXEL}" data-ga-id="${p.id}" data-pidx="${pIdx}" alt="">
                ${k === 5 && photos.length > 6 ? `<span class="ga-more">+${photos.length - 6}</span>` : ""}</button>`).join("")}</div>`;
    }).join("");
    container.querySelectorAll("img[data-ga-id]").forEach(img => {
        const place = galleryPlaces.find(p => String(p.id) === img.dataset.gaId);
        const list = place && (place.photos || (place.photo ? [place.photo] : []));
        if (list && list[Number(img.dataset.pidx)]) setLazyPhoto(img, list[Number(img.dataset.pidx)]);
    });

    lucide.createIcons();

    // Preserve scroll position
    if (mainContent && savedScrollTop > 0) {
        mainContent.scrollTop = savedScrollTop;
    }
    if (savedWindowY > 0) {
        window.scrollTo(0, savedWindowY);
    }
}

// Multi-Photo Gallery Lightbox Slider Engine
let activeGalleryPhotos = [];
let activePhotoIndex = 0;
let activePlaceInfo = {};

window.openGallerySliderModal = async function(placeId, initialIdx = 0) {
    let place = null;
    if (typeof placeId === 'number') {
        place = await db.places.get(placeId);
    }
    if (!place) {
        const visitedPlaces = await db.places.where("isVisited").equals(1).toArray();
        place = visitedPlaces.find(p => p.id == placeId || p.id === placeId);
    }
    if (!place) return;

    activeGalleryPhotos = place.photos || (place.photo ? [place.photo] : []);
    if (activeGalleryPhotos.length === 0) return;

    activePhotoIndex = Math.max(0, Math.min(initialIdx, activeGalleryPhotos.length - 1));
    
    const dateStr = formatDisplayDateRange(place.createdAt || place.date, place.endDate);

    activePlaceInfo = {
        id: place.id,
        name: place.name,
        meta: [shortPlaceDate(place.createdAt || place.date, place.endDate) || dateStr, placeCategoryLook(applyCategoryOverride(place.name, place.notes, place.category))[2], placeRegion(place.notes)].filter(Boolean).join(" · "),
        place,
        comments: place.commentA || place.commentB ? `💬 ${place.commentA ? partnerAName + ': ' + place.commentA : ''} ${place.commentB ? partnerBName + ': ' + place.commentB : ''}` : "",
        coverPhotoIndex: (typeof place.coverPhotoIndex === 'number' && place.coverPhotoIndex >= 0 && place.coverPhotoIndex < activeGalleryPhotos.length) ? place.coverPhotoIndex : 0
    };

    updateGallerySliderUI();

    const modal = document.getElementById("modal-gallery-slider");
    if (modal) {
        modal.classList.add("active");
        setTimeout(() => lucide.createIcons(), 50);
    }
};

function updateGallerySliderUI() {
    const mainImg = document.getElementById("gallery-slider-main-img");
    const nameEl = document.getElementById("gallery-slider-place-name");
    const metaEl = document.getElementById("gallery-slider-place-meta");
    const commEl = document.getElementById("gallery-slider-comments");
    const thumbsContainer = document.getElementById("gallery-slider-thumbs");

    if (mainImg) mainImg.src = activeGalleryPhotos[activePhotoIndex];
    if (nameEl) nameEl.textContent = activePlaceInfo.name;
    if (metaEl) metaEl.textContent = activePlaceInfo.meta;
    const countEl = document.getElementById("ps-count");
    if (countEl) countEl.textContent = activeGalleryPhotos.length > 1 ? `${activePhotoIndex + 1} / ${activeGalleryPhotos.length}` : "";
    document.querySelectorAll("#modal-gallery-slider .ps-arrow").forEach(b => { b.style.display = activeGalleryPhotos.length > 1 ? "" : "none"; });
    if (commEl) commEl.innerHTML = activePlaceInfo.place ? visitedBubbleHtml(activePlaceInfo.place, "A") + visitedBubbleHtml(activePlaceInfo.place, "B") : "";

    if (thumbsContainer) {
        if (activeGalleryPhotos.length > 1) {
            thumbsContainer.style.display = "flex";
            // Rebuild only when the photo list changed; a step to the next photo just moves the highlight,
            // so 60 base64 thumbnails aren't re-decoded on every arrow tap.
            const thumbs = thumbsContainer.children;
            const same = thumbs.length === activeGalleryPhotos.length
                && activeGalleryPhotos.every((src, i) => thumbs[i].getAttribute("src") === src);
            if (!same) {
                thumbsContainer.innerHTML = "";
                activeGalleryPhotos.forEach((imgSrc, idx) => {
                    const thumb = document.createElement("img");
                    thumb.src = imgSrc;
                    thumb.className = "gallery-slider-thumb";
                    thumb.onclick = () => selectGallerySliderImage(idx);
                    thumbsContainer.appendChild(thumb);
                });
            }
            [...thumbsContainer.children].forEach((t, i) => t.classList.toggle("active", i === activePhotoIndex));
            const act = thumbsContainer.children[activePhotoIndex];
            if (act) {
                const box = thumbsContainer.getBoundingClientRect(), r = act.getBoundingClientRect();
                const left = thumbsContainer.scrollLeft + (r.left - box.left) - (box.width - r.width) / 2;
                thumbsContainer.scrollTo({ left: Math.max(0, left), behavior: same ? "smooth" : "auto" });
            }
        } else {
            thumbsContainer.innerHTML = "";
            thumbsContainer.style.display = "none";
        }
    }

    const coverBtn = document.getElementById("btn-set-cover-photo");
    if (coverBtn) {
        const isCover = activePhotoIndex === activePlaceInfo.coverPhotoIndex;
        coverBtn.title = isCover ? "대표 사진임" : "대표 사진 설정";
        coverBtn.style.color = isCover ? "#FFD166" : "#fff";
        coverBtn.disabled = isCover;
        coverBtn.style.opacity = isCover ? "0.6" : "1";
    }
}

window.psEditPlace = function() {
    const id = activePlaceInfo && activePlaceInfo.id;
    closeGallerySliderModal();
    if (id) openEditPlaceModal(id);
};
// Swipe left/right on the big photo (v438)
(function psSwipe() {
    let x0 = null;
    document.addEventListener("touchstart", e => { if (e.target.closest && e.target.closest("#ps-photo")) x0 = e.touches[0].clientX; }, { passive: true });
    document.addEventListener("touchend", e => {
        if (x0 === null) return;
        const dx = e.changedTouches[0].clientX - x0; x0 = null;
        if (Math.abs(dx) > 40) navigateGallerySlider(dx < 0 ? 1 : -1);
    }, { passive: true });
})();

window.navigateGallerySlider = function(direction) {
    if (activeGalleryPhotos.length <= 1) return;
    activePhotoIndex = (activePhotoIndex + direction + activeGalleryPhotos.length) % activeGalleryPhotos.length;
    updateGallerySliderUI();
};

window.selectGallerySliderImage = function(idx) {
    if (idx >= 0 && idx < activeGalleryPhotos.length) {
        activePhotoIndex = idx;
        updateGallerySliderUI();
    }
};

// Sets the currently viewed photo as this place's cover (v448): the photo moves to the front of the
// list and the previous cover becomes second, so every view (다녀온 곳 cards, 갤러리, the sheet) shows
// them first in that order. Reordering rewrites the place's photo list, so it follows the same
// whole-list rules as adding/removing a photo (photoBaselineProblem first, then uploadPhotoToCloud).
// coverPhotoIndex goes back to 0; it is still honoured for lists set by older versions.
window.setCoverPhoto = async function() {
    if (!activePlaceInfo || !activePlaceInfo.id) return;
    const place = await db.places.get(activePlaceInfo.id);
    if (!place) return;
    const list = [...(place.photos || (place.photo ? [place.photo] : []))];
    const pick = activePhotoIndex;
    if (pick < 0 || pick >= list.length) return;
    const oldCover = visitedCoverIndex(place, list);
    if (pick === 0 && oldCover === 0) { showToast("이미 대표 사진이에요 ⭐", "success"); return; }

    const photoProblem = await photoBaselineProblem(place);
    if (photoProblem) {
        showToast(photoProblem, "danger");
        kickPhotoResync();
        return;
    }

    const order = [pick, ...(oldCover !== pick ? [oldCover] : []), ...list.map((_, i) => i).filter(i => i !== pick && i !== oldCover)];
    const updated = order.map(i => list[i]);
    await db.places.update(place.id, { photos: updated, photo: updated[0], coverPhotoIndex: 0 });
    if (syncRoomId) await uploadPhotoToCloud(place.id, updated);
    triggerSyncUpload(place.id, ["coverPhotoIndex"]);

    activeGalleryPhotos = updated;
    activePhotoIndex = 0;
    activePlaceInfo.coverPhotoIndex = 0;
    activePlaceInfo.place = { ...place, photos: updated, photo: updated[0], coverPhotoIndex: 0 };
    updateGallerySliderUI();
    showToast("대표 사진으로 설정했어요! 맨 앞에 보여요 ⭐", "success");
    await renderPlacesList();
    await renderGallery();
};

window.closeGallerySliderModal = function() {
    const modal = document.getElementById("modal-gallery-slider");
    if (modal) modal.classList.remove("active");
};

// 1-by-1 Photo Delete Engine in Gallery Lightbox
window.deleteCurrentSliderPhoto = async function() {
    if (!activeGalleryPhotos || activeGalleryPhotos.length === 0 || !activePlaceInfo || !activePlaceInfo.id) return;
    if (!(await showConfirmModal(`'${activePlaceInfo.name}'의 이 추억 사진을 1장 삭제하시겠습니까?`))) return;

    const place = await db.places.get(activePlaceInfo.id);
    if (!place) return;

    const photoProblem = await photoBaselineProblem(place);
    if (photoProblem) {
        showToast(photoProblem, "danger");
        kickPhotoResync();
        return;
    }

    let updatedPhotos = [...(place.photos || (place.photo ? [place.photo] : []))];
    if (activePhotoIndex >= 0 && activePhotoIndex < updatedPhotos.length) {
        updatedPhotos.splice(activePhotoIndex, 1);
    }

    const updatePayload = {
        photos: updatedPhotos,
        photo: updatedPhotos.length > 0 ? updatedPhotos[0] : ""
    };

    // Keep coverPhotoIndex pointing at the same photo it did before the deletion shifted the array —
    // otherwise it can silently end up pointing at a different photo than the one the couple picked.
    if (typeof place.coverPhotoIndex === 'number') {
        if (place.coverPhotoIndex === activePhotoIndex) {
            updatePayload.coverPhotoIndex = 0;
        } else if (place.coverPhotoIndex > activePhotoIndex) {
            updatePayload.coverPhotoIndex = place.coverPhotoIndex - 1;
        }
    }

    await db.places.update(place.id, updatePayload);
    if (syncRoomId) {
        await uploadPhotoToCloud(place.id, updatedPhotos);
    }
    triggerSyncUpload(place.id);

    showToast("추억 사진 1장이 삭제되었습니다! 🗑️", "success");

    if (updatedPhotos.length === 0) {
        closeGallerySliderModal();
    } else {
        if (activePhotoIndex >= updatedPhotos.length) {
            activePhotoIndex = updatedPhotos.length - 1;
        }
        activeGalleryPhotos = updatedPhotos;
        if ('coverPhotoIndex' in updatePayload) activePlaceInfo.coverPhotoIndex = updatePayload.coverPhotoIndex;
        updateGallerySliderUI();
    }

    await renderPlacesList();
    await renderGallery();
};

// Single & Place Photo Download Engines
window.downloadPlacePhotosZip = async function(placeId) {
    let place = null;
    if (placeId) {
        const numericId = parseInt(placeId);
        if (!isNaN(numericId)) {
            place = await db.places.get(numericId);
        }
        if (!place) {
            const all = await db.places.toArray();
            place = all.find(p => p.id == placeId || p.id === placeId);
        }
    }
    
    let photoList = [];
    let placeName = "추억사진";

    if (place) {
        photoList = place.photos || (place.photo ? [place.photo] : []);
        placeName = place.name || "추억사진";
    } else if (activeGalleryPhotos && activeGalleryPhotos.length > 0) {
        photoList = activeGalleryPhotos;
        placeName = (activePlaceInfo && activePlaceInfo.name) ? activePlaceInfo.name : "추억사진";
    }

    await savePlacePhotoList(photoList, placeName);
};

async function savePlacePhotoList(photoList, placeName) {
    if (!photoList || photoList.length === 0) {
        showToast("다운로드할 사진이 없습니다 📷", "warning");
        return;
    }
    const base = photoFileBase(placeName);
    const shared = await sharePhotosToAlbum(photoList,
        photoList.length === 1 ? [`${base}_추억사진`] : photoList.map((_, i) => `${base}_추억_${i + 1}`));
    if (shared === "shared" || shared === "cancelled") return;

    if (photoList.length === 1) {
        downloadBase64Image(photoList[0], `${placeName}_추억사진.jpg`);
        showToast(AURA_IS_IOS ? "파일 앱 → 다운로드 폴더에 저장돼요 📁" : `'${placeName}' 사진 1장이 다운로드되었습니다! 📥`, "success");
    } else {
        try {
            showToast(`'${placeName}' 추억 사진 ${photoList.length}장을 압축 다운로드합니다... 📦`, "info");
            const zip = new JSZip();
            const cleanName = placeName.replace(/[/\\?%*:|"<>. ]/g, "_");
            photoList.forEach((pSrc, idx) => {
                const base64Data = pSrc.includes(',') ? pSrc.split(',')[1] : pSrc;
                zip.file(`${cleanName}_추억_${idx + 1}.jpg`, base64Data, { base64: true });
            });
            const content = await zip.generateAsync({ type: "blob" });
            const downloadAnchor = document.createElement("a");
            downloadAnchor.href = URL.createObjectURL(content);
            downloadAnchor.download = `${cleanName}_추억사진_${photoList.length}장.zip`;
            document.body.appendChild(downloadAnchor);
            downloadAnchor.click();
            document.body.removeChild(downloadAnchor);
            showToast(AURA_IS_IOS ? "압축 파일은 파일 앱 → 다운로드 폴더에 저장돼요 📁" : "모든 사진 다운로드 완료! 💖", "success");
        } catch(e) {
            photoList.forEach((pSrc, idx) => downloadBase64Image(pSrc, `${placeName}_${idx+1}.jpg`));
            showToast("사진 다운로드가 시작되었습니다! 📥", "success");
        }
    }
}

window.downloadCurrentSliderPhoto = async function() {
    if (!activeGalleryPhotos || activeGalleryPhotos.length === 0) return;
    const currentSrc = activeGalleryPhotos[activePhotoIndex];
    const placeTitle = activePlaceInfo ? activePlaceInfo.name : "추억사진";
    const name = `${photoFileBase(placeTitle)}_사진_${activePhotoIndex + 1}`;
    const shared = await sharePhotosToAlbum([currentSrc], [name]);
    if (shared === "shared" || shared === "cancelled") return;
    downloadBase64Image(currentSrc, `${name}.jpg`);
    showToast(AURA_IS_IOS ? "파일 앱 → 다운로드 폴더에 저장돼요 📁" : "현재 확대된 고화질 사진이 다운로드되었습니다! 📥", "success");
};

window.downloadPlacePhotosZipFromSlider = async function() {
    // The sheet already holds this place's photos: use them as they are, so the iPhone share sheet
    // still counts as "right after the tap" (no database read in between).
    if (activeGalleryPhotos && activeGalleryPhotos.length > 0) {
        await savePlacePhotoList(activeGalleryPhotos, (activePlaceInfo && activePlaceInfo.name) || "추억사진");
        return;
    }
    const targetId = activePlaceInfo ? activePlaceInfo.id : null;
    await window.downloadPlacePhotosZip(targetId);
};

// ── Saving photos to the phone's album ──
// iPhone Safari saves an <a download> file to the Files app (다운로드 folder), never to Photos, and a
// ZIP can't reach Photos at all. The share sheet's "이미지 저장" is the only way a web page gets a
// picture into the iPhone album, so on iOS photos go to navigator.share. It opens only right after a
// tap, so data-URL photos are turned into files synchronously (atob), with no await before share().
// Android and desktop keep the plain download, which already lands where people look for it.
const AURA_IS_IOS = /iP(hone|od|ad)/.test(navigator.platform || "")
    || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function photoFileBase(name) {
    return String(name || "추억사진").replace(/[/\\?%*:|"<>.]/g, "_").trim() || "추억사진";
}

function photoDataUrlToFile(src, base) {
    const comma = src.indexOf(",");
    const mime = (src.slice(0, comma).match(/^data:([^;,]+)/) || [])[1] || "image/jpeg";
    const bin = atob(src.slice(comma + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ext = /png/.test(mime) ? "png" : /webp/.test(mime) ? "webp" : "jpg";
    return new File([bytes], `${base}.${ext}`, { type: mime });
}

async function photoSrcToFile(src, base) {
    if (typeof src === "string" && src.startsWith("data:")) return photoDataUrlToFile(src, base);
    const blob = await fetch(src).then(r => r.blob());
    const type = blob.type || "image/jpeg";
    return new File([blob], `${base}.${/png/.test(type) ? "png" : "jpg"}`, { type });
}

// "shared" | "cancelled" (closed the sheet) | "unsupported" (not iOS / can't share files) | "failed"
async function sharePhotosToAlbum(srcList, names) {
    if (!AURA_IS_IOS || !navigator.canShare || !navigator.share) return "unsupported";
    let files;
    try {
        files = srcList.every(s => typeof s === "string" && s.startsWith("data:"))
            ? srcList.map((s, i) => photoDataUrlToFile(s, names[i]))
            : await Promise.all(srcList.map((s, i) => photoSrcToFile(s, names[i])));
    } catch (e) {
        console.warn("[photo save] could not read photos:", e);
        return "failed";
    }
    try { if (!navigator.canShare({ files })) return "unsupported"; } catch (e) { return "unsupported"; }
    showToast(`공유 창에서 '이미지${files.length > 1 ? ` ${files.length}개` : ""} 저장'을 누르면 사진첩에 들어가요 📸`, "info");
    try {
        await navigator.share({ files });
        return "shared";
    } catch (e) {
        if (e && e.name === "AbortError") return "cancelled";
        console.warn("[photo save] share failed:", e);
        return "failed";
    }
}

function downloadBase64Image(base64Str, filename) {
    const a = document.createElement("a");
    let url = base64Str;
    // A blob URL downloads more reliably than a long data: URL (iPhone Safari often just opens those).
    try {
        if (typeof base64Str === "string" && base64Str.startsWith("data:")) {
            url = URL.createObjectURL(photoDataUrlToFile(base64Str, "photo"));
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        }
    } catch (e) { url = base64Str; }
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}

// ==========================================
// 13. Calendar Date Details Modal Engine
// ==========================================
window.openDateDetailsModal = async function(dateStr, type = 'all') {
    closeDateDetailsModal();
    if (window.selectCalendarDateAndRender) {
        selectCalendarDateAndRender(dateStr, type);
    }
};

window.closeDateDetailsModal = function() {
    const modal = document.getElementById("modal-date-details");
    if (modal) modal.classList.remove("active");
};

// ==========================================
// 14. Dashboard Lovely Memory Gallery Engine
// ==========================================
// Intentionally empty — the app is Firebase-only for photo data now. This used to ship with 5
// sample couple photos as a placeholder before the user added their own; those files were removed
// from the repo (privacy), so keeping them here would just inject broken <img> tags into the
// gallery on every render (see the forEach below and the empty-list fallback further down).
const DEFAULT_MEMORY_PHOTOS = [];

function getStoredMemoryPhotos() {
    const raw = localStorage.getItem(memoryPhotosStorageKey());
    if (!raw) return [...DEFAULT_MEMORY_PHOTOS];
    try {
        let parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || parsed.length === 0) {
            return [...DEFAULT_MEMORY_PHOTOS];
        }
        DEFAULT_MEMORY_PHOTOS.forEach(defImg => {
            if (!parsed.includes(defImg)) {
                parsed.unshift(defImg);
            }
        });
        return parsed;
    } catch(e) {
        return [...DEFAULT_MEMORY_PHOTOS];
    }
}

let customMemoryPhotos = getStoredMemoryPhotos();

// localStorage is capped (~5MB) and these are base64 photos, so a setItem can throw
// QuotaExceededError. Every caller used to call setItem bare, so when it threw, the render/upload
// step right after it never ran and the widget silently froze on the old photos. The in-memory list
// and the cloud copy stay authoritative; the local cache is only a startup convenience.
function persistMemoryPhotosLocally() {
    try {
        localStorage.setItem(memoryPhotosStorageKey(), JSON.stringify(customMemoryPhotos));
    } catch (e) {
        console.warn('[Memory Photos] Could not cache locally (storage full?) — continuing:', e);
    }
}

let activeMemoryPhotosList = [];
let activeMemoryPhotoIndex = 0;

// Many callers re-render the place list / gallery in quick succession (startup, every sync that
// changed something, photo downloads finishing), and each of those used to rebuild this whole widget.
// The widget only depends on the photo list, so coalesce those bursts into one trailing refresh.
let memoryWidgetRefreshTimer = null;
function scheduleMemoryWidgetRefresh() {
    clearTimeout(memoryWidgetRefreshTimer);
    memoryWidgetRefreshTimer = setTimeout(() => renderLovelyMemoryGallery(), 400);
}

let lastRenderedMemoryPhotos = null;
const MEMORY_WIDGET_COUNT = 18;
let memoryWidgetPick = null;
async function renderLovelyMemoryGallery() {
    const grid = document.getElementById("dashboard-memory-grid");
    if (!grid) return;

    // 1. Gather all photos attached to visited places in Dexie DB
    const places = await getPlaces();
    const placePhotos = [];
    places.forEach(p => {
        if (p.isVisited === 1 || p.isVisited === true || p.isVisited === "1") {
            const list = p.photos || (p.photo ? [p.photo] : []);
            list.forEach(src => {
                if (src) placePhotos.push(src);
            });
        }
    });

    // 2. Combine custom memory photos and place photos (deduped — via a Set, since each entry is a
    // ~200KB base64 string and includes() on a few hundred of them is quadratic string comparison)
    const seen = new Set();
    const combinedPhotos = [];
    const addUnique = (src) => {
        if (src && !seen.has(src)) {
            seen.add(src);
            combinedPhotos.push(src);
        }
    };
    if (Array.isArray(customMemoryPhotos)) customMemoryPhotos.forEach(addUnique);
    placePhotos.forEach(addUnique);

    const allPhotos = combinedPhotos.length > 0 ? combinedPhotos : DEFAULT_MEMORY_PHOTOS;

    // The widget shows a random MEMORY_WIDGET_COUNT of them (3×6), picked once per app start and kept
    // through later refreshes (sync, uploads) so the grid doesn't reshuffle under the person's finger.
    // A picked photo that disappears is replaced by another random one. Besides the variety, this keeps
    // the dashboard from decoding hundreds of full-size photos as it's scrolled.
    const available = new Set(allPhotos);
    const picked = (memoryWidgetPick || []).filter(s => available.has(s));
    const want = Math.min(MEMORY_WIDGET_COUNT, allPhotos.length);
    if (picked.length < want) {
        const chosen = new Set(picked);
        const rest = allPhotos.filter(s => !chosen.has(s));
        for (let i = rest.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [rest[i], rest[j]] = [rest[j], rest[i]];
        }
        picked.push(...rest.slice(0, want - picked.length));
    }
    memoryWidgetPick = picked;
    const displayPhotos = picked;
    activeMemoryPhotosList = displayPhotos;

    // Same photos in the same order as what's already on screen: nothing to rebuild.
    if (lastRenderedMemoryPhotos
        && lastRenderedMemoryPhotos.length === displayPhotos.length
        && lastRenderedMemoryPhotos.every((s, i) => s === displayPhotos[i])
        && grid.childElementCount === displayPhotos.length) {
        return;
    }
    lastRenderedMemoryPhotos = displayPhotos;

    grid.innerHTML = "";
    displayPhotos.forEach((imgSrc, idx) => {
        const item = document.createElement("div");
        item.className = "memory-item";
        const img = document.createElement("img");
        img.alt = `Lovely Memory ${idx + 1}`;
        img.className = "gallery-img";
        img.onclick = () => openMemoryLightboxModal(idx);
        setLazyPhoto(img, imgSrc);
        item.appendChild(img);
        grid.appendChild(item);
    });
}

window.openMemoryLightboxModal = function(idx) {
    if (!activeMemoryPhotosList || activeMemoryPhotosList.length === 0) return;
    activeMemoryPhotoIndex = Math.max(0, Math.min(idx, activeMemoryPhotosList.length - 1));
    updateMemoryLightboxUI();
    const modal = document.getElementById("modal-memory-lightbox");
    if (modal) {
        modal.classList.add("active");
        setTimeout(() => lucide.createIcons(), 50);
    }
};

function updateMemoryLightboxUI() {
    const mainImg = document.getElementById("memory-lightbox-main-img");
    const metaEl = document.getElementById("memory-lightbox-meta");
    if (mainImg && activeMemoryPhotosList[activeMemoryPhotoIndex]) {
        mainImg.src = activeMemoryPhotosList[activeMemoryPhotoIndex];
    }
    if (metaEl) {
        metaEl.textContent = `${activeMemoryPhotoIndex + 1} / ${activeMemoryPhotosList.length}`;
    }
}

window.navigateMemoryLightbox = function(dir) {
    if (!activeMemoryPhotosList || activeMemoryPhotosList.length <= 1) return;
    activeMemoryPhotoIndex = (activeMemoryPhotoIndex + dir + activeMemoryPhotosList.length) % activeMemoryPhotosList.length;
    updateMemoryLightboxUI();
};

window.closeMemoryLightboxModal = function() {
    const modal = document.getElementById("modal-memory-lightbox");
    if (modal) modal.classList.remove("active");
};

window.deleteCurrentMemoryPhoto = async function() {
    if (!activeMemoryPhotosList || activeMemoryPhotosList.length === 0) return;
    if (!(await showConfirmModal("이 추억 사진을 러블리 메모리에서 삭제하시겠습니까?"))) return;

    const photoToDelete = activeMemoryPhotosList[activeMemoryPhotoIndex];
    const customIdx = customMemoryPhotos.indexOf(photoToDelete);
    if (customIdx !== -1) {
        customMemoryPhotos.splice(customIdx, 1);
        persistMemoryPhotosLocally();
        if (syncRoomId) await uploadMemoryPhotosToCloud();
    } else {
        // Not a custom-uploaded memory — it's a photo pulled in from a visited place's own
        // photo list. Removing it there is what actually removes it from this gallery.
        const places = await db.places.toArray();
        const owner = places.find(p => (p.photos && p.photos.includes(photoToDelete)) || p.photo === photoToDelete);
        if (owner) {
            const photoProblem = await photoBaselineProblem(owner);
            if (photoProblem) {
                showToast(photoProblem, "danger");
                kickPhotoResync();
                return;
            }
            const updatedPhotos = (owner.photos || (owner.photo ? [owner.photo] : [])).filter(src => src !== photoToDelete);
            await db.places.update(owner.id, { photos: updatedPhotos, photo: updatedPhotos[0] || null });
            // photo/photos never travel through savePlaceToCloud (see there) — this dedicated path
            // is the only thing that needs to run. Without it, the next loadPhotosFromCloud() poll
            // pulls the old (still-undeleted) photo list back down and silently undoes this delete.
            if (syncRoomId) {
                await uploadPhotoToCloud(owner.id, updatedPhotos);
            }
        } else {
            showToast("이 사진의 원본 장소를 찾을 수 없어 삭제하지 못했습니다.", "warning");
            return;
        }
    }
    await renderLovelyMemoryGallery();
    showToast("추억 사진이 삭제되었습니다.", "success");
    closeMemoryLightboxModal();
};

window.openEditMemoryGalleryModal = function() {
    const previewBox = document.getElementById("memory-gallery-preview-box");
    if (previewBox) {
        previewBox.innerHTML = "";
        customMemoryPhotos.forEach(src => {
            const img = document.createElement("img");
            img.src = src;
            img.style.cssText = "width:50px; height:50px; object-fit:cover; border-radius:8px; margin:2px;";
            previewBox.appendChild(img);
        });
    }
    const modal = document.getElementById("modal-edit-memory-gallery");
    if (modal) {
        modal.classList.add("active");
        setTimeout(() => lucide.createIcons(), 50);
    }
};

window.closeEditMemoryGalleryModal = function() {
    const modal = document.getElementById("modal-edit-memory-gallery");
    if (modal) modal.classList.remove("active");
};

window.saveMemoryGalleryPhotos = async function() {
    const fileInput = document.getElementById("memory-gallery-files");
    const files = fileInput ? fileInput.files : null;
    
    if (files && files.length > 0) {
        const newPhotos = [];
        for (let i = 0; i < files.length; i++) {
            const reader = new FileReader();
            const base64 = await new Promise((res) => {
                reader.onload = (e) => res(e.target.result);
                reader.readAsDataURL(files[i]);
            });
            const compressed = await compressBase64Image(base64, 1024, 1024, 0.75);
            if (compressed) newPhotos.push(compressed);
        }
        if (newPhotos.length > 0) {
            customMemoryPhotos = [...customMemoryPhotos, ...newPhotos];
            persistMemoryPhotosLocally();
            await renderLovelyMemoryGallery();
            if (syncRoomId) await uploadMemoryPhotosToCloud();
            showToast(`우리의 러블리 메모리에 ${newPhotos.length}장의 사진이 누적 추가되었습니다! (총 ${customMemoryPhotos.length}장) 💖`, "success");
            closeEditMemoryGalleryModal();
            return;
        }
    }
    
    showToast("새로 선택된 사진이 없습니다.", "info");
    closeEditMemoryGalleryModal();
};

window.downloadAllMemoryGalleryPhotos = async function() {
    const photosToDownload = (customMemoryPhotos && customMemoryPhotos.length > 0) ? customMemoryPhotos : DEFAULT_MEMORY_PHOTOS;
    if (photosToDownload.length === 0) {
        showToast("다운로드할 메모리 사진이 없습니다.", "warning");
        return;
    }
    const shared = await sharePhotosToAlbum(photosToDownload, photosToDownload.map((_, i) => `러블리_메모리_${i + 1}`));
    if (shared === "shared" || shared === "cancelled") return;

    try {
        showToast(`러블리 메모리 대표 사진 ${photosToDownload.length}장을 압축 다운로드합니다... 📦`, "info");
        const zip = new JSZip();
        for (let i = 0; i < photosToDownload.length; i++) {
            const pSrc = photosToDownload[i];
            if (pSrc.startsWith("data:")) {
                const base64Data = pSrc.split(',')[1];
                zip.file(`러블리_메모리_${i + 1}.jpg`, base64Data, { base64: true });
            } else {
                const blob = await fetch(pSrc).then(r => r.blob());
                zip.file(`러블리_메모리_${i + 1}.jpg`, blob);
            }
        }
        const content = await zip.generateAsync({ type: "blob" });
        const downloadAnchor = document.createElement("a");
        downloadAnchor.href = URL.createObjectURL(content);
        downloadAnchor.download = `AURA_러블리_메모리_${photosToDownload.length}장.zip`;
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        document.body.removeChild(downloadAnchor);
        showToast("러블리 메모리 전체 사진 다운로드 완료! 💖", "success");
    } catch(e) {
        photosToDownload.forEach((pSrc, idx) => downloadBase64Image(pSrc, `러블리_메모리_${idx+1}.jpg`));
        showToast("다운로드가 시작되었습니다! 📥", "success");
    }
};

// ==========================================
// 14. Smartphone Mobile Pair & QR Modal Engine
// ==========================================
window.openShareRoomModal = function() {
    const roomId = syncRoomId || "77";
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomId)}`;
    
    const inputEl = document.getElementById("share-room-url");
    if (inputEl) inputEl.value = shareUrl;

    const qrImg = document.getElementById("qr-code-img");
    if (qrImg) {
        qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(shareUrl)}`;
    }

    const modal = document.getElementById("modal-share-room");
    if (modal) {
        modal.classList.add("active");
        setTimeout(() => lucide.createIcons(), 50);
    }
};

window.closeShareRoomModal = function() {
    const modal = document.getElementById("modal-share-room");
    if (modal) modal.classList.remove("active");
};

window.copyShareRoomUrl = async function() {
    const inputEl = document.getElementById("share-room-url");
    if (!inputEl || !inputEl.value) return;

    await copyShareLinkToClipboard(inputEl.value);
    showToast("스마트폰 연동 링크가 클립보드에 복사되었습니다! 💌", "success");
};

// PWA Install Prompt Listener
let deferredPwaPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;
    console.log('[PWA] beforeinstallprompt event captured');
});

// Is this the same picture? Photo strings are NOT a reliable identity: the old edit screen re-compressed
// every existing photo on each save, so one picture can exist as several different base64 strings that
// look identical. Compare what they LOOK like instead: a 32x32 grayscale thumbnail, mean absolute pixel
// difference on a 0-255 scale. Measured: re-encodes of one photo differ by 0.01-0.04 in the couple's
// real data (up to ~0.44 for a synthetic worst case with hard edges, however many times re-encoded),
// while genuinely different shots of the same scene differ by ~2.6-6 and different scenes by 17+.
// 1.0 sits well clear of both sides. (Two different positions in one album can still be near-identical
// — the same photo added twice — which is why callers only ever compare ACROSS two lists.)
const SAME_PHOTO_MAX_DIFF = 1.0;
const photoThumbCanvas = document.createElement("canvas");
photoThumbCanvas.width = photoThumbCanvas.height = 32;
async function photoThumb(src) {
    const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = src;
    });
    const ctx = photoThumbCanvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data;
    const gray = new Float32Array(32 * 32);
    for (let p = 0; p < gray.length; p++) gray[p] = 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
    return { w: img.naturalWidth, h: img.naturalHeight, gray };
}
function samePhoto(a, b) {
    if (!a || !b || a.w !== b.w || a.h !== b.h) return false;
    let sum = 0;
    for (let p = 0; p < a.gray.length; p++) sum += Math.abs(a.gray[p] - b.gray[p]);
    return sum / a.gray.length < SAME_PHOTO_MAX_DIFF;
}

// ── Recovery mode (?recover=1) ─────────────────────────────────────────────────────────────────────
// Normal launches pull the cloud's state down within seconds and overwrite what's on the device, so a
// device that still holds the only good copy of something the cloud lost would destroy it just by
// being opened. This screen replaces the app for that case: it never reads from the cloud on its own,
// never cleans up or wipes the local database, and lets the person push what THIS device has back up,
// one place at a time — text (name/date/comments) and photos separately, because the two travel as
// different cloud nodes and one can be intact while the other isn't.
async function runRecoveryMode() {
    const app = document.getElementById("app-container");
    if (app) app.style.display = "none";

    const email = (firebase.auth().currentUser || {}).email || "";
    const owner = localStorage.getItem(LOCAL_DB_ROOM_KEY);
    const all = (await db.places.toArray()).filter(p => p.isDeleted !== 1 && p.isVisited !== -1);
    all.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ko"));
    const byId = new Map(all.map(p => [String(p.id), p]));

    const photosOf = (p) => p.photos || (p.photo ? [p.photo] : []);
    const dateText = (p) => formatDisplayDateRange(p.createdAt || p.date, p.endDate) || "날짜 없음";
    const commentLine = (label, v) => `${escapeHtml(label)}: ${v ? escapeHtml(v) : "<span style='color:#aaa'>(없음)</span>"}`;
    const cloudBase = () => `${getFirebaseDbUrl()}/aura-rooms/${encodeURIComponent(syncRoomId)}`;

    const panel = document.createElement("div");
    panel.id = "recovery-panel";
    panel.style.cssText = "position:fixed;inset:0;overflow:auto;background:#fff7f9;color:#333;z-index:5000;padding:14px 14px 90px;font:14px/1.5 -apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif";
    const btn = "border:1px solid #ff6584;background:#fff;color:#e0396c;border-radius:10px;padding:7px 10px;font-size:13px;font-weight:700;margin:4px 6px 0 0";
    panel.innerHTML = `
        <h2 style="margin:0 0 6px;font-size:18px">🧰 복구 모드</h2>
        <div style="background:#fff;border:1px solid #ffd0da;border-radius:12px;padding:10px 12px;margin-bottom:10px;font-size:13px">
            이 화면에서는 <b>클라우드에서 아무것도 받아오지 않고</b>, 이 기기에 저장된 내용도 지우거나 바꾸지 않아요.<br>
            이 기기에 남아 있는 장소를 확인하고, 필요한 것만 클라우드로 올릴 수 있어요.<br>
            <span style="color:#888">방: <b>${escapeHtml(syncRoomId)}</b> · 계정: ${escapeHtml(email)} · 이 기기의 장소 ${all.length}곳</span>
            ${owner !== null && owner !== syncRoomId ? `<div style="color:#c0392b;margin-top:4px">⚠ 이 기기의 데이터는 '${escapeHtml(owner)}' 방 것일 수 있어요.</div>` : ""}
        </div>
        <input id="rc-search" type="search" placeholder="장소 이름으로 찾기 (예: 성산)" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #ddd;border-radius:12px;font-size:15px;margin-bottom:10px">
        <div id="rc-list"></div>
        <div style="position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #eee;padding:10px 14px;text-align:center">
            <a href="${location.pathname}?room=${encodeURIComponent(syncRoomId)}" style="color:#e0396c;font-weight:700">복구 모드 끝내기 (정상 모드로 열기)</a>
            <div style="color:#999;font-size:11px">정상 모드로 열면 다시 클라우드와 동기화돼요.</div>
        </div>`;
    document.body.appendChild(panel);

    const list = panel.querySelector("#rc-list");
    const render = (filter) => {
        const q = (filter || "").trim().toLowerCase();
        const shown = all.filter(p => !q || (p.name || "").toLowerCase().includes(q));
        if (shown.length === 0) {
            list.innerHTML = `<div style="color:#888;padding:20px;text-align:center">${all.length === 0 ? "이 기기에는 저장된 장소가 없어요." : "일치하는 장소가 없어요."}</div>`;
            return;
        }
        list.innerHTML = shown.map(p => `
            <div class="rc-row" data-id="${p.id}" style="background:#fff;border:1px solid #eee;border-radius:14px;padding:11px 12px;margin-bottom:10px">
                <div style="font-weight:800;font-size:15px">${escapeHtml(p.name)} <span style="font-weight:600;font-size:11px;color:#888">${p.isVisited === 1 ? "다녀온 곳" : "위시리스트"}</span></div>
                <div style="font-size:13px;color:#555;margin-top:2px">📅 ${escapeHtml(dateText(p))} · 📷 ${photosOf(p).length}장</div>
                <div style="font-size:13px;color:#555">💬 ${commentLine(partnerAName, p.commentA)} / ${commentLine(partnerBName, p.commentB)}</div>
                <div>
                    <button class="rc-btn" data-act="compare" style="${btn}">클라우드와 비교</button>
                    <button class="rc-btn" data-act="text" style="${btn}">글자 정보 올리기</button>
                    <button class="rc-btn" data-act="photos" style="${btn}">사진 합쳐서 올리기</button>
                </div>
                <div class="rc-status" style="font-size:12.5px;margin-top:6px;color:#555;white-space:pre-wrap"></div>
            </div>`).join("");
    };
    render("");
    panel.querySelector("#rc-search").addEventListener("input", (e) => render(e.target.value));

    async function cloudSummary(p) {
        const key = encodeURIComponent(placeNameKey(p.name));
        const [node, shallow] = await Promise.all([
            fetchJsonWithTimeout(`${cloudBase()}/places/${key}.json?t=${Date.now()}`, 15000),
            fetchJsonWithTimeout(`${cloudBase()}/photos/${key}/imgList.json?shallow=true&t=${Date.now()}`, 15000)
        ]);
        return { node, photos: shallow ? Object.keys(shallow).length : 0 };
    }

    async function doAction(act, p, status) {
        if (act === "compare") {
            status.textContent = "클라우드 확인 중…";
            const { node, photos } = await cloudSummary(p);
            if (!node) { status.textContent = `클라우드에 이 장소가 없어요 (사진 ${photos}장).`; return; }
            status.textContent =
                `☁ 클라우드: ${node.isDeleted === 1 ? "삭제 표시됨 · " : ""}📅 ${formatDisplayDateRange(node.createdAt, node.endDate) || "날짜 없음"} · 📷 ${photos}장\n` +
                `☁ 코멘트: ${partnerAName}: ${node.commentA || "(없음)"} / ${partnerBName}: ${node.commentB || "(없음)"}\n` +
                `📱 이 기기: 📅 ${dateText(p)} · 📷 ${photosOf(p).length}장`;
            return;
        }
        if (act === "text") {
            status.textContent = "글자 정보를 올리는 중…";
            await savePlaceToCloud(p.id);
            const { node } = await cloudSummary(p);
            const same = node
                && (node.commentA || "") === (p.commentA || "") && (node.commentB || "") === (p.commentB || "")
                && (node.createdAt || null) === (p.createdAt || null) && (node.endDate || null) === (p.endDate || null);
            status.textContent = same
                ? "✅ 글자 정보(날짜·코멘트 등)를 클라우드에 올렸고, 다시 읽어 확인했어요. 사진은 건드리지 않았어요."
                : "⚠ 올렸지만 클라우드 내용이 아직 다르게 보여요. 잠시 후 '클라우드와 비교'로 확인하고, 그래도 다르면 다시 눌러주세요.";
            return;
        }
        if (act === "photos") {
            // MERGE, never overwrite: take the cloud's photos, add the ones only this device has, and upload
            // that union — so neither side's photos can be lost, whichever list is the longer or newer one.
            const local = photosOf(p);
            if (local.length === 0) { status.textContent = "이 기기에는 사진이 없어서 올릴 게 없어요."; return; }
            const key = encodeURIComponent(placeNameKey(p.name));
            status.textContent = "클라우드의 사진 목록 확인 중…";
            const shallow = await fetchJsonWithTimeout(`${cloudBase()}/photos/${key}/imgList.json?shallow=true&t=${Date.now()}`, 15000);
            const idx = shallow ? Object.keys(shallow).map(Number).filter(Number.isInteger).sort((a, b) => a - b) : [];
            const cloudList = new Array(idx.length);
            let got = 0, cursor = 0, failed = false;
            await Promise.all(Array.from({ length: Math.min(PHOTO_DOWNLOAD_CONCURRENCY, idx.length) }, async () => {
                while (!failed && cursor < idx.length) {
                    const n = cursor++;
                    try {
                        const data = await fetchPhotoPart(`${cloudBase()}/photos/${key}/imgList/${idx[n]}.json?t=${Date.now()}`);
                        if (typeof data !== "string" || !data) throw new Error("빈 사진");
                        cloudList[n] = data;
                        status.textContent = `클라우드 사진 받아서 비교하는 중… ${++got}/${idx.length}`;
                    } catch (e) { failed = true; }
                }
            }));
            if (failed) { status.textContent = "⚠ 클라우드 사진을 다 받지 못해서 합칠 수 없어요. 연결을 확인하고 다시 눌러주세요. (아무것도 바꾸지 않았어요)"; return; }
            // Which of this device's photos does the cloud NOT already have? Exact string matches are
            // free; anything else is compared by how it looks (see photoThumb). Only device-vs-cloud is
            // compared — photos within one list are never merged or dropped. A photo that can't be
            // decoded is kept: when unsure, add it rather than risk losing it.
            const have = new Set(cloudList);
            const unmatched = local.filter(src => !have.has(src));
            const onlyHere = [];
            if (unmatched.length > 0) {
                status.textContent = `같은 사진인지 화면으로 비교하는 중… (0/${cloudList.length + unmatched.length})`;
                const cloudThumbs = [];
                for (let n = 0; n < cloudList.length; n++) {
                    try { cloudThumbs.push(await photoThumb(cloudList[n])); } catch (e) { cloudThumbs.push(null); }
                    if (n % 10 === 0) status.textContent = `같은 사진인지 화면으로 비교하는 중… (${n}/${cloudList.length + unmatched.length})`;
                }
                for (let n = 0; n < unmatched.length; n++) {
                    let t = null;
                    try { t = await photoThumb(unmatched[n]); } catch (e) { /* undecodable: keep it */ }
                    if (!t || !cloudThumbs.some(c => samePhoto(c, t))) onlyHere.push(unmatched[n]);
                    if (n % 10 === 0) status.textContent = `같은 사진인지 화면으로 비교하는 중… (${cloudList.length + n}/${cloudList.length + unmatched.length})`;
                }
            }
            if (onlyHere.length === 0) {
                status.textContent = `이 기기의 사진 ${local.length}장은 모두 이미 클라우드(${cloudList.length}장)에 있어요. 올릴 게 없어요.`;
                return;
            }
            const union = cloudList.concat(onlyHere);
            // Keep a copy of the cloud's current list on this device before replacing it.
            try {
                const bk = new Dexie("AuraManualBackupDB");
                bk.version(1).stores({ backups: "id" });
                await bk.backups.put({ id: `${placeNameKey(p.name)}-cloud-${new Date().toISOString()}`, photos: cloudList, savedAt: Date.now() });
                bk.close();
            } catch (e) { console.warn("[Recovery] local backup failed (continuing):", e); }
            status.textContent = `클라우드 ${cloudList.length}장 + 이 기기에만 있던 ${onlyHere.length}장 = ${union.length}장을 올리는 중… (시간이 걸려요)`;
            await db.places.update(p.id, { photos: union, photo: union[0] });
            invalidatePlacesSnapshot();
            await uploadPhotoToCloud(p.id, union);
            const { photos: after } = await cloudSummary(p);
            status.textContent = after === union.length
                ? `✅ 사진 ${union.length}장(클라우드 ${cloudList.length} + 이 기기에만 있던 ${onlyHere.length})을 올렸고 확인했어요. 어느 쪽 사진도 잃지 않았어요.`
                : `⚠ 올린 뒤 클라우드의 사진은 ${after}장이에요 (목표 ${union.length}장). 잠시 후 '클라우드와 비교'로 확인하고 다시 눌러주세요.`;
            return;
        }
    }

    // Anything that writes needs a second tap within 5 seconds, so a stray touch can't overwrite the cloud.
    const armed = new Map();
    list.addEventListener("click", async (e) => {
        const b = e.target.closest(".rc-btn");
        if (!b) return;
        const row = b.closest(".rc-row");
        const p = byId.get(row.dataset.id);
        const status = row.querySelector(".rc-status");
        const act = b.dataset.act;
        const k = `${p.id}:${act}`;
        if (act !== "compare") {
            if (!armed.has(k)) {
                const label = b.textContent;
                b.textContent = "한 번 더 누르면 실행";
                armed.set(k, setTimeout(() => { armed.delete(k); b.textContent = label; }, 5000));
                return;
            }
            clearTimeout(armed.get(k));
            armed.delete(k);
            b.textContent = act === "text" ? "글자 정보 올리기" : "사진 합쳐서 올리기";
        }
        b.disabled = true;
        try {
            await doAction(act, p, status);
        } catch (err) {
            status.textContent = "❌ 실패: " + (err && err.message ? err.message : err);
        } finally {
            b.disabled = false;
        }
    });
}
