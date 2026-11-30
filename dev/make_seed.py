"""Builds dev/seed.json — the fake room that dev/mock-server.js serves to the demo mode.

    python dev/make_seed.py

Everything is invented: two partners (하늘 = A, 바다 = B), places around Seoul, generated photos
(gradient cards with a label, so you can tell which photo is which in a slider), ~45 days of moods and
answers, bucket items, the 사용 설명서, meals and a 꾸민 사진. Dates are relative to the day you run it,
so 다가오는 약속 always has something upcoming. Needs Pillow.
"""
import base64
import colorsys
import io
import json
import os
import random
from datetime import date, datetime, timedelta

from PIL import Image, ImageDraw, ImageFont

ROOM = "demo"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "seed.json")
EMAIL_A = "demo-a@aura.test"
EMAIL_B = "demo-b@aura.test"

random.seed(20261130)
TODAY = date.today()
NOW_MS = int(datetime.now().timestamp() * 1000)


def ms_days_ago(n, hour=20):
    d = datetime.combine(TODAY - timedelta(days=n), datetime.min.time()) + timedelta(hours=hour)
    return int(d.timestamp() * 1000)


def ymd(n_days_from_today):
    return (TODAY + timedelta(days=n_days_from_today)).isoformat()


def font(size):
    for f in ("C:/Windows/Fonts/malgunbd.ttf", "C:/Windows/Fonts/malgun.ttf",
              "/System/Library/Fonts/AppleSDGothicNeo.ttc", "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf"):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def photo(label, sub="", hue=None, size=(960, 720), quality=80):
    """A gradient card with a big label — a stand-in photo that's easy to tell apart."""
    w, h = size
    hue = random.random() if hue is None else hue
    c1 = [int(v * 255) for v in colorsys.hsv_to_rgb(hue, 0.45, 0.95)]
    c2 = [int(v * 255) for v in colorsys.hsv_to_rgb((hue + 0.12) % 1, 0.65, 0.70)]
    mix = lambda t: tuple(int(c1[i] * (1 - t) + c2[i] * t) for i in range(3))
    corners = Image.new("RGB", (2, 2))
    corners.putdata([mix(0), mix(0.4), mix(0.6), mix(1)])
    img = corners.resize((w, h), Image.BILINEAR)
    d = ImageDraw.Draw(img)
    for _ in range(6):
        r = random.randint(w // 14, w // 5)
        cx, cy = random.randint(0, w), random.randint(0, h)
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(255, 255, 255), width=max(2, w // 240))
    big = font(max(18, w // 11))
    small = font(max(12, w // 26))
    bb = d.textbbox((0, 0), label, font=big)
    d.text(((w - (bb[2] - bb[0])) / 2, h * 0.40 - (bb[3] - bb[1]) / 2), label, font=big, fill=(255, 255, 255),
           stroke_width=max(1, w // 300), stroke_fill=(60, 40, 60))
    if sub:
        bb = d.textbbox((0, 0), sub, font=small)
        d.text(((w - (bb[2] - bb[0])) / 2, h * 0.62), sub, font=small, fill=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def name_key(name):
    out = name.strip().lower()
    for ch in '/\\?%*:|"<>. ':
        out = out.replace(ch, "_")
    return out


room = {
    "partnerAName": "하늘",
    "partnerBName": "바다",
    # No naverClientId / kakaoApiKey: the app's defaults work on localhost:8124, room 77's Naver key doesn't.
    "dates": {
        "anniversary": (TODAY - timedelta(days=412)).isoformat(),
        "birthdayA": {"md": (TODAY + timedelta(days=9)).strftime("%m-%d"), "lunar": False},
        "birthdayB": {"md": "03-21", "lunar": False},
    },
    "places": {},
    "photos": {},
    "photoVersions": {},
}

# ── places ─────────────────────────────────────────────────────────────────────────────────────────
# (name, category, lat, lng, address, visited?, days from today or None, photo count, comment A, comment B)
PLACES = [
    ("어니언 성수", "Cafe", 37.5446, 127.0581, "서울 성동구 아차산로9길 8", True, -6, 3,
     "빵 진짜 맛있었다 🥐", "다음엔 아침 일찍 오자!"),
    ("서울숲", "Park", 37.5444, 127.0374, "서울 성동구 뚝섬로 273", True, -13, 12,
     "사슴 봤다 🦌 사진 많이 찍었어", "날씨 최고였던 날"),
    ("을지로 노가리골목", "Bar", 37.5664, 126.9911, "서울 중구 을지로13길", True, -27, 2,
     "노가리에 맥주 🍺", ""),
    ("국립현대미술관 서울", "Museum", 37.5788, 126.9800, "서울 종로구 삼청로 30", True, -41, 4,
     "전시 생각보다 좋았어", "삼청동 산책까지 완벽"),
    ("몽탄", "Restaurant", 37.5357, 126.9727, "서울 용산구 백범로99길 50", True, -58, 1,
     "웨이팅 2시간 ㅋㅋ", "그래도 또 갈래"),
    ("한강 반포공원", "Park", 37.5101, 126.9958, "서울 서초구 신반포로11길 40", True, -75, 6,
     "무지개분수 🌈", "치킨 시켜 먹은 날"),
    ("익선동 한옥거리", "Other", 37.5741, 126.9895, "서울 종로구 익선동", True, -96, 0,
     "", "한복 입고 또 오자"),
    ("롯데월드", "Other", 37.5111, 127.0982, "서울 송파구 올림픽로 240", False, 5, 0, "", ""),
    ("남산서울타워", "Other", 37.5512, 126.9882, "서울 용산구 남산공원길 105", False, 12, 0, "", ""),
    ("런던베이글뮤지엄 안국", "Cafe", 37.5794, 126.9861, "서울 종로구 북촌로4길 20", False, None, 0, "", ""),
    ("광장시장", "Restaurant", 37.5700, 126.9996, "서울 종로구 창경궁로 88", False, None, 0, "", ""),
    ("석촌호수", "Park", 37.5097, 127.1035, "서울 송파구 잠실동", False, None, 0, "", ""),
    ("뚝섬 한강공원", "Park", 37.5294, 127.0699, "서울 광진구 자양동", False, -20, 0, "", ""),
]

for i, (name, cat, lat, lng, addr, visited, day, n_photos, ca, cb) in enumerate(PLACES):
    key = name_key(name)
    place = {
        "name": name, "category": cat, "lat": lat, "lng": lng, "notes": addr,
        "isVisited": 1 if visited else 0, "review": "", "peopleCount": 2, "priority": "medium",
        "createdAt": ymd(day) if day is not None else "", "endDate": None,
    }
    if ca:
        place["commentA"] = ca
    if cb:
        place["commentB"] = cb
    room["places"][key] = place
    if n_photos:
        hue = (i * 0.13) % 1
        imgs = [photo(name, f"{k + 1} / {n_photos}", hue=(hue + k * 0.04) % 1) for k in range(n_photos)]
        ts = ms_days_ago(-day if day and day < 0 else 1)
        room["photos"][key] = {"img": imgs[0], "imgList": imgs, "ts": ts}
        room["photoVersions"][key] = ts

room["timestamp"] = NOW_MS - 3600_000
room["photosVersion"] = NOW_MS - 3600_000

# ── 오늘의 우리 ────────────────────────────────────────────────────────────────────────────────────
MOODS = [("😊", "좋아"), ("🥰", "설레"), ("🤩", "신나"), ("😌", "평온"), ("😴", "피곤")]
ANSWERS = ["떡볶이!", "같이 산책한 거", "바다 보러 가고 싶어", "오늘은 푹 자기", "영화 보자", "고기 먹자 🥩", "너 웃을 때"]
daily = {}
for n in range(1, 46):
    day = (TODAY - timedelta(days=n)).isoformat()
    entry = {"mood": {}, "answer": {}}
    for who in ("A", "B"):
        if random.random() < 0.85:
            e, t = random.choice(MOODS)
            entry["mood"][who] = {"e": e, "t": t if random.random() < 0.4 else "", "at": ms_days_ago(n, 21)}
        if random.random() < 0.8:
            entry["answer"][who] = {"t": random.choice(ANSWERS), "q": "(데모 질문) 요즘 제일 하고 싶은 건?", "at": ms_days_ago(n, 22)}
    if random.random() < 0.5:
        entry["heart"] = {"A": ms_days_ago(n, 12)}
    daily[day] = {k: v for k, v in entry.items() if v}
# Today: only the partner has done anything, so the person testing can still answer and pick a mood.
daily[TODAY.isoformat()] = {"mood": {"B": {"e": "🥰", "t": "오늘 데이트!", "at": NOW_MS - 2 * 3600_000}}}
room["daily"] = daily

room["couple"] = {
    "members": {"A": EMAIL_A, "B": EMAIL_B},
    "pet": {"name": "명똑똑", "bornAt": ms_days_ago(50, 10)},
    "presence": {"B": NOW_MS - 10 * 60_000},
    "hearts": {"A": {"n": 12, "at": ms_days_ago(1, 12)}, "B": {"n": 9, "at": ms_days_ago(2, 12)}},
    "versions": {"bucket": NOW_MS - 3600_000, "manual": NOW_MS - 3600_000, "meals": NOW_MS - 3600_000},
}

# ── 버킷리스트 · 사용 설명서 ───────────────────────────────────────────────────────────────────────
BUCKET = [
    ("✈️", "제주도 한 달 살기", None), ("🍽️", "오마카세 데이트", 30), ("🎢", "커플 사진관에서 사진 찍기", 12),
    ("🎁", "서로에게 손편지 쓰기", None), ("🏠", "드라마 시리즈 하나 정주행", None), ("💫", "오로라 보러 가기", None),
]
room["bucket"] = {}
room["bucketPhotos"] = {}
for i, (e, t, done_ago) in enumerate(BUCKET):
    bid = f"demo-b{i + 1}"
    it = {"t": t, "e": e, "by": "A" if i % 2 == 0 else "B", "at": ms_days_ago(60 - i * 3)}
    if done_ago:
        it.update({"done": ms_days_ago(done_ago), "doneBy": "B", "memo": "드디어!",
                   "thumb": photo(t, "", size=(160, 120), quality=70), "photo": True})
        room["bucketPhotos"][bid] = photo(t, "우리가 해냈다", size=(1280, 960))
    room["bucket"][bid] = it

room["manual"] = {
    "A": {"foodLove": "마라탕, 연어초밥", "foodNo": "오이", "coffee": "아이스 바닐라라떼", "loveLang": "함께하는 시간",
          "cheerUp": "맛있는 거 사주기", "at": ms_days_ago(30)},
    "B": {"foodLove": "떡볶이, 곱창", "foodNo": "고수", "allergy": "복숭아", "flower": "튤립", "color": "연보라",
          "loveLang": "인정하는 말", "at": ms_days_ago(28)},
}

# ── 서나네 식탁 ────────────────────────────────────────────────────────────────────────────────────
MEALS = [
    ("김치찌개", "dinner", 1, 4, "돼지고기 듬뿍, 김치는 묵은지로", {"A": "역대급 🔥"}, {"A": 5, "B": 4}, {"A": 1}),
    ("프렌치토스트", "breakfast", 3, 2, "", {"B": "주말 아침 최고"}, {"A": 4}, {}),
    ("까르보나라", "dinner", 8, 3, "생크림 없이 노른자로", {}, {"A": 5, "B": 5}, {"B": 1}),
    ("라면 + 계란", "night", 10, 1, "", {"A": "야식은 못 참지"}, {}, {}),
    ("연어 포케", "lunch", 17, 2, "", {}, {"B": 4}, {}),
    ("수제 버거", "dinner", 35, 4, "패티 직접 만듦", {"A": "다음엔 치즈 두 장", "B": "맛집 차려도 됨"}, {"A": 5, "B": 5}, {"A": 1, "B": 1}),
]
room["meals"] = {}
room["mealThumbs"] = {}
room["mealPhotos"] = {}
for i, (name, when, ago, n, recipe, notes, hearts, again) in enumerate(MEALS):
    mid = f"demo-m{i + 1}"
    hue = (0.05 + i * 0.17) % 1
    full = [photo(name, f"{k + 1} / {n}", hue=(hue + k * 0.05) % 1, size=(1200, 900)) for k in range(n)]
    thumbs = [photo(name, f"{k + 1} / {n}", hue=(hue + k * 0.05) % 1, size=(360, 270), quality=72) for k in range(min(2, n))]
    m = {"name": name, "time": when, "date": ymd(-ago), "at": ms_days_ago(ago, 19), "n": n}
    if recipe:
        m["recipe"] = recipe
    if notes:
        m["notes"] = notes
    if hearts:
        m["hearts"] = hearts
    if again:
        m["again"] = {k: ms_days_ago(ago - 1) for k in again}
    room["meals"][mid] = m
    room["mealThumbs"][mid] = thumbs
    room["mealPhotos"][mid] = full

# ── 꾸민 사진 ──────────────────────────────────────────────────────────────────────────────────────
room["creations"] = {
    "demo-c1": {"img": photo("서울숲 꾸민 사진", "필터 + 스티커", hue=0.9, size=(1080, 1080)), "kind": "filter",
                "createdAt": ms_days_ago(12, 23), "caption": "사슴이랑 🦌", "sources": []},
}
room["creationsVersion"] = NOW_MS - 3600_000

seed = {"aura-rooms": {ROOM: room}}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(seed, f, ensure_ascii=False)
print(f"wrote {OUT} ({os.path.getsize(OUT) // 1024} KB): {len(room['places'])} places, "
      f"{sum(len(p['imgList']) for p in room['photos'].values())} place photos, {len(room['meals'])} meals")
