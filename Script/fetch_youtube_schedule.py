"""Fallback schedule ingestion from G.O.T Games' public YouTube Community Posts.

Discord remains the primary source. This fallback only accepts a clearly labelled
weekly schedule post with a flyer image that passes the existing OCR/date/timezone
validation. Unavailable or changed YouTube markup is a safe no-op.
"""
import datetime as dt
import hashlib
import json
import re
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

from fetch_schedule import read_json, write_atomic
from parse_schedule import parse_image

CHANNEL = "https://www.youtube.com/@GOTGames/posts"
CHANNEL_ID = "UCEpGO4cx6j0PBc5LzkmtYdw"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"
MAX_PAGE = 16 * 1024 * 1024
PARSER_VERSION = 2
MAX_IMAGE = 12 * 1024 * 1024
WEEKLY = re.compile(r"\bweekly\s+schedule\b", re.I)
IMAGE_HOSTS = ("ggpht.com", "googleusercontent.com", "ytimg.com")


def get(url, limit):
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("Only HTTPS sources are accepted")
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})
    with urllib.request.urlopen(request, timeout=30) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Response exceeded the size limit")
    return data


def balanced_object(source, start):
    start = source.find("{", start)
    if start < 0:
        return None
    depth = 0
    quoted = escaped = False
    for i in range(start, len(source)):
        c = source[i]
        if quoted:
            if escaped: escaped = False
            elif c == "\\": escaped = True
            elif c == '"': quoted = False
        elif c == '"': quoted = True
        elif c == "{": depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                try:
                    value = json.loads(source[start:i+1])
                    return value if isinstance(value, dict) else None
                except json.JSONDecodeError:
                    return None
    return None


def initial_data(html):
    for match in re.finditer(r"ytInitialData\s*=", html):
        value = balanced_object(html, match.end())
        if value: return value
    raise ValueError("The public YouTube page did not expose readable post data")


def walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values(): yield from walk(child)
    elif isinstance(value, list):
        for child in value: yield from walk(child)


def text_of(value):
    if isinstance(value, str): return value.strip()
    parts = []
    for node in walk(value):
        if isinstance(node.get("simpleText"), str): parts.append(node["simpleText"])
        for run in node.get("runs", []) if isinstance(node.get("runs"), list) else []:
            if isinstance(run, dict) and isinstance(run.get("text"), str): parts.append(run["text"])
    return " ".join(dict.fromkeys(p.strip() for p in parts if p and p.strip()))


def published(value, now):
    raw = text_of(value).strip()
    match = re.search(r"\b(\d+|a|an)\s+(minute|hour|day|week|month|year)s?\s+ago\b", raw, re.I)
    if match:
        amount = 1 if match.group(1).lower() in {"a", "an"} else int(match.group(1))
        unit = match.group(2).lower()
        days = {"minute": 1/1440, "hour": 1/24, "day": 1, "week": 7, "month": 30, "year": 365}[unit]
        return now - dt.timedelta(days=amount*days)
    for fmt in ("%b %d, %Y", "%B %d, %Y", "%Y-%m-%d"):
        try: return dt.datetime.strptime(raw, fmt).replace(tzinfo=dt.timezone.utc)
        except ValueError: pass
    return None


def image_urls(attachment):
    found = []
    for node in walk(attachment):
        for key, value in node.items():
            if "image" not in key.lower() or not isinstance(value, (dict, list)): continue
            for image_node in walk(value):
                url = image_node.get("url")
                if isinstance(url, str):
                    parts = urllib.parse.urlsplit(url)
                    host = (parts.hostname or "").lower()
                    if parts.scheme == "https" and any(host == h or host.endswith("."+h) for h in IMAGE_HOSTS):
                        found.append(url)
    return list(dict.fromkeys(found))


def parse_posts(html, now):
    data = initial_data(html)
    posts, seen = [], set()
    for node in walk(data):
        renderer = node.get("backstagePostRenderer")
        if not isinstance(renderer, dict): continue
        post_id = renderer.get("postId") or renderer.get("id")
        if not isinstance(post_id, str) or not post_id or post_id in seen: continue
        seen.add(post_id)
        content = text_of(renderer.get("contentText", {}))
        header = text_of(renderer.get("header", {}))
        attachment = renderer.get("backstageAttachment", {})
        images = image_urls(attachment)
        date = published(renderer.get("publishedTimeText") or renderer.get("publishedAt") or {}, now)
        posts.append({"id":post_id,"url":"https://www.youtube.com/post/"+post_id,
                      "text":(header+" "+content).strip(),"images":images,"published":date})
    return posts


def run(root=Path("."), html=None, now=None):
    root=Path(root); now=now or dt.datetime.now(dt.timezone.utc)
    try:
        if html is None:
            failures=[]
            for url in (CHANNEL, f"https://www.youtube.com/channel/{CHANNEL_ID}/posts"):
                try:
                    html=get(url, MAX_PAGE).decode("utf-8","replace")
                    if "ytInitialData" in html: break
                    failures.append(url+": no embedded post data")
                    html=None
                except Exception as error:
                    failures.append(url+": "+str(error))
            if html is None: raise RuntimeError("; ".join(failures))
        posts=parse_posts(html,now)
    except Exception as error:
        print("YouTube Community fallback unavailable:",error);return False

    current=read_json(root/"schedule.json",{})
    if not isinstance(current,dict) or not isinstance(current.get("events"),list):
        print("Published schedule is invalid; YouTube fallback skipped.");return False
    candidates=[p for p in posts if WEEKLY.search(p["text"]) and p["images"] and p["published"]]
    if not candidates:
        print("No public weekly-schedule post with a flyer found; schedule retained.");return False
    post=max(candidates,key=lambda p:p["published"])
    print("Inspecting latest public weekly schedule:",post["url"])
    discord=read_json(root/"schedule"/"message.json",{})
    try: discord_date=dt.datetime.fromisoformat(discord.get("posted","").replace("Z","+00:00"))
    except (ValueError,AttributeError): discord_date=None
    if discord_date and discord_date.tzinfo is None: discord_date=discord_date.replace(tzinfo=dt.timezone.utc)
    if discord_date and post["published"] <= discord_date.astimezone(dt.timezone.utc):
        print("Discord schedule is newer; YouTube fallback left it unchanged.");return False

    try:
        from fetch_schedule import decode_flyer
        state=read_json(root/"schedule"/"youtube-state.json",{})
        discord_state=read_json(root/"schedule"/"state.json",{})
        flyer=parsed=digest=None
        failures=[]
        # YouTube exposes several thumbnail sizes for one post. Try each image
        # until a full-size, readable weekly flyer passes the existing checks.
        debug_dir=Path("schedule-debug");debug_dir.mkdir(exist_ok=True)
        for image_index,image_url in enumerate(post["images"]):
            try:
                raw_image=get(image_url,MAX_IMAGE)
                (debug_dir/f"youtube-image-{image_index+1}.bin").write_bytes(raw_image)
                candidate=decode_flyer(raw_image)
                candidate_digest=hashlib.sha256(candidate).hexdigest()
                with tempfile.TemporaryDirectory() as folder:
                    path=Path(folder)/"flyer.png";path.write_bytes(candidate)
                    candidate_parsed=parse_image(path,post["published"])
                flyer,digest,parsed=candidate,candidate_digest,candidate_parsed
                break
            except Exception as error:
                failures.append(str(error))
                print("YouTube image variant rejected:",error)
        if parsed is None:
            raise RuntimeError("No YouTube image variant passed flyer validation: "+"; ".join(failures))
        if state.get("id")==post["id"] and state.get("sha256")==digest and state.get("parser_version")==PARSER_VERSION:
            print("YouTube post already processed.");return False
        if discord_state.get("image_sha256")==digest:
            write_atomic(root/"schedule"/"youtube-state.json",{"id":post["id"],"url":post["url"],"sha256":digest,"status":"same_as_discord","parser_version":PARSER_VERSION})
            print("YouTube flyer matches Discord; no duplicate schedule created.");return False
        if parsed["weekStart"] < current.get("weekStart",""):
            print("YouTube flyer is older than the published week; schedule retained.");return False
        archive=root/"schedule"/"archive";old_week=current.get("weekStart","")
        if old_week and old_week != parsed["weekStart"]:
            write_atomic(archive/(old_week+".json"),current)
        image_path="schedule/images/"+digest[:24]+".png"
        write_atomic(root/image_path,flyer);write_atomic(root/"schedule"/"latest.png",flyer)
        old={(e.get("title"),e.get("start"),e.get("platform")):e for e in current["events"] if isinstance(e,dict)}
        events=[]
        for event in parsed["events"]:
            previous=old.get((event.get("title"),event.get("start"),event.get("platform")),{})
            merged={**previous,**event}
            if previous.get("patreon_check"): merged["patreon_check"]=previous["patreon_check"]
            if previous.get("url") and not event.get("url"): merged["url"]=previous["url"]
            events.append(merged)
        updated={**current,**parsed,"events":events,"image":image_path,"source":"youtube_community",
                 "sourceUrl":post["url"],"youtubeSource":{"postId":post["id"],"postUrl":post["url"],
                 "publishedAt":post["published"].isoformat().replace("+00:00","Z")},
                 "updated":now.isoformat().replace("+00:00","Z")}
        if old_week != parsed["weekStart"]:
            updated.pop("patreonChecked",None);updated.pop("patreonCheckSummary",None)
        write_atomic(root/"schedule.json",updated)
        write_atomic(archive/(parsed["weekStart"]+".json"),updated)
        write_atomic(root/"schedule"/"youtube-state.json",{"id":post["id"],"url":post["url"],"sha256":digest,"status":"published","parser_version":PARSER_VERSION})
        print("Published YouTube schedule",parsed["weekStart"],"from",post["url"])
        return True
    except Exception as error:
        print("YouTube flyer rejected; current schedule retained:",error);return False


if __name__=="__main__":
    run()
