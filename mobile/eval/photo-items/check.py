"""Paid step, approved by the owner: one DeepSeek image_to_image request per photo, 20 photos."""
import base64, io, json, os, time, urllib.error, urllib.parse, urllib.request
from PIL import Image, ImageOps
UA = {"User-Agent": "photo-search-eval/1.0 (one-off test)"}
PHOTOS = ["Casio F-91W watch (2023) (full-length with ruler and objects for scale).jpg","Victorinox Multitool (cropped).jpg",
 "Moka Pot (55013301353).jpg","Batman lego minifigure 1.jpg",
 "These sleek Ikea \"poäng\" chairs replace a set of older bulkier recliners, that after 8 years, became \"retired\". Its much more modern and open than before. (4884695478).jpg",
 "Raketa watch front.jpg","Zenit-E Camera with Industar 50mm lens.jpg","Arduino Uno R3 development board (3).jpg",
 "1990s FAG 6304 RSR single row deep groove ball bearing made in Germany view 2.jpg",
 "Mid 20th century Beru spark plug 175 18 U2 Ludwigsburg Germany.jpg","Daun Monstera Deliciosa.jpg",
 "Borovsk, late Hosta fruit, Oct 2026 08.jpg","Game Boy Pocket vermella (3).jpg","Multimeter Kontakt model CT-500 IMG 7731.jpg",
 "0 Couteau pliant OPINEL Numéro 12 (2).jpg","Dymkovo toy(Russia).jpg","Stacked-matryoshka-doll.jpg",
 "Makita DF330D (4403979144).jpg","FELCO 2 sécateur FELCO 2 en utilisation 13.04.2022 FELCOSA.png",
 "Makita DDF485 mit Bohrern und Lochsägen 2026-06-10.jpg"]
def get(url):
    for n in range(8):
        try: return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60).read()
        except Exception as e: err = e; print("  retry", n, e, flush=True); time.sleep(min(60, 5 * 2 ** n))
    raise err
urls = {}
for part in (PHOTOS[:10], PHOTOS[10:]):
    d = json.loads(get("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({"action":"query","format":"json",
        "titles":"|".join("File:" + t for t in part),"prop":"imageinfo","iiprop":"url","iiurlwidth":1280})))
    for p in d["query"]["pages"].values():
        if "imageinfo" in p: urls[p["title"][5:]] = p["imageinfo"][0]["thumburl"]
    time.sleep(3)
ready = []
for t in PHOTOS:
    im = ImageOps.exif_transpose(Image.open(io.BytesIO(get(urls[t])))).convert("RGB")
    # Not the published file itself: slightly turned, cropped and compressed the way the app's camera copy is.
    im = im.rotate(2, resample=Image.BICUBIC); w, h = im.size
    im = im.crop((int(w * .06), int(h * .06), int(w * .94), int(h * .94)))
    im.thumbnail((1280, 1280)); b = io.BytesIO(); im.save(b, "JPEG", quality=65); ready.append(b.getvalue()); time.sleep(3)
assert len(ready) == 20  # nothing is paid for unless every photo is ready
for i, (t, data) in enumerate(zip(PHOTOS, ready)):
    body = json.dumps({"type":"image_to_image","image":{"base64":base64.b64encode(data).decode()},"count":5}).encode()
    for n in range(4):
        start = time.time()
        try:
            r = json.loads(urllib.request.urlopen(urllib.request.Request("https://api.deepseek.com/v1/tools/search", data=body, headers={
                "Content-Type":"application/json","Authorization":"Bearer " + os.environ["PERSAI_EVAL_LLM_API_KEY"]}), timeout=90).read()); break
        except urllib.error.HTTPError as e:
            r = {"http": e.code, "body": e.read().decode(errors="replace")[:300]}
            if e.code not in (408, 429, 500, 502, 503, 504): break
            time.sleep(5 * (n + 1))
        except Exception as e: r = {"error": str(e)}; break  # may be billed: never repeated
    print(f"\n#{i} {t[:80]} | {len(data)//1024} KB, {time.time()-start:.1f} s", flush=True)
    if "results" not in r: print("  FAILED", json.dumps(r, ensure_ascii=False)); continue
    for x in r["results"]:
        print("  -", x.get("rerank_score"), "|", x.get("url"), "|", (x.get("title") or "")[:140], "|",
              " ".join((x.get("summary") or x.get("snippet") or "").split())[:220], "| img:", ((x.get("image") or {}).get("image_alt") or "")[:80])
