"""
'매장 찾기' 탭 데이터 만들기

입력  엑셀 '제휴 매장(정리)' 탭 + 추천 피드 제휴 매장(JSON Lines, 선택)
출력  docs/stores.json              공개 정보 (매장 기본·날짜·위치·공간·소개)
      docs/stores_private.enc.json  담당자·휴대폰·이메일·해지사유 (docs/stores_lock.json의 공개키로 암호화)

사용  python build_stores.py 엑셀.xlsx [--feed partners.txt] [--photos docs/img/stores]

규칙
- 열은 순서가 아니라 머리글 이름으로 찾는다. 아래 목록에 없는 열은 어디에도 내보내지 않는다.
- 공개 파일에 휴대폰 번호나 이메일 형태가 하나라도 있으면 저장하지 않고 멈춘다.
- stores_lock.json이 없으면 연락처 파일은 만들지 않는다. 평문으로는 절대 저장하지 않는다.
"""
import argparse
import base64
import datetime as dt
import json
import os
import re
import sys
import warnings

SHEET = "제휴 매장(정리)"
DOCS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "docs")

# 엑셀 머리글 → 공개 파일 항목
PUBLIC = {
    "지점코드": "code", "제휴처명": "name", "상태": "status",
    "앱 노출 날짜": "expose", "계약 일자": "contract", "재계약 시점": "renew", "해지일자": "term",
    "시/도": "sido", "구/군": "gugun", "주소": "address", "위도": "lat", "경도": "lng",
    "가까운 역": "near", "거점역": "hub", "거점역 직선거리(km)": "hubKm",
    "매장크기": "size", "공간 형태": "type", "공간 특성": "feature", "테마": "theme", "무드": "mood",
    "예상 수용 인원": "cap", "8인 착석": "seat8", "대관 가능": "rent",
    "독서모임 운영 여부": "bookclub", "행사·프로그램 운영": "event", "모임 적합도": "fit",
}
# 엑셀 머리글 → 잠금 파일 항목
PRIVATE = {"담당자": "manager", "휴대폰번호": "phone", "이메일": "email", "해지사유": "termReason"}
# 일부러 내보내지 않는 열 (매장 평가·내부 메모)
SKIP = {"매장 이슈", "부적합도 사유", "협업도", "참여 니즈", "판단 근거", "확인할 점", "확인 수준", "확인일"}
REQUIRED = ["지점코드", "제휴처명", "상태", "앱 노출 날짜", "시/도", "구/군", "담당자", "휴대폰번호", "이메일"]
LISTS = {"theme", "mood", "feature"}
EMPTY = {"", "-", "불명", "미확인", "기록 없음"}

PHONE = re.compile(r"01[016789][\s.\-)]*\d{3,4}[\s.\-]*\d{4}")
EMAIL = re.compile(r"[\w.+\-]+@[\w\-]+\.[\w.\-]+")


def clean(v):
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, str):
        v = v.strip()
    return None if v is None or v in EMPTY else v


def read_sheet(path):
    import openpyxl
    warnings.filterwarnings("ignore")
    ws = openpyxl.load_workbook(path, data_only=True)[SHEET]
    head = [str(c.value or "").split("\n")[0].strip() for c in ws[1]]
    missing = [h for h in REQUIRED if h not in head]
    if missing:
        sys.exit(f"머리글을 찾지 못했습니다: {missing}")
    unknown = [h for h in head if h and h not in PUBLIC and h not in PRIVATE and h not in SKIP]
    if unknown:
        print(f"[알림] 분류되지 않은 열은 내보내지 않습니다: {unknown}")
    return [dict(zip(head, r)) for r in ws.iter_rows(min_row=2, values_only=True) if r[head.index("지점코드")] is not None]


def read_feed(path):
    feed = {}
    if path:
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.startswith("{"):
                    d = json.loads(line)["data"]
                    feed[str(d.get("code"))] = d
    return feed


def http(url):
    return url if isinstance(url, str) and url.startswith("https://") else None


def build(rows, feed, photo_dir):
    stores, private, seen = [], {}, set()
    for r in rows:
        s = {key: clean(r.get(h)) for h, key in PUBLIC.items()}
        s["code"], s["name"] = str(s["code"]), str(s["name"])
        if s["code"] in seen:
            sys.exit(f"지점코드가 중복됩니다: {s['code']}")
        seen.add(s["code"])
        for k in LISTS:
            if s[k]:
                s[k] = [x.strip() for x in re.split(r",(?!\d{3})", str(s[k])) if x.strip()]
        # 평가로 읽힐 수 있어 '적합'만 남긴다
        s["fit"] = True if s["fit"] == "적합" else None
        for k, yes in (("rent", "가능"), ("seat8", "가능"), ("bookclub", "운영중"), ("event", "있음")):
            s[k] = True if s[k] == yes else None

        f = feed.get(s["code"], {})
        info = f.get("info") or {}
        s["intro"], s["detail"], s["memo"] = (clean(info.get(k)) for k in ("intro", "detail", "memo"))
        s["naver"] = http(info.get("naver"))
        s["ig"] = f.get("ig") if re.fullmatch(r"[\w.]+", f.get("ig") or "") else None
        s["photo"] = os.path.exists(os.path.join(photo_dir, s["code"] + ".webp")) or None
        stores.append({k: v for k, v in s.items() if v not in (None, [], "")})

        p = {key: clean(r.get(h)) for h, key in PRIVATE.items()}
        p = {k: str(v) for k, v in p.items() if v is not None}
        if p:
            private[s["code"]] = p
    return stores, private


def check_public(stores):
    bad = [f"{s['code']} {s['name']}: {k}" for s in stores for k, v in s.items()
           for t in (v if isinstance(v, list) else [v]) if PHONE.search(str(t)) or EMAIL.search(str(t))]
    if bad:
        sys.exit("공개 항목에 휴대폰 번호나 이메일이 섞여 있어 저장하지 않았습니다.\n" + "\n".join(bad))


def encrypt(private, lock_path, out_path):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    with open(lock_path, encoding="utf-8") as f:
        lock = json.load(f)
    pub = serialization.load_der_public_key(base64.b64decode(lock["pub"]))
    key, iv = AESGCM.generate_key(256), os.urandom(12)
    body = AESGCM(key).encrypt(iv, json.dumps(private, ensure_ascii=False).encode(), None)
    wrapped = pub.encrypt(key, padding.OAEP(padding.MGF1(hashes.SHA256()), hashes.SHA256(), None))
    b64 = lambda b: base64.b64encode(b).decode()
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"v": 1, "key": b64(wrapped), "iv": b64(iv), "data": b64(body)}, f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("xlsx")
    ap.add_argument("--feed")
    ap.add_argument("--docs", default=DOCS)
    a = ap.parse_args()
    stores, private = build(read_sheet(a.xlsx), read_feed(a.feed), os.path.join(a.docs, "img", "stores"))
    check_public(stores)
    now = dt.datetime.now(dt.timezone(dt.timedelta(hours=9)))
    with open(os.path.join(a.docs, "stores.json"), "w", encoding="utf-8") as f:
        json.dump({"updated_at": now.strftime("%Y-%m-%d %H:%M"), "stores": stores}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"stores.json: {len(stores)}곳 (사진 {sum('photo' in s for s in stores)}, 소개 {sum('intro' in s for s in stores)})")
    lock = os.path.join(a.docs, "stores_lock.json")
    if os.path.exists(lock):
        encrypt(private, lock, os.path.join(a.docs, "stores_private.enc.json"))
        print(f"stores_private.enc.json: {len(private)}곳 암호화")
    else:
        print("[알림] stores_lock.json이 없어 연락처 파일은 만들지 않았습니다.")


if __name__ == "__main__":
    main()
