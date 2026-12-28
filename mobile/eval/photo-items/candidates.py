"""Free step: recent amateur photos from Wikimedia Commons, for choosing the 20 test photos."""
import io, json, os, sys, time, urllib.parse, urllib.request
from PIL import Image, ImageDraw, ImageOps
UA = {"User-Agent": "photo-search-eval/1.0"}
QUERIES = ["Makita drill","Victorinox knife","moka pot","Casio watch","Lego set","IKEA chair","Zenit camera",
  "Raketa watch","samovar","Gzhel porcelain","Khokhloma","carburetor","spark plug","Arduino board","ball bearing",
  "Monstera","Hosta","tomato cultivar","Alenka chocolate","ball valve","bicycle derailleur","Game Boy console",
  "electric kettle","sewing machine","pruning shears","headphones","multimeter","padlock"]
def get(url):
    for n in range(4):
        try: return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40).read()
        except Exception as e: err = e; time.sleep(3 * (n + 1))
    raise err
out = sys.argv[1]; os.makedirs(out, exist_ok=True); index = {}
for qi, q in enumerate(QUERIES):
    try:
        d = json.loads(get("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({
            "action":"query","format":"json","generator":"search","gsrnamespace":6,"gsrlimit":6,
            "gsrsearch":q + " filetype:bitmap","gsrsort":"create_timestamp_desc",
            "prop":"imageinfo","iiprop":"url|mime|timestamp|extmetadata","iiurlwidth":500})))
    except Exception as e: print("FAIL", q, e); continue
    sheet = Image.new("RGB", (6 * 300, 330), "white"); draw = ImageDraw.Draw(sheet)
    for i, p in enumerate(sorted(d.get("query", {}).get("pages", {}).values(), key=lambda p: p["index"])):
        info = p["imageinfo"][0]; key = f"{qi}.{i}"
        index[key] = {"title": p["title"], "time": info["timestamp"],
          "license": info["extmetadata"].get("LicenseShortName", {}).get("value")}
        print(key, q, "|", json.dumps(index[key], ensure_ascii=False))
        try: im = ImageOps.contain(Image.open(io.BytesIO(get(info["thumburl"]))).convert("RGB"), (290, 290))
        except Exception as e: print("  no thumb", e); continue
        sheet.paste(im, (i * 300 + 5, 30)); draw.text((i * 300 + 8, 8), key, fill="black"); time.sleep(0.5)
    sheet.save(f"{out}/{qi:02d}.jpg", quality=80)
json.dump(index, open(f"{out}/index.json", "w"), ensure_ascii=False)
