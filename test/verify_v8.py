"""
Runs `src/badge_matcher.js` inside real Chromium V8 against all 6 real-world Emby
reproduction cases AND across 3 distinct community badge packs:
  1. CineBadges Signature (210 badges, 16 groups)
  2. Epx-Badge (31 badges, 10 groups — has SDR, NO MKV)
  3. NardBadges Slim (has SDR, NO MKV)
"""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

DEMO_ROOT = Path(__file__).resolve().parent.parent
JS_CODE = (DEMO_ROOT / "src" / "badge_matcher.js").read_text(encoding="utf-8")
CASES = json.loads((DEMO_ROOT / "test" / "repro_cases.json").read_text(encoding="utf-8"))

SIG_PACK = json.loads(Path(r"C:\Users\ROG\.gemini\antigravity\scratch\cine-badges\cdn\Signature.json").read_text(encoding="utf-8"))
EPX_PACK = json.loads(Path(r"C:\Users\ROG\.gemini\antigravity\brain\812b3e5c-0fc4-4226-9cbd-8d574a101ce5\scratch\epx_badges.json").read_text(encoding="utf-8"))
NARD_PACK = json.loads(Path(r"C:\Users\ROG\.gemini\antigravity\brain\812b3e5c-0fc4-4226-9cbd-8d574a101ce5\scratch\nard_badges.json").read_text(encoding="utf-8"))


def main():
    exe = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe if os.path.exists(exe) else None)
        page = browser.new_page()
        page.add_script_tag(content=JS_CODE)

        results = page.evaluate(
            """({ cases, packs }) => {
              const out = {};
              for (const [packName, pack] of Object.entries(packs)) {
                out[packName] = {};
                for (const c of cases) {
                  const titleOnly = window.MediaBadgeMatcher.evaluateMediaSource(c.mediaSource, pack, {
                    includeStreams: false,
                    deduplicatePills: false
                  });
                  const full = window.MediaBadgeMatcher.evaluateMediaSource(c.mediaSource, pack, {
                    includeStreams: true,
                    deduplicatePills: true
                  });
                  out[packName][c.id] = {
                    haystack: full.haystack,
                    titleOnlyIds: titleOnly.matchedBadges.map(b => b.id),
                    fullIds: full.matchedBadges.map(b => b.id),
                    fullNames: full.matchedBadges.map(b => b.name),
                    pills: full.builtinPills
                  };
                }
              }
              return out;
            }""",
            {"cases": CASES, "packs": {"CineBadges": SIG_PACK, "EpxBadge": EPX_PACK, "NardBadges": NARD_PACK}},
        )
        browser.close()

    sig = results["CineBadges"]
    for cid, r in sig.items():
        print(f"=== {cid} ===")
        print("  Haystack   :", r["haystack"])
        print("  Title-only :", r["titleOnlyIds"])
        print("  Full match :", r["fullIds"])
        print("  Pills      :", r["pills"])

    # Assertions for CineBadges
    # 1. UHD Breaking Bad: title-only had 3 badges; full match lights up SDR, HEVC, 10bit, DDP, 5.1, 24fps, ENG + hides SDR & MKV gray pills!
    assert len(sig["uhd-breaking-bad"]["titleOnlyIds"]) == 3
    uhd_ids = set(sig["uhd-breaking-bad"]["fullIds"])
    assert {"sig4-res-4k", "sig4-src-webrip", "sig4-vis-sdr", "sig4-vc-hevc", "sig4-ctn-mkv", "sig4-bd-10bit", "sig4-aud-ddp", "sig4-ch-51", "sig4-fps-24", "sig4-lang-en"}.issubset(uhd_ids), uhd_ids
    assert sig["uhd-breaking-bad"]["pills"]["dynamicRange"]["visible"] is False, "SDR pill must be hidden when custom SDR badge matches!"
    assert sig["uhd-breaking-bad"]["pills"]["container"]["visible"] is False, "MKV pill must be hidden when custom MKV badge matches!"

    # 2. 夏天 Breaking Bad: title-only had 0 badges; full match lights up 1080p, SDR, AVC, MP4, AAC, 2.0, 24fps, ENG + ignores 600x900 mjpeg cover art!
    assert len(sig["xiatian-breaking-bad"]["titleOnlyIds"]) == 0
    xt_ids = set(sig["xiatian-breaking-bad"]["fullIds"])
    assert {"sig4-res-1080p", "sig4-vis-sdr", "sig4-vc-avc", "sig4-ctn-mp4", "sig4-aud-aac", "sig4-ch-20", "sig4-fps-24"}.issubset(xt_ids), xt_ids
    assert sig["xiatian-breaking-bad"]["pills"]["dynamicRange"]["visible"] is False
    assert sig["xiatian-breaking-bad"]["pills"]["container"]["visible"] is False

    # 3. 臻影Ultra Dexter CinemaScope 3840x1920: classified as 4K (NOT 2K!), lights up DV·HDR10 + P8.1 + Atmos·DD+ + hides Dolby & MKV pills!
    dx = sig["zhenying-dexter-cinemascope"]
    assert dx["pills"]["resolution"]["text"] == "4K", f"Expected 4K for 3840x1920, got {dx['pills']['resolution']}"
    assert {"sig4-res-4k", "sig4-src-web-dl", "sig4-vis-dv-hdr10", "sig4-dv-p81", "sig4-vc-hevc", "sig4-ctn-mkv", "sig4-aud-atmos-ddp", "sig4-ch-51", "sig4-fps-24"}.issubset(set(dx["fullIds"])), dx["fullIds"]
    assert dx["pills"]["dynamicRange"]["visible"] is False, "Dolby pill must be hidden when DV·HDR10 badge matches!"
    assert dx["pills"]["container"]["visible"] is False

    # 4. 乐观 STRM Face/Off: inner MKV badge lights up while built-in gray STRM pill STAYS visible!
    lg = sig["leguan-strm-faceoff"]
    assert "sig4-ctn-mkv" in lg["fullIds"]
    assert lg["pills"]["container"]["text"] == "STRM"
    assert lg["pills"]["container"]["visible"] is True, "STRM pill must stay visible when inner MKV badge matched!"
    assert lg["pills"]["dynamicRange"]["visible"] is False, "Unprobed STRM has no SDR pill!"

    # 5. Cross-pack Atomic Probe Deduplication check on Epx-Badge (has SDR, has NO MKV!):
    epx_uhd = results["EpxBadge"]["uhd-breaking-bad"]
    assert "custom_sdr_12" in epx_uhd["fullIds"], f"Epx-Badge SDR should match! Got {epx_uhd['fullIds']}"
    assert epx_uhd["pills"]["dynamicRange"]["visible"] is False, "Epx-Badge has SDR -> hide gray SDR pill!"
    assert epx_uhd["pills"]["container"]["visible"] is True, "Epx-Badge has NO MKV badge -> keep gray MKV pill visible!"

    # 6. Cross-pack check on NardBadges (has SDR, has NO MKV!):
    nard_uhd = results["NardBadges"]["uhd-breaking-bad"]
    assert "v-sdr" in nard_uhd["fullIds"], f"NardBadges SDR should match! Got {nard_uhd['fullIds']}"
    assert nard_uhd["pills"]["dynamicRange"]["visible"] is False
    assert nard_uhd["pills"]["container"]["visible"] is True

    print("\nALL V8 CROSS-PACK TESTS PASSED (CineBadges + Epx-Badge + NardBadges)!")


if __name__ == "__main__":
    main()
