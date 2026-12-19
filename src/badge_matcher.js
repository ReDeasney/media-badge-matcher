/**
 * Media Stream Custom Badge Matcher — Reference Implementation
 *
 * Bridges structured media server metadata (Emby / Jellyfin / Plex `MediaSourceInfo`)
 * with community regex badge packs (Nuvio / Fusion `badges.json`):
 *   1. Synthesizes a clean single-line haystack from Emby/Jellyfin `MediaSourceInfo`
 *      (`Name` + sanitized `Path` basename + `Container` + `MediaStreams`),
 *      skipping attached cover-art video streams (`mjpeg`/`png`), URL query tokens (`?sign=...`),
 *      and unprobed `.strm` placeholders, while handling cropped CinemaScope 4K (`3840x1600`/`3840x1920`).
 *   2. Supports PCRE-style inline regex flags (`(?i)`, `(?s)`, `(?is)`, `(?m)`) and
 *      `groupId` first-match-wins exclusivity (`isEnabled !== false`).
 *   3. Deduplicates built-in text pills (`SDR` / `HDR` / `Dolby`, `MKV` / `MP4`, `4K` / `1080P`)
 *      via **Atomic Probe Matching** — ZERO hardcoded `filter.id` or `groupId` rules,
 *      working out-of-the-box with CineBadges, Epx-Badge, NardBadges, and any DIY pack.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.MediaBadgeMatcher = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var IMAGE_CODECS = { mjpeg: 1, png: 1, bmp: 1, gif: 1, webp: 1, tiff: 1 };

  /**
   * Extracts only the clean filename from `MediaSource.Path`, stripping URL/directory prefixes,
   * query strings (`?sign=...`), and wrapper suffixes like `.cas` so random base64 tokens never
   * cause false-positive badge matches.
   */
  function extractSafeFilename(rawPath) {
    if (!rawPath || typeof rawPath !== "string") return "";
    var noQuery = rawPath.split("?")[0].split("#")[0];
    var parts = noQuery.replace(/\\/g, "/").split("/");
    var last = parts[parts.length - 1] || "";
    try {
      last = decodeURIComponent(last);
    } catch (_) {}
    // Strip common cloud/proxy wrapper suffixes while keeping real media extension (e.g. `.mkv.cas` -> `.mkv`)
    last = last.replace(/\.\(?cas\)?$/i, "").replace(/\.strm$/i, "");
    return last.trim();
  }

  /**
   * Classifies resolution using BOTH Width and Height so cropped CinemaScope / Univisium encodes
   * (e.g. `3840x1600`, `3840x1920`, `1920x800`, `1280x534`) are classified as true 4K / 1080p / 720p
   * instead of dropping to a lower tier due to cropped black bars.
   */
  function classifyResolution(width, height) {
    var w = Number(width) || 0;
    var h = Number(height) || 0;
    if (!w && !h) return null;
    if (w >= 7600 || h >= 4300) return { pill: "8K", tokens: "4320p 8K" };
    if (w >= 3800 || h >= 2100) return { pill: "4K", tokens: "2160p 4K" };
    if (w >= 2000 || h >= 1400) return { pill: "2K", tokens: "1440p 2K" };
    if (w >= 1900 || h >= 1000) return { pill: "1080P", tokens: "1080p" };
    if (w >= 1200 || h >= 700) return { pill: "720P", tokens: "720p" };
    if (h >= 540) return { pill: "576P", tokens: "576p" };
    if (h >= 400 || w >= 640) return { pill: "480P", tokens: "480p" };
    return { pill: "SD", tokens: "360p" };
  }

  /**
   * Normalizes Emby/Jellyfin dynamic range fields (`VideoRangeType`, `VideoRange`, `VideoDoViTitle`, `DvProfile`)
   * into standard tokens understood by all community badge packs, plus probe tokens for pill deduplication.
   */
  function classifyDynamicRange(videoStream) {
    if (!videoStream) return null;
    var vrt = String(videoStream.VideoRangeType || "").trim();
    var vr = String(videoStream.VideoRange || "").trim();
    var doviTitle = String(videoStream.VideoDoViTitle || "").trim();
    var dvProf = videoStream.DvProfile != null ? String(videoStream.DvProfile) : "";
    var combined = (vrt + " " + vr + " " + doviTitle).toUpperCase();

    var profToken = "";
    if (dvProf) {
      profToken = " Profile " + dvProf;
    } else {
      var pm = doviTitle.match(/Profile\s*(\d+(?:\.\d+)?)/i);
      if (pm) profToken = " Profile " + pm[1];
    }

    if (combined.indexOf("DOVI") >= 0 || combined.indexOf("DOLBY") >= 0) {
      if (combined.indexOf("HDR10PLUS") >= 0 || combined.indexOf("HDR10+") >= 0) {
        return {
          pill: "Dolby",
          tokens: "Dolby Vision DOVI " + vrt + " HDR10+" + profToken,
          probes: ["DOVIWithHDR10Plus", "Dolby Vision HDR10+", "Dolby Vision", "DOVI"]
        };
      }
      if (combined.indexOf("HDR10") >= 0) {
        return {
          pill: "Dolby",
          tokens: "Dolby Vision DOVI " + vrt + " HDR10" + profToken,
          probes: ["DOVIWithHDR10", "Dolby Vision HDR10", "Dolby Vision", "DOVI"]
        };
      }
      if (combined.indexOf("HLG") >= 0) {
        return {
          pill: "Dolby",
          tokens: "Dolby Vision DOVI " + vrt + " HLG" + profToken,
          probes: ["DOVIWithHLG", "Dolby Vision", "DOVI"]
        };
      }
      return {
        pill: "Dolby",
        tokens: "Dolby Vision DOVI " + vrt + profToken,
        probes: ["Dolby Vision", "DOVI"]
      };
    }

    if (combined.indexOf("HDR10PLUS") >= 0 || combined.indexOf("HDR10+") >= 0) {
      return { pill: "HDR10+", tokens: "HDR10+", probes: ["HDR10+"] };
    }
    if (combined.indexOf("HDR10") >= 0) {
      return { pill: "HDR10", tokens: "HDR10", probes: ["HDR10", "HDR"] };
    }
    if (combined.indexOf("HLG") >= 0) {
      return { pill: "HLG", tokens: "HLG", probes: ["HLG", "HDR"] };
    }
    if (combined.indexOf("HDR") >= 0 || combined.indexOf("PQ") >= 0) {
      return { pill: "HDR", tokens: "HDR", probes: ["HDR"] };
    }
    if (combined.indexOf("SDR") >= 0 || (videoStream.Codec && !vrt && !vr)) {
      return { pill: "SDR", tokens: "SDR", probes: ["SDR"] };
    }
    return null;
  }

  function normalizeVideoCodec(codec) {
    var c = String(codec || "").toLowerCase().trim();
    if (!c) return "";
    if (c === "hevc" || c === "h265" || c === "hvc1" || c === "hev1") return "HEVC H.265";
    if (c === "h264" || c === "avc" || c === "avc1") return "AVC H.264";
    if (c === "av1" || c === "av01") return "AV1";
    if (c === "vvc" || c === "h266") return "VVC H.266";
    if (c === "mpeg2video" || c === "mpeg2") return "MPEG-2 mpeg2video";
    if (c === "mpeg4" || c === "mp4v") return "MPEG-4";
    if (c === "vc1") return "VC-1";
    if (c === "vp9") return "VP9";
    if (c === "vp8") return "VP8";
    if (c.indexOf("prores") >= 0) return "ProRes";
    if (c.indexOf("wmv") === 0) return "WMV";
    return codec;
  }

  function normalizeFrameRate(fpsRaw) {
    var fps = Number(fpsRaw);
    if (!fps || fps <= 0) return "";
    var out = [fps.toFixed(3).replace(/\.?0+$/, "") + "fps"];
    var standards = [24, 25, 30, 48, 50, 60, 90, 120, 144];
    for (var i = 0; i < standards.length; i++) {
      var s = standards[i];
      if (Math.abs(fps - s) <= 0.08 || Math.abs(fps - s / 1.001) <= 0.05) {
        var canon = s + "fps";
        if (out.indexOf(canon) < 0) out.push(canon);
        break;
      }
    }
    return out.join(" ");
  }

  function normalizeAudioStream(a) {
    var parts = [];
    var codec = String(a.Codec || "").toLowerCase().trim();
    var prof = String(a.Profile || "") + " " + String(a.DisplayTitle || "") + " " + String(a.Title || "");
    var hasAtmos = /\batmos\b|\bjoc\b|杜比全景声/i.test(prof);

    if (codec === "truehd") {
      parts.push(hasAtmos ? "TrueHD Atmos" : "TrueHD");
    } else if (codec === "eac3" || codec === "ec3") {
      parts.push(hasAtmos ? "DDP EAC3 Atmos" : "DDP EAC3");
    } else if (codec === "ac3") {
      parts.push("DD AC3");
    } else if (codec === "dts" || codec === "dca") {
      if (/dts[\s.:_-]*x/i.test(prof)) parts.push("DTS:X");
      else if (/ma\b|master/i.test(prof)) parts.push("DTS-HD MA");
      else if (/hra\b|high[\s._-]?res/i.test(prof)) parts.push("DTS-HD HRA");
      else if (/dts[\s._-]?hd/i.test(prof)) parts.push("DTS-HD");
      else if (/dts[\s._-]?es/i.test(prof)) parts.push("DTS-ES");
      else parts.push("DTS");
    } else if (codec === "flac") {
      parts.push("FLAC");
    } else if (codec === "alac") {
      parts.push("ALAC");
    } else if (codec.indexOf("pcm") >= 0) {
      parts.push("LPCM " + codec);
    } else if (codec === "aac" || codec === "aac_latm") {
      parts.push(/he[\s._-]?aac/i.test(prof) ? "HE-AAC" : "AAC");
    } else if (codec === "opus") {
      parts.push("OPUS");
    } else if (codec === "vorbis") {
      parts.push("OGG Vorbis");
    } else if (codec === "mp3") {
      parts.push("MP3");
    } else if (codec) {
      parts.push(codec);
    }

    // Channel layout (e.g. `5.1(side)` -> `5.1`)
    var layout = String(a.ChannelLayout || "").toLowerCase();
    var lm = layout.match(/\b(\d+\.\d+(?:\.\d+)?)/);
    if (lm) {
      parts.push(lm[1]);
    } else if (layout === "stereo") {
      parts.push("2.0");
    } else if (layout === "mono") {
      parts.push("1.0");
    } else if (Number(a.Channels) > 0) {
      var chMap = { 1: "1.0", 2: "2.0", 4: "4.0", 6: "5.1", 7: "6.1", 8: "7.1" };
      if (chMap[a.Channels]) parts.push(chMap[a.Channels]);
    }

    if (a.Language) parts.push(String(a.Language));
    return parts.join(" ");
  }

  /**
   * Finds the real primary video stream (ignoring embedded cover art like `mjpeg` / `png`).
   */
  function getPrimaryVideoStream(streams) {
    if (!Array.isArray(streams)) return null;
    for (var i = 0; i < streams.length; i++) {
      var s = streams[i];
      if (!s || s.Type !== "Video") continue;
      var c = String(s.Codec || "").toLowerCase();
      if (IMAGE_CODECS[c] || s.IsExternal) continue;
      return s;
    }
    return null;
  }

  /**
   * Builds BOTH:
   *  - `haystack`: single-line space-joined string ready for all `badges.json` regexes
   *  - `meta`: normalized structured summary used for built-in text pill rendering & deduplication
   */
  function buildBadgeContext(mediaSource, options) {
    var opts = options || {};
    var includeStreams = opts.includeStreams !== false;

    var name = String((mediaSource && mediaSource.Name) || "").trim();
    if (!includeStreams) {
      return {
        haystack: name,
        meta: extractDisplayMeta(mediaSource)
      };
    }

    var chunks = [];
    if (name) chunks.push(name);

    var safeFile = extractSafeFilename(mediaSource && mediaSource.Path);
    if (safeFile && safeFile !== name) chunks.push(safeFile);

    var container = String((mediaSource && mediaSource.Container) || "").trim().toUpperCase();
    if (container) chunks.push(container);

    var streams = (mediaSource && mediaSource.MediaStreams) || [];
    var v = getPrimaryVideoStream(streams);
    if (v) {
      if (v.Width && v.Height) {
        chunks.push(v.Width + "x" + v.Height);
        var res = classifyResolution(v.Width, v.Height);
        if (res) chunks.push(res.tokens);
      }
      var dr = classifyDynamicRange(v);
      if (dr) chunks.push(dr.tokens);

      var vc = normalizeVideoCodec(v.Codec);
      if (vc) chunks.push(vc);

      var bit = Number(v.BitDepth) || (/main\s*10/i.test(String(v.Profile || "")) ? 10 : 0);
      if (bit > 0) chunks.push(bit + "bit");

      var fps = normalizeFrameRate(v.RealFrameRate || v.AverageFrameRate);
      if (fps) chunks.push(fps);
    }

    // Primary audio stream (prefer Default, else highest-channel audio track)
    var audioStreams = streams.filter(function (s) { return s && s.Type === "Audio"; });
    if (audioStreams.length > 0) {
      var primaryAudio =
        audioStreams.find(function (a) { return a.IsDefault; }) ||
        audioStreams.slice().sort(function (a, b) { return (Number(b.Channels) || 0) - (Number(a.Channels) || 0); })[0];
      var audStr = normalizeAudioStream(primaryAudio);
      if (audStr) chunks.push(audStr);
    }

    // Subtitle summary (safe canonical tokens only so arbitrary track titles never false-trigger video/audio badges)
    var subStreams = streams.filter(function (s) { return s && s.Type === "Subtitle"; });
    if (subStreams.length > 0) {
      var hasFxAss = subStreams.some(function (s) {
        return /^(ass|ssa)$/i.test(String(s.Codec || "")) && /特效/.test(String(s.DisplayTitle || "") + String(s.Title || ""));
      });
      var hasZhSub = subStreams.some(function (s) {
        return /^(chi|zho|chs|cht|zh)/i.test(String(s.Language || "")) || /中文|简体|繁体|中英|简英|繁英/.test(String(s.DisplayTitle || "") + String(s.Title || ""));
      });
      if (hasFxAss) chunks.push("特效字幕");
      else if (hasZhSub) chunks.push("中文字幕");
    }

    // Join with single spaces (no `\n`!) so third-party regexes using `.*` (without dotAll) ALSO match!
    var haystack = chunks.join(" ").replace(/\s+/g, " ").trim();
    return {
      haystack: haystack,
      meta: extractDisplayMeta(mediaSource)
    };
  }

  function extractDisplayMeta(mediaSource) {
    var streams = (mediaSource && mediaSource.MediaStreams) || [];
    var v = getPrimaryVideoStream(streams);
    var res = v ? classifyResolution(v.Width, v.Height) : null;
    var dr = v ? classifyDynamicRange(v) : null;
    var container = String((mediaSource && mediaSource.Container) || "").trim().toUpperCase();

    return {
      resolutionPill: res ? res.pill : "—",
      resolutionProbes: res ? [res.tokens, res.pill] : [],
      dynamicRangePill: dr ? dr.pill : null,
      dynamicRangeProbes: dr ? dr.probes : [],
      containerPill: container || null,
      containerProbes: container ? [container] : []
    };
  }

  /**
   * Compiles a PCRE-flavored pattern string from `badges.json` into a JavaScript `RegExp`.
   * Handles leading/embedded `(?i)`, `(?s)`, `(?m)`, `(?is)` flags cleanly.
   */
  function compileBadgePattern(pattern) {
    if (typeof pattern !== "string" || !pattern) return null;
    var flags = "";
    var cleaned = pattern.replace(/^\(\?([ims]+)\)/, function (_, f) {
      flags += f;
      return "";
    });
    // Also strip harmless inline `(?i)` if placed mid-pattern
    if (cleaned.indexOf("(?i)") >= 0) {
      flags += "i";
      cleaned = cleaned.replace(/\(\?i\)/g, "");
    }
    var dedupFlags = "";
    ["i", "m", "s"].forEach(function (ch) {
      if (flags.indexOf(ch) >= 0) dedupFlags += ch;
    });
    try {
      return new RegExp(cleaned, dedupFlags);
    } catch (_) {
      return null;
    }
  }

  /**
   * Evaluates a Nuvio/Fusion `badges.json` pack against a `MediaSourceInfo` and computes
   * which built-in pills (`resolution`, `dynamicRange`, `container`) are already represented
   * by a matched custom badge via **Atomic Probe Matching** (zero hardcoded IDs!).
   */
  function evaluateMediaSource(mediaSource, badgePack, options) {
    var opts = options || {};
    var ctx = buildBadgeContext(mediaSource, opts);
    var filters = (badgePack && Array.isArray(badgePack.filters)) ? badgePack.filters : [];

    var matched = [];
    var compiledMatched = [];
    var seenGroups = Object.create(null);

    for (var i = 0; i < filters.length; i++) {
      var f = filters[i];
      if (!f || f.isEnabled === false) continue;
      var gid = f.groupId ? String(f.groupId) : "";
      if (gid && seenGroups[gid]) continue;

      var rx = compileBadgePattern(f.pattern);
      if (!rx) continue;

      if (rx.test(ctx.haystack)) {
        matched.push(f);
        compiledMatched.push({ filter: f, rx: rx });
        if (gid) seenGroups[gid] = true;
      }
    }

    // Atomic Probe Matching: check if ANY matched badge itself matches the atomic probe token
    // for Dynamic Range (e.g. "SDR", "DOVIWithHDR10") or Container (e.g. "MKV", "MP4")!
    function isCoveredByMatchedBadge(probes) {
      if (!probes || !probes.length) return false;
      for (var p = 0; p < probes.length; p++) {
        var token = probes[p];
        if (!token) continue;
        for (var m = 0; m < compiledMatched.length; m++) {
          if (compiledMatched[m].rx.test(token)) return true;
        }
      }
      return false;
    }

    var dedup = opts.deduplicatePills !== false;
    var coverRes = dedup && Boolean(opts.deduplicateResolution) && isCoveredByMatchedBadge(ctx.meta.resolutionProbes);
    var coverDr = dedup && isCoveredByMatchedBadge(ctx.meta.dynamicRangeProbes);
    var coverCtn = dedup && isCoveredByMatchedBadge(ctx.meta.containerProbes);

    return {
      haystack: ctx.haystack,
      matchedBadges: matched,
      builtinPills: {
        resolution: {
          text: ctx.meta.resolutionPill,
          visible: Boolean(ctx.meta.resolutionPill) && !coverRes,
          coveredByCustom: coverRes
        },
        dynamicRange: {
          text: ctx.meta.dynamicRangePill,
          visible: Boolean(ctx.meta.dynamicRangePill) && !coverDr,
          coveredByCustom: coverDr
        },
        container: {
          text: ctx.meta.containerPill,
          visible: Boolean(ctx.meta.containerPill) && !coverCtn,
          coveredByCustom: coverCtn
        }
      }
    };
  }

  return {
    extractSafeFilename: extractSafeFilename,
    classifyResolution: classifyResolution,
    classifyDynamicRange: classifyDynamicRange,
    buildBadgeContext: buildBadgeContext,
    compileBadgePattern: compileBadgePattern,
    evaluateMediaSource: evaluateMediaSource
  };
});
