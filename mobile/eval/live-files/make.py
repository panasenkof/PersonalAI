"""Synthetic Russian speech and scanned pages for the paid reading check."""
import json, os, subprocess, sys, wave
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
data = json.load(open(os.path.join(os.path.dirname(__file__), "texts.json"), encoding="utf8"))
rng = np.random.default_rng(7)
for item in data["speech"]:
    raw = f"{out}/{item['name']}-raw.wav"; wav = f"{out}/{item['name']}.wav"
    subprocess.run(["RHVoice-test", "-p", item["voice"], "-r", str(100 + item.get("rate", 0)), "-o", raw], input=item["text"].encode(), check=True)
    band = ["-af", "highpass=f=300,lowpass=f=3400"] if item.get("phone") else []
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, *band, "-ar", "16000", "-ac", "1", wav], check=True)
    if item.get("noise"):
        with wave.open(wav) as f: s = np.frombuffer(f.readframes(f.getnframes()), np.int16).astype(np.float32)
        s = np.clip(s + rng.normal(0, item["noise"] * 32767, len(s)), -32768, 32767).astype(np.int16)
        with wave.open(wav, "wb") as f: f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(s.tobytes())
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 30)
for item in data["scans"]:
    page = Image.new("L", (1240, 1754), 247); d = ImageDraw.Draw(page)
    for i, line in enumerate(item["lines"]): d.text((110, 140 + i * 58), line, font=font, fill=45)
    page = page.rotate(1.3, fillcolor=240, resample=Image.BICUBIC).filter(ImageFilter.GaussianBlur(1.1))
    grain = rng.normal(0, 9, (1754, 1240))
    Image.fromarray(np.clip(np.asarray(page, np.float32) + grain, 0, 255).astype(np.uint8)).save(f"{out}/{item['name']}.jpg", quality=62)
