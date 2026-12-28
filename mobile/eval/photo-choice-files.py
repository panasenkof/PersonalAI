import json, os, urllib.parse, urllib.request
UA = {"User-Agent": "photo-search-eval/1.0 (one-off test)"}
get = lambda u: urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60).read()
os.makedirs("/tmp/photos", exist_ok=True)
for name, title in {"watch": "Casio F-91W watch (2023) (full-length with ruler and objects for scale).jpg", "meter": "Multimeter Kontakt model CT-500 IMG 7731.jpg"}.items():
    d = json.loads(get("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({"action": "query", "format": "json",
        "titles": "File:" + title, "prop": "imageinfo", "iiprop": "url", "iiurlwidth": 1280})))
    data = get(next(iter(d["query"]["pages"].values()))["imageinfo"][0]["thumburl"])
    assert data[:3] == b"\xff\xd8\xff" and len(data) > 20000, name
    open(f"/tmp/photos/{name}.jpg", "wb").write(data)
    print(name, len(data))
