"""Renders `preview-before-after.png` for README.md using local CineBadges Signature assets."""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

DEMO = Path(__file__).resolve().parent.parent
CINE = Path(r"C:\Users\ROG\.gemini\antigravity\scratch\cine-badges")


def main():
    pack = json.loads((CINE / "Signature.json").read_text(encoding="utf-8"))
    for f in pack["filters"]:
        bid = f["id"].split("-", 1)[1]
        f["imageURL"] = (CINE / "assets" / "png" / "signature-art" / f"{bid}.png").resolve().as_uri()

    exe = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe if os.path.exists(exe) else None)
        page = browser.new_page(viewport={"width": 1360, "height": 900}, device_scale_factor=1.5)
        page.goto((DEMO / "index.html").resolve().as_uri())
        page.evaluate(
            """(pk) => {
              currentPack = pk;
              document.getElementById('statusPill').textContent = '已加载：210 枚徽章 · 16 个分组';
              renderAll();
            }""",
            pack,
        )
        page.wait_for_timeout(400)
        page.screenshot(path=str(DEMO / "preview-before-after.png"), clip={"x": 0, "y": 0, "width": 1360, "height": 1460})
        browser.close()
    print("Saved", DEMO / "preview-before-after.png")


if __name__ == "__main__":
    main()
