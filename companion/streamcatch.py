#!/usr/bin/env python3
"""StreamCatch local companion — cross-platform multi-segment/multi-host downloader & FFmpeg muxer.

Python 3.9+ standard library only. Runs on Linux, Windows and macOS.
See docs/SPEC.md (§6, §7, §8) for the authoritative protocol and behaviour.
"""

from __future__ import annotations

import argparse
import collections
import concurrent.futures
import copy
import hashlib
import http.server
import json
import os
import platform
import re
import shutil
import socketserver
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

VERSION = "0.1.0"
PROTOCOL_VERSION = 7
DEFAULT_PORT = 8770
COMPANION_HEADER = "X-StreamCatch"
NATIVE_HOST_NAME = "io.github.hawkynt.streamcatch"
GECKO_ID = "streamcatch@hawkynt.github.io"
CONTAINERS = ("mkv", "mp4", "webm", "mov", "avi", "ts", "flv")
SUBTITLE_CONTAINERS = {"mkv", "mp4", "mov", "webm"}
COVER_ART_CONTAINERS = {"mkv", "mp4", "mov"}

DRM_SYSTEM_IDS = {
    "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed": "Widevine",
    "9a04f079-9840-4286-ab92-e65be0885f95": "PlayReady",
    "94ce86fb-07ff-4f43-adb8-93d2fa968ca2": "FairPlay",
    "5e629af5-38da-4063-8977-97ffbd9902d4": "Marlin",
    "f239e769-efa3-4850-9c16-a903c6932efb": "Adobe Primetime",
}

# ---------------------------------------------------------------------------
# NIST FIPS 197 AES-128-CBC (for standard RFC 8216 HLS METHOD=AES-128 segments)
# ---------------------------------------------------------------------------

_SBOX = (
    0x63, 0x7C, 0x77, 0x7B, 0xF2, 0x6B, 0x6F, 0xC5, 0x30, 0x01, 0x67, 0x2B, 0xFE, 0xD7, 0xAB, 0x76,
    0xCA, 0x82, 0xC9, 0x7D, 0xFA, 0x59, 0x47, 0xF0, 0xAD, 0xD4, 0xA2, 0xAF, 0x9C, 0xA4, 0x72, 0xC0,
    0xB7, 0xFD, 0x93, 0x26, 0x36, 0x3F, 0xF7, 0xCC, 0x34, 0xA5, 0xE5, 0xF1, 0x71, 0xD8, 0x31, 0x15,
    0x04, 0xC7, 0x23, 0xC3, 0x18, 0x96, 0x05, 0x9A, 0x07, 0x12, 0x80, 0xE2, 0xEB, 0x27, 0xB2, 0x75,
    0x09, 0x83, 0x2C, 0x1A, 0x1B, 0x6E, 0x5A, 0xA0, 0x52, 0x3B, 0xD6, 0xB3, 0x29, 0xE3, 0x2F, 0x84,
    0x53, 0xD1, 0x00, 0xED, 0x20, 0xFC, 0xB1, 0x5B, 0x6A, 0xCB, 0xBE, 0x39, 0x4A, 0x4C, 0x58, 0xCF,
    0xD0, 0xEF, 0xAA, 0xFB, 0x43, 0x4D, 0x33, 0x85, 0x45, 0xF9, 0x02, 0x7F, 0x50, 0x3C, 0x9F, 0xA8,
    0x51, 0xA3, 0x40, 0x8F, 0x92, 0x9D, 0x38, 0xF5, 0xBC, 0xB6, 0xDA, 0x21, 0x10, 0xFF, 0xF3, 0xD2,
    0xCD, 0x0C, 0x13, 0xEC, 0x5F, 0x97, 0x44, 0x17, 0xC4, 0xA7, 0x7E, 0x3D, 0x64, 0x5D, 0x19, 0x73,
    0x60, 0x81, 0x4F, 0xDC, 0x22, 0x2A, 0x90, 0x88, 0x46, 0xEE, 0xB8, 0x14, 0xDE, 0x5E, 0x0B, 0xDB,
    0xE0, 0x32, 0x3A, 0x0A, 0x49, 0x06, 0x24, 0x5C, 0xC2, 0xD3, 0xAC, 0x62, 0x91, 0x95, 0xE4, 0x79,
    0xE7, 0xC8, 0x37, 0x6D, 0x8D, 0xD5, 0x4E, 0xA9, 0x6C, 0x56, 0xF4, 0xEA, 0x65, 0x7A, 0xAE, 0x08,
    0xBA, 0x78, 0x25, 0x2E, 0x1C, 0xA6, 0xB4, 0xC6, 0xE8, 0xDD, 0x74, 0x1F, 0x4B, 0xBD, 0x8B, 0x8A,
    0x70, 0x3E, 0xB5, 0x66, 0x48, 0x03, 0xF6, 0x0E, 0x61, 0x35, 0x57, 0xB9, 0x86, 0xC1, 0x1D, 0x9E,
    0xE1, 0xF8, 0x98, 0x11, 0x69, 0xD9, 0x8E, 0x94, 0x9B, 0x1E, 0x87, 0xE9, 0xCE, 0x55, 0x28, 0xDF,
    0x8C, 0xA1, 0x89, 0x0D, 0xBF, 0xE6, 0x42, 0x68, 0x41, 0x99, 0x2D, 0x0F, 0xB0, 0x54, 0xBB, 0x16,
)

_INV_SBOX = [0] * 256
for _i, _v in enumerate(_SBOX):
    _INV_SBOX[_v] = _i
_INV_SBOX = tuple(_INV_SBOX)

_RCON = (0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36)


def _gmul(a: int, b: int) -> int:
    p = 0
    for _ in range(8):
        if b & 1:
            p ^= a
        hi = a & 0x80
        a = (a << 1) & 0xFF
        if hi:
            a ^= 0x1B
        b >>= 1
    return p


_MUL9 = tuple(_gmul(i, 9) for i in range(256))
_MUL11 = tuple(_gmul(i, 11) for i in range(256))
_MUL13 = tuple(_gmul(i, 13) for i in range(256))
_MUL14 = tuple(_gmul(i, 14) for i in range(256))


def _expand_key_128(key: bytes) -> List[Tuple[int, ...]]:
    if len(key) != 16:
        raise ValueError(f"AES-128 key must be 16 bytes, got {len(key)}")
    w = list(key)
    for r in range(1, 11):
        t0, t1, t2, t3 = w[-4], w[-3], w[-2], w[-1]
        t0, t1, t2, t3 = _SBOX[t1] ^ _RCON[r], _SBOX[t2], _SBOX[t3], _SBOX[t0]
        for j in range(4):
            w.append(w[-16] ^ (t0, t1, t2, t3)[j])
        for _ in range(3):
            for _ in range(4):
                w.append(w[-16] ^ w[-4])
    return [tuple(w[i : i + 16]) for i in range(0, 176, 16)]


def _decrypt_block_128(block: bytes, round_keys: List[Tuple[int, ...]]) -> bytes:
    rk = round_keys[10]
    s = [block[i] ^ rk[i] for i in range(16)]
    for rnd in range(9, 0, -1):
        # InvShiftRows + InvSubBytes
        s = [
            _INV_SBOX[s[0]], _INV_SBOX[s[13]], _INV_SBOX[s[10]], _INV_SBOX[s[7]],
            _INV_SBOX[s[4]], _INV_SBOX[s[1]], _INV_SBOX[s[14]], _INV_SBOX[s[11]],
            _INV_SBOX[s[8]], _INV_SBOX[s[5]], _INV_SBOX[s[2]], _INV_SBOX[s[15]],
            _INV_SBOX[s[12]], _INV_SBOX[s[9]], _INV_SBOX[s[6]], _INV_SBOX[s[3]],
        ]
        rk = round_keys[rnd]
        s = [s[i] ^ rk[i] for i in range(16)]
        # InvMixColumns
        out = [0] * 16
        for c in range(0, 16, 4):
            a0, a1, a2, a3 = s[c], s[c + 1], s[c + 2], s[c + 3]
            out[c] = _MUL14[a0] ^ _MUL11[a1] ^ _MUL13[a2] ^ _MUL9[a3]
            out[c + 1] = _MUL9[a0] ^ _MUL14[a1] ^ _MUL11[a2] ^ _MUL13[a3]
            out[c + 2] = _MUL13[a0] ^ _MUL9[a1] ^ _MUL14[a2] ^ _MUL11[a3]
            out[c + 3] = _MUL11[a0] ^ _MUL13[a1] ^ _MUL9[a2] ^ _MUL14[a3]
        s = out
    # Final round
    rk = round_keys[0]
    return bytes([
        _INV_SBOX[s[0]] ^ rk[0], _INV_SBOX[s[13]] ^ rk[1], _INV_SBOX[s[10]] ^ rk[2], _INV_SBOX[s[7]] ^ rk[3],
        _INV_SBOX[s[4]] ^ rk[4], _INV_SBOX[s[1]] ^ rk[5], _INV_SBOX[s[14]] ^ rk[6], _INV_SBOX[s[11]] ^ rk[7],
        _INV_SBOX[s[8]] ^ rk[8], _INV_SBOX[s[5]] ^ rk[9], _INV_SBOX[s[2]] ^ rk[10], _INV_SBOX[s[15]] ^ rk[11],
        _INV_SBOX[s[12]] ^ rk[12], _INV_SBOX[s[9]] ^ rk[13], _INV_SBOX[s[6]] ^ rk[14], _INV_SBOX[s[3]] ^ rk[15],
    ])


def hls_sequence_iv(sequence: int) -> bytes:
    """RFC 8216 §5.2: 128-bit big-endian media sequence number as IV."""
    return int(sequence).to_bytes(16, "big")


def parse_hls_iv(iv_str: Optional[str], sequence: int) -> bytes:
    if not iv_str:
        return hls_sequence_iv(sequence)
    raw = iv_str.strip()
    if raw.lower().startswith("0x"):
        raw = raw[2:]
    raw = raw.zfill(32)[-32:]
    return bytes.fromhex(raw)


def aes128_cbc_decrypt(ciphertext: bytes, key: bytes, iv: bytes) -> bytes:
    """Decrypt AES-128-CBC ciphertext and strip PKCS#7 padding."""
    if len(iv) != 16:
        raise ValueError(f"AES-128-CBC IV must be 16 bytes, got {len(iv)}")
    if len(ciphertext) == 0 or len(ciphertext) % 16 != 0:
        raise ValueError("AES-128-CBC ciphertext length must be a non-zero multiple of 16")
    rks = _expand_key_128(key)
    prev = iv
    out = bytearray(len(ciphertext))
    for off in range(0, len(ciphertext), 16):
        blk = ciphertext[off : off + 16]
        dec = _decrypt_block_128(blk, rks)
        for i in range(16):
            out[off + i] = dec[i] ^ prev[i]
        prev = blk
    pad = out[-1]
    if 1 <= pad <= 16 and all(b == pad for b in out[-pad:]):
        return bytes(out[:-pad])
    return bytes(out)


# ---------------------------------------------------------------------------
# Manifest parsing (HLS RFC 8216 & MPEG-DASH ISO/IEC 23009-1) + DRM detection
# ---------------------------------------------------------------------------

_ATTR_RE = re.compile(r'([A-Z0-9-]+)=("([^"]*)"|[^,]*)')


def _parse_attr_list(raw: str) -> Dict[str, str]:
    attrs: Dict[str, str] = {}
    for m in _ATTR_RE.finditer(raw):
        attrs[m.group(1)] = m.group(3) if m.group(3) is not None else m.group(2).strip()
    return attrs


def _detect_hls_drm(attrs: Dict[str, str]) -> Optional[str]:
    method = attrs.get("METHOD", "NONE").upper()
    kf = attrs.get("KEYFORMAT", "").lower()
    if "com.apple.streamingkeydelivery" in kf or "fairplay" in kf:
        return "FairPlay DRM (SAMPLE-AES)"
    if "com.microsoft.playready" in kf or "9a04f079-9840-4286-ab92-e65be0885f95" in kf:
        return "PlayReady DRM"
    if "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" in kf or "widevine" in kf:
        return "Widevine DRM"
    if method in ("SAMPLE-AES", "SAMPLE-AES-CTR", "SAMPLE-AES-CENC"):
        return f"DRM-protected HLS ({method})"
    if kf and kf != "identity":
        return f"DRM-protected HLS ({attrs.get('KEYFORMAT')})"
    return None


def parse_hls_manifest(text: str, base_url: str) -> Dict[str, Any]:
    lines = [l.strip() for l in text.replace("\r\n", "\n").replace("\r", "\n").split("\n") if l.strip()]
    variants: List[Dict[str, Any]] = []
    audio_tracks: List[Dict[str, Any]] = []
    subtitle_tracks: List[Dict[str, Any]] = []
    segments: List[Dict[str, Any]] = []
    kind = "media"
    media_seq = 0
    seq_idx = 0
    init_url: Optional[str] = None
    current_key: Optional[Dict[str, Any]] = None
    pending_inf: Optional[Dict[str, str]] = None
    pending_extinf: Optional[float] = None
    pending_byterange: Optional[str] = None
    duration = 0.0
    encrypted = "none"
    drm = False
    drm_reason: Optional[str] = None
    has_endlist = False
    playlist_type = ""
    target_duration = 4.0

    for line in lines:
        if line.startswith("#EXT-X-STREAM-INF:"):
            kind = "master"
            pending_inf = _parse_attr_list(line[len("#EXT-X-STREAM-INF:"):])
            continue
        if line.startswith("#EXT-X-MEDIA:"):
            kind = "master"
            a = _parse_attr_list(line[len("#EXT-X-MEDIA:"):])
            mtype = a.get("TYPE", "").upper()
            item = {
                "groupId": a.get("GROUP-ID", ""),
                "name": a.get("NAME") or a.get("LANGUAGE") or "Track",
                "language": a.get("LANGUAGE", ""),
                "default": a.get("DEFAULT") == "YES",
                "autoselect": a.get("AUTOSELECT") == "YES",
                "channels": a.get("CHANNELS", ""),
                "url": urllib.parse.urljoin(base_url, a["URI"]) if a.get("URI") else "",
                "type": "hls",
            }
            if mtype == "AUDIO":
                audio_tracks.append(item)
            elif mtype in ("SUBTITLES", "CLOSED-CAPTIONS"):
                subtitle_tracks.append(item)
            continue
        if line.startswith("#EXT-X-KEY:") or line.startswith("#EXT-X-SESSION-KEY:"):
            prefix = "#EXT-X-SESSION-KEY:" if line.startswith("#EXT-X-SESSION-KEY:") else "#EXT-X-KEY:"
            a = _parse_attr_list(line[len(prefix):])
            reason = _detect_hls_drm(a)
            if reason:
                drm = True
                drm_reason = drm_reason or reason
            else:
                method = a.get("METHOD", "NONE").upper()
                if method == "NONE":
                    current_key = None
                elif method == "AES-128":
                    encrypted = "aes-128"
                    current_key = {
                        "method": "AES-128",
                        "uri": urllib.parse.urljoin(base_url, a["URI"]) if a.get("URI") else "",
                        "iv": a.get("IV"),
                    }
            continue
        if line.startswith("#EXT-X-MEDIA-SEQUENCE:"):
            try:
                media_seq = int(line.split(":", 1)[1].strip())
            except ValueError:
                pass
            continue
        if line.startswith("#EXT-X-TARGETDURATION:"):
            try:
                val = float(line.split(":", 1)[1].strip())
                if val > 0:
                    target_duration = val
            except ValueError:
                pass
            continue
        if line.startswith("#EXT-X-PLAYLIST-TYPE:"):
            playlist_type = line.split(":", 1)[1].strip().upper()
            continue
        if line == "#EXT-X-ENDLIST":
            has_endlist = True
            continue
        if line.startswith("#EXT-X-MAP:"):
            a = _parse_attr_list(line[len("#EXT-X-MAP:"):])
            if a.get("URI"):
                init_url = urllib.parse.urljoin(base_url, a["URI"])
            continue
        if line.startswith("#EXTINF:"):
            raw_d = line[len("#EXTINF:"):].split(",", 1)[0].strip()
            try:
                pending_extinf = float(raw_d)
            except ValueError:
                pending_extinf = 0.0
            continue
        if line.startswith("#EXT-X-BYTERANGE:"):
            pending_byterange = line.split(":", 1)[1].strip()
            continue
        if line.startswith("#"):
            continue

        resolved = urllib.parse.urljoin(base_url, line)
        if pending_inf is not None:
            res_parts = pending_inf.get("RESOLUTION", "").split("x")
            w = int(res_parts[0]) if len(res_parts) == 2 and res_parts[0].isdigit() else 0
            h = int(res_parts[1]) if len(res_parts) == 2 and res_parts[1].isdigit() else 0
            variants.append({
                "id": f"hls_{len(variants)}",
                "type": "hls",
                "bandwidth": int(pending_inf.get("BANDWIDTH", "0") or 0),
                "width": w,
                "height": h,
                "frameRate": float(pending_inf["FRAME-RATE"]) if pending_inf.get("FRAME-RATE") else 0.0,
                "codecs": pending_inf.get("CODECS", ""),
                "audioGroup": pending_inf.get("AUDIO", ""),
                "subtitlesGroup": pending_inf.get("SUBTITLES", ""),
                "url": resolved,
            })
            pending_inf = None
            continue
        if pending_extinf is not None:
            duration += pending_extinf
            segments.append({
                "sequence": media_seq + seq_idx,
                "duration": pending_extinf,
                "url": resolved,
                "byteRange": pending_byterange,
                "key": dict(current_key) if current_key else None,
            })
            seq_idx += 1
            pending_extinf = None
            pending_byterange = None

    variants.sort(key=lambda v: (v["height"], v["bandwidth"]), reverse=True)
    is_live = kind == "media" and not has_endlist and playlist_type != "VOD"
    return {
        "streamType": "hls",
        "kind": kind,
        "isLive": is_live,
        "targetDuration": target_duration,
        "drm": drm,
        "drmReason": drm_reason,
        "encrypted": encrypted,
        "durationSeconds": round(duration, 3),
        "mediaSequence": media_seq,
        "initUrl": init_url,
        "variants": variants,
        "audioTracks": audio_tracks,
        "subtitleTracks": subtitle_tracks,
        "segments": segments,
    }


def _parse_iso8601_duration(val: str) -> float:
    m = re.match(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$", (val or "").strip(), re.I)
    if not m:
        return 0.0
    days = float(m.group(1) or 0)
    hours = float(m.group(2) or 0)
    mins = float(m.group(3) or 0)
    secs = float(m.group(4) or 0)
    return round(days * 86400 + hours * 3600 + mins * 60 + secs, 3)


def _local_tag(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _direct_child(el: ET.Element, name: str) -> Optional[ET.Element]:
    for c in el:
        if _local_tag(c.tag) == name:
            return c
    return None


def _direct_children(el: ET.Element, name: str) -> List[ET.Element]:
    return [c for c in el if _local_tag(c.tag) == name]


def _expand_dash_template(tmpl: str, vars_map: Dict[str, Any]) -> str:
    def repl(m: re.Match) -> str:
        tok = m.group(1)
        if tok == "":
            return "$"
        if "%" in tok:
            name, fmt = tok.split("%", 1)
        else:
            name, fmt = tok, ""
        if name not in vars_map:
            return m.group(0)
        val = vars_map[name]
        wm = re.match(r"^0?(\d+)d$", fmt)
        if wm:
            return str(val).zfill(int(wm.group(1)))
        return str(val)
    return re.sub(r"\$([^$]*)\$", repl, tmpl)


def parse_dash_manifest(xml_text: str, base_url: str) -> Dict[str, Any]:
    root = ET.fromstring(xml_text)
    duration = _parse_iso8601_duration(root.attrib.get("mediaPresentationDuration", ""))
    is_live = root.attrib.get("type", "static").lower() == "dynamic"
    refresh_seconds = _parse_iso8601_duration(root.attrib.get("minimumUpdatePeriod", "")) or (2.0 if is_live else 0.0)
    drm_reason: Optional[str] = None
    for el in root.iter():
        if _local_tag(el.tag) == "ContentProtection":
            scheme = el.attrib.get("schemeIdUri", "").lower()
            for uid, name in DRM_SYSTEM_IDS.items():
                if uid in scheme:
                    drm_reason = drm_reason or f"{name} DRM"
            if scheme == "urn:mpeg:dash:mp4protection:2011":
                val = el.attrib.get("value", "").lower()
                if val in ("cenc", "cbcs", "cens", "cbc1"):
                    drm_reason = drm_reason or f"MPEG-DASH CENC DRM ({val})"

    mpd_base_el = _direct_child(root, "BaseURL")
    root_base = urllib.parse.urljoin(base_url, mpd_base_el.text.strip()) if mpd_base_el is not None and mpd_base_el.text else base_url

    variants: List[Dict[str, Any]] = []
    audio_tracks: List[Dict[str, Any]] = []
    subtitle_tracks: List[Dict[str, Any]] = []

    for period in _direct_children(root, "Period"):
        p_base_el = _direct_child(period, "BaseURL")
        p_base = urllib.parse.urljoin(root_base, p_base_el.text.strip()) if p_base_el is not None and p_base_el.text else root_base
        for aset in _direct_children(period, "AdaptationSet"):
            as_base_el = _direct_child(aset, "BaseURL")
            as_base = urllib.parse.urljoin(p_base, as_base_el.text.strip()) if as_base_el is not None and as_base_el.text else p_base
            as_mime = aset.attrib.get("mimeType", "").lower()
            as_ctype = aset.attrib.get("contentType", "").lower()
            as_lang = aset.attrib.get("lang", "")
            as_label = aset.attrib.get("label", "") or as_lang
            as_tmpl = _direct_child(aset, "SegmentTemplate")

            for rep in _direct_children(aset, "Representation"):
                r_base_el = _direct_child(rep, "BaseURL")
                r_base = urllib.parse.urljoin(as_base, r_base_el.text.strip()) if r_base_el is not None and r_base_el.text else as_base
                mime = (rep.attrib.get("mimeType") or as_mime).lower()
                ctype = as_ctype or ("video" if mime.startswith("video/") else "audio" if mime.startswith("audio/") else "text" if (mime.startswith("text/") or "vtt" in mime or "ttml" in mime) else "")
                tmpl = _direct_child(rep, "SegmentTemplate") or as_tmpl
                seg_list = _direct_child(rep, "SegmentList")

                init_url: Optional[str] = None
                segments: List[Dict[str, Any]] = []
                direct_url = r_base if r_base_el is not None and r_base_el.text else ""

                if tmpl is not None:
                    vmap = {"RepresentationID": rep.attrib.get("id", ""), "Bandwidth": rep.attrib.get("bandwidth", "0")}
                    if tmpl.attrib.get("initialization"):
                        init_url = urllib.parse.urljoin(r_base, _expand_dash_template(tmpl.attrib["initialization"], vmap))
                    timescale = int(tmpl.attrib.get("timescale", "1") or 1)
                    start_num = int(tmpl.attrib.get("startNumber", "1") or 1)
                    media_tmpl = tmpl.attrib.get("media", "")
                    timeline = _direct_child(tmpl, "SegmentTimeline")
                    if timeline is not None and media_tmpl:
                        t_cur = 0
                        num = start_num
                        for s_el in _direct_children(timeline, "S"):
                            if "t" in s_el.attrib:
                                t_cur = int(s_el.attrib["t"])
                            d_val = int(s_el.attrib.get("d", "0") or 0)
                            r_val = int(s_el.attrib.get("r", "0") or 0)
                            for _ in range(max(1, r_val + 1)):
                                url = urllib.parse.urljoin(r_base, _expand_dash_template(media_tmpl, {**vmap, "Number": num, "Time": t_cur}))
                                segments.append({"sequence": num, "duration": d_val / timescale, "url": url})
                                t_cur += d_val
                                num += 1
                    elif media_tmpl and tmpl.attrib.get("duration") and duration > 0:
                        seg_d = int(tmpl.attrib["duration"]) / timescale
                        if seg_d > 0:
                            import math
                            count = math.ceil(duration / seg_d)
                            for i in range(count):
                                num = start_num + i
                                url = urllib.parse.urljoin(r_base, _expand_dash_template(media_tmpl, {**vmap, "Number": num, "Time": i * int(tmpl.attrib["duration"])}))
                                segments.append({"sequence": num, "duration": seg_d, "url": url})
                elif seg_list is not None:
                    init_el = _direct_child(seg_list, "Initialization")
                    if init_el is not None and init_el.attrib.get("sourceURL"):
                        init_url = urllib.parse.urljoin(r_base, init_el.attrib["sourceURL"])
                    for idx, u_el in enumerate(_direct_children(seg_list, "SegmentURL"), 1):
                        if u_el.attrib.get("media"):
                            segments.append({"sequence": idx, "url": urllib.parse.urljoin(r_base, u_el.attrib["media"])})

                common = {
                    "id": rep.attrib.get("id") or f"{ctype}_{len(variants) + len(audio_tracks) + len(subtitle_tracks)}",
                    "type": "dash" if segments else ("progressive" if ctype == "video" else ctype),
                    "bandwidth": int(rep.attrib.get("bandwidth", "0") or 0),
                    "codecs": rep.attrib.get("codecs") or aset.attrib.get("codecs", ""),
                    "mimeType": mime,
                    "url": direct_url or (segments[0]["url"] if segments else init_url or ""),
                    "initUrl": init_url,
                    "segments": segments,
                }
                if ctype == "video":
                    variants.append({
                        **common,
                        "width": int(rep.attrib.get("width") or aset.attrib.get("width") or 0),
                        "height": int(rep.attrib.get("height") or aset.attrib.get("height") or 0),
                        "frameRate": float(rep.attrib["frameRate"]) if rep.attrib.get("frameRate", "").replace(".", "", 1).isdigit() else 0.0,
                    })
                elif ctype == "audio":
                    audio_tracks.append({**common, "language": as_lang, "name": as_label or common["id"]})
                elif ctype == "text":
                    subtitle_tracks.append({
                        **common,
                        "language": as_lang,
                        "name": as_label or common["id"],
                        "format": "ttml" if "ttml" in mime else "vtt",
                    })

    variants.sort(key=lambda v: (v["height"], v["bandwidth"]), reverse=True)
    return {
        "streamType": "dash",
        "isLive": is_live,
        "refreshSeconds": refresh_seconds,
        "drm": bool(drm_reason),
        "drmReason": drm_reason,
        "durationSeconds": duration,
        "variants": variants,
        "audioTracks": audio_tracks,
        "subtitleTracks": subtitle_tracks,
    }


# ---------------------------------------------------------------------------
# Optional yt-dlp non-DRM site extractor (spec §3.4)
# ---------------------------------------------------------------------------

def probe_with_ytdlp(url: str, ytdlp_bin: Optional[str] = None) -> Dict[str, Any]:
    exe = ytdlp_bin or shutil.which("yt-dlp")
    if not exe:
        return {"ok": False, "available": False, "reason": "yt-dlp not found"}
    proc = subprocess.run(
        [exe, "--dump-single-json", "--no-playlist", "--no-warnings", url],
        capture_output=True,
        text=True,
        timeout=45,
    )
    if proc.returncode != 0:
        return {"ok": False, "available": True, "error": (proc.stderr or proc.stdout).strip() or f"yt-dlp exited {proc.returncode}"}

    info = json.loads(proc.stdout)
    has_drm = bool(info.get("_has_drm") or info.get("has_drm"))
    variants: List[Dict[str, Any]] = []
    audio_tracks: List[Dict[str, Any]] = []
    subtitle_tracks: List[Dict[str, Any]] = []

    for fmt in info.get("formats") or []:
        if fmt.get("has_drm"):
            has_drm = True
            continue
        f_url = fmt.get("url")
        if not f_url:
            continue
        vcodec = fmt.get("vcodec") or "none"
        acodec = fmt.get("acodec") or "none"
        proto = fmt.get("protocol") or ""
        t_type = "hls" if "m3u8" in proto else ("dash" if "dash" in proto else "progressive")
        if vcodec != "none":
            variants.append({
                "id": str(fmt.get("format_id", len(variants))),
                "type": t_type,
                "url": f_url,
                "width": int(fmt.get("width") or 0),
                "height": int(fmt.get("height") or 0),
                "frameRate": float(fmt.get("fps") or 0),
                "bandwidth": int((fmt.get("tbr") or 0) * 1000),
                "codecs": vcodec if acodec == "none" else f"{vcodec},{acodec}",
                "hasAudio": acodec != "none",
                "headers": fmt.get("http_headers") or {},
            })
        elif acodec != "none":
            audio_tracks.append({
                "id": str(fmt.get("format_id", len(audio_tracks))),
                "type": "audio" if t_type == "progressive" else t_type,
                "url": f_url,
                "language": fmt.get("language") or "",
                "name": fmt.get("format_note") or fmt.get("language") or acodec,
                "codec": acodec,
                "bandwidth": int((fmt.get("abr") or fmt.get("tbr") or 0) * 1000),
                "headers": fmt.get("http_headers") or {},
            })

    for lang, items in (info.get("subtitles") or {}).items():
        preferred = next((s for s in items if s.get("ext") in ("vtt", "srt")), items[0] if items else None)
        if preferred and preferred.get("url"):
            subtitle_tracks.append({
                "id": f"sub_{lang}",
                "language": lang,
                "name": preferred.get("name") or lang,
                "format": preferred.get("ext") or "vtt",
                "url": preferred["url"],
            })

    variants.sort(key=lambda v: (v["height"], v["bandwidth"]), reverse=True)
    return {
        "ok": True,
        "available": True,
        "streamType": "extractor",
        "title": info.get("title") or "",
        "durationSeconds": float(info.get("duration") or 0),
        "drm": has_drm and len(variants) == 0 and len(audio_tracks) == 0,
        "drmReason": "DRM-protected stream reported by extractor" if has_drm else None,
        "variants": variants,
        "audioTracks": audio_tracks,
        "subtitleTracks": subtitle_tracks,
    }


# ---------------------------------------------------------------------------
# Multi-segment / multi-host concurrent download engine (spec §7)
# ---------------------------------------------------------------------------

class CancelledError(Exception):
    pass


class PausedError(Exception):
    pass


def _fmt_bps(bps: float) -> str:
    if bps >= 1048576:
        return f"{bps / 1048576:.1f} MiB/s"
    if bps >= 1024:
        return f"{bps / 1024:.0f} KiB/s"
    return f"{int(bps)} B/s"


def _parse_conn_setting(val: Any, default: Any = "auto") -> Any:
    if val is None:
        return default
    if isinstance(val, str):
        s = val.strip().lower()
        if s == "auto" or s == "":
            return "auto"
        try:
            n = int(s)
            return max(1, min(128, n))
        except ValueError:
            return default
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return max(1, min(128, int(val)))
    return default


class DynamicPermitGate:
    """Thread-safe concurrency gate whose permit limit can be adjusted live up or down."""

    def __init__(self, limit: int = 8):
        self._cond = threading.Condition()
        self._limit = max(1, min(128, int(limit)))
        self._active = 0

    @property
    def limit(self) -> int:
        with self._cond:
            return self._limit

    @property
    def active(self) -> int:
        with self._cond:
            return self._active

    def over_limit(self) -> bool:
        with self._cond:
            return self._active > self._limit

    def set_limit(self, new_limit: int) -> None:
        with self._cond:
            self._limit = max(1, min(128, int(new_limit)))
            self._cond.notify_all()

    def wake_all(self) -> None:
        with self._cond:
            self._cond.notify_all()

    def acquire(self, cancel_event: Optional[threading.Event] = None) -> int:
        with self._cond:
            while self._active >= self._limit:
                if cancel_event and cancel_event.is_set():
                    raise CancelledError("download cancelled")
                self._cond.wait(timeout=0.08)
            if cancel_event and cancel_event.is_set():
                raise CancelledError("download cancelled")
            self._active += 1
            return self._active

    def release(self) -> None:
        with self._cond:
            self._active = max(0, self._active - 1)
            self._cond.notify_all()


class AdaptiveConcurrencyController:
    """Live-adjustable concurrency controller with hoster-rejection and bandwidth-saturation detection."""

    def __init__(
        self,
        requested: Any = "auto",
        initial: Optional[int] = None,
        hard_max: int = 32,
        on_change: Optional[Callable[[Dict[str, Any]], None]] = None,
    ):
        self._lock = threading.Lock()
        self.hard_max = max(1, min(128, int(hard_max)))
        self._on_change = on_change
        self.requested: Any = _parse_conn_setting(requested, "auto")
        self.target_cap: int = self.hard_max if self.requested == "auto" else min(self.hard_max, int(self.requested))
        if initial is not None:
            eff = min(self.target_cap, max(1, int(initial)))
        elif self.requested == "auto":
            eff = min(self.target_cap, 4)
        elif int(self.requested) > 8:
            eff = min(self.target_cap, 8)
        else:
            eff = min(self.target_cap, int(self.requested))
        self.effective: int = max(1, eff)
        self.auto_adjusted: bool = self.requested == "auto"
        self.reason: Optional[str] = (
            f"Auto-tuning concurrency (starting at {self.effective})" if self.requested == "auto" else None
        )
        self._saturated: bool = False
        self._host_capped: bool = False
        self._prev_bps: float = 0.0
        self._prev_eff: int = self.effective
        self.gate = DynamicPermitGate(self.effective)

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "requestedConnections": self.requested,
                "effectiveConnections": self.effective,
                "autoAdjusted": self.auto_adjusted,
                "adjustReason": self.reason,
            }

    def _emit(self) -> None:
        if self._on_change:
            try:
                self._on_change(self.snapshot())
            except Exception:
                pass

    def set_requested(self, value: Any) -> Dict[str, Any]:
        parsed = _parse_conn_setting(value, "auto")
        with self._lock:
            self.requested = parsed
            self.target_cap = self.hard_max if parsed == "auto" else min(self.hard_max, int(parsed))
            self._saturated = False
            self._host_capped = False
            self._prev_bps = 0.0
            if parsed == "auto":
                self.effective = min(self.target_cap, 4)
                self.auto_adjusted = True
                self.reason = f"Auto-tuning concurrency (starting at {self.effective})"
            else:
                self.effective = min(self.target_cap, int(parsed))
                if int(parsed) > self.hard_max:
                    self.auto_adjusted = True
                    self.reason = f"Capped at worker ceiling {self.hard_max} (requested {parsed})"
                else:
                    self.auto_adjusted = False
                    self.reason = None
            self._prev_eff = self.effective
            self.gate.set_limit(self.effective)
        self._emit()
        return self.snapshot()

    def on_host_rejection(self, host: str, active_at_rejection: int, error_label: str) -> None:
        changed = False
        with self._lock:
            new_cap = max(1, min(max(1, active_at_rejection - 1), self.effective - 1 if self.effective > 1 else 1))
            if new_cap < self.effective or not self._host_capped:
                self.effective = new_cap
                self._host_capped = True
                self._saturated = True
                self.auto_adjusted = True
                if self.requested == "auto":
                    self.reason = f"Host {host} rejected >{new_cap} concurrent connections ({error_label}) — auto-limited to {new_cap}"
                else:
                    self.reason = f"Host {host} rejected >{new_cap} concurrent connections ({error_label}) — scaled back from {self.requested} to {new_cap}"
                self.gate.set_limit(new_cap)
                changed = True
        if changed:
            self._emit()

    def apply_external_cap(self, cap: int, reason: str) -> None:
        changed = False
        with self._lock:
            c = max(1, min(self.hard_max, int(cap)))
            if c < self.effective or (self.requested == "auto" and c <= self.effective and not self._host_capped):
                self.effective = c
                self._host_capped = True
                self._saturated = True
                self.auto_adjusted = True
                self.reason = reason
                self.gate.set_limit(c)
                changed = True
        if changed:
            self._emit()

    def observe_throughput(self, bytes_delta: int, elapsed_s: float) -> None:
        if bytes_delta <= 0 or elapsed_s <= 0:
            return
        bps = bytes_delta / elapsed_s
        changed = False
        with self._lock:
            if self._saturated or self._host_capped:
                return
            if self._prev_bps <= 0.0:
                self._prev_bps = bps
                self._prev_eff = self.effective
                if self.effective < self.target_cap:
                    step = 2 if self.effective < 8 else max(2, self.effective // 2)
                    self.effective = min(self.target_cap, self.effective + step)
                    self.gate.set_limit(self.effective)
                    if self.requested == "auto":
                        self.auto_adjusted = True
                        self.reason = f"Auto-probing concurrency ({self.effective} active, {_fmt_bps(bps)})"
                    changed = True
            else:
                if bps < self._prev_bps * 1.05:
                    # Extra concurrent connections did not increase bandwidth -> saturated at _prev_eff
                    self.effective = max(1, self._prev_eff)
                    self.gate.set_limit(self.effective)
                    self._saturated = True
                    self.auto_adjusted = True
                    req_note = f" (requested {self.requested})" if self.requested != "auto" else ""
                    self.reason = f"Bandwidth saturated at {self.effective} concurrent segments ({_fmt_bps(self._prev_bps)} plateau){req_note}"
                    changed = True
                else:
                    self._prev_bps = bps
                    self._prev_eff = self.effective
                    if self.effective < self.target_cap:
                        step = 2 if self.effective < 8 else max(2, self.effective // 2)
                        self.effective = min(self.target_cap, self.effective + step)
                        self.gate.set_limit(self.effective)
                        if self.requested == "auto":
                            self.auto_adjusted = True
                            self.reason = f"Auto-tuned to {self.effective} concurrent segments ({_fmt_bps(bps)})"
                        changed = True
        if changed:
            self._emit()


class MultiHostDownloader:
    def __init__(
        self,
        max_connections_per_job: Any = 8,
        max_connections_per_host: Any = 8,
        min_split_bytes: int = 1048576,
        max_retries: int = 4,
        timeout: float = 30.0,
    ):
        self.max_connections_per_job: Any = _parse_conn_setting(max_connections_per_job, 8)
        self.max_connections_per_host: Any = _parse_conn_setting(max_connections_per_host, 8)
        self.min_split_bytes = int(min_split_bytes)
        self.max_retries = max(1, int(max_retries))
        self.timeout = float(timeout)
        self._lock = threading.Lock()
        self._host_gates: Dict[str, DynamicPermitGate] = {}
        self.host_limits: Dict[str, Any] = {}  # netloc -> "auto" | int
        self._host_auto_caps: Dict[str, Dict[str, Any]] = {}  # netloc -> {limit, reason, autoAdjusted}
        self._active_resps: Dict[int, set] = {}

    def abort_sockets_only(self, cancel_event: Optional[threading.Event]) -> None:
        if cancel_event is None:
            return
        key = id(cancel_event)
        with self._lock:
            resps = list(self._active_resps.get(key, ()))
            gates = list(self._host_gates.values())
        for g in gates:
            g.wake_all()
        for resp in resps:
            try:
                sock = getattr(getattr(resp, "fp", None), "raw", None)
                if sock and hasattr(sock, "_sock") and sock._sock:
                    sock._sock.close()
            except Exception:
                pass
            try:
                resp.close()
            except Exception:
                pass

    def abort_event(self, cancel_event: Optional[threading.Event]) -> None:
        if cancel_event is None:
            return
        cancel_event.set()
        self.abort_sockets_only(cancel_event)

    def _host_key(self, url: str) -> str:
        p = urllib.parse.urlsplit(url)
        return (p.netloc or "").lower()

    def _effective_host_limit(self, host: str) -> int:
        with self._lock:
            auto_cap = self._host_auto_caps.get(host)
            override = self.host_limits.get(host)
            base = self.max_connections_per_host
        req = override if override is not None else base
        req_num = 16 if req == "auto" else max(1, min(128, int(req)))
        if auto_cap and auto_cap.get("limit"):
            return min(req_num, int(auto_cap["limit"]))
        return req_num

    def _host_gate(self, url: str) -> Tuple[str, DynamicPermitGate]:
        host = self._host_key(url)
        with self._lock:
            gate = self._host_gates.get(host)
            if gate is None:
                eff = self._effective_host_limit_locked(host)
                gate = DynamicPermitGate(eff)
                self._host_gates[host] = gate
            return host, gate

    def _effective_host_limit_locked(self, host: str) -> int:
        auto_cap = self._host_auto_caps.get(host)
        override = self.host_limits.get(host)
        req = override if override is not None else self.max_connections_per_host
        req_num = 16 if req == "auto" else max(1, min(128, int(req)))
        if auto_cap and auto_cap.get("limit"):
            return min(req_num, int(auto_cap["limit"]))
        return req_num

    def set_global_limits(self, per_job: Any = None, per_host: Any = None) -> None:
        with self._lock:
            if per_job is not None:
                self.max_connections_per_job = _parse_conn_setting(per_job, self.max_connections_per_job)
            if per_host is not None:
                self.max_connections_per_host = _parse_conn_setting(per_host, self.max_connections_per_host)
            for host, gate in self._host_gates.items():
                gate.set_limit(self._effective_host_limit_locked(host))

    def set_host_limit(self, host: str, value: Any) -> None:
        key = str(host or "").strip().lower()
        if not key:
            return
        with self._lock:
            if value is None or value == "":
                self.host_limits.pop(key, None)
                self._host_auto_caps.pop(key, None)
            else:
                parsed = _parse_conn_setting(value, "auto")
                self.host_limits[key] = parsed
                # Explicit user override resets any previous auto-cap so user can probe again
                self._host_auto_caps.pop(key, None)
            gate = self._host_gates.get(key)
            if gate is not None:
                gate.set_limit(self._effective_host_limit_locked(key))

    def _record_host_rejection(self, host: str, active_at_rejection: int, error_label: str) -> int:
        with self._lock:
            cur_gate = self._host_gates.get(host)
            cur_lim = cur_gate.limit if cur_gate else self._effective_host_limit_locked(host)
            new_cap = max(1, min(max(1, active_at_rejection - 1), cur_lim - 1 if cur_lim > 1 else 1))
            self._host_auto_caps[host] = {
                "limit": new_cap,
                "autoAdjusted": True,
                "reason": f"Host {host} rejected >{new_cap} concurrent connections ({error_label})",
                "updatedAt": time.time(),
            }
            if cur_gate is not None:
                cur_gate.set_limit(new_cap)
            return new_cap

    def get_host_states(self) -> Dict[str, Dict[str, Any]]:
        out: Dict[str, Dict[str, Any]] = {}
        with self._lock:
            hosts = sorted(set(self._host_gates.keys()) | set(self.host_limits.keys()) | set(self._host_auto_caps.keys()))
            for h in hosts:
                if not h:
                    continue
                override = self.host_limits.get(h)
                req = override if override is not None else self.max_connections_per_host
                auto_cap = self._host_auto_caps.get(h)
                eff = self._effective_host_limit_locked(h)
                out[h] = {
                    "host": h,
                    "requested": req,
                    "effective": eff,
                    "autoAdjusted": bool(auto_cap) or req == "auto",
                    "reason": auto_cap["reason"] if auto_cap else ("Auto per-host concurrency" if req == "auto" else None),
                }
        return out

    def fetch_bytes(
        self,
        url: str,
        headers: Optional[Dict[str, str]] = None,
        byte_range: Optional[Tuple[int, int]] = None,
        cancel_event: Optional[threading.Event] = None,
        pause_event: Optional[threading.Event] = None,
        on_chunk: Optional[Callable[[int], None]] = None,
        job_ctrl: Optional[AdaptiveConcurrencyController] = None,
        skip_job_gate: bool = False,
    ) -> Tuple[bytes, Dict[str, str]]:
        hdrs = {"User-Agent": f"StreamCatch/{VERSION}"}
        if headers:
            hdrs.update(headers)
        if byte_range is not None:
            hdrs["Range"] = f"bytes={byte_range[0]}-{byte_range[1]}"

        host, host_gate = self._host_gate(url)
        ev_key = id(cancel_event) if cancel_event is not None else None
        last_err: Optional[Exception] = None
        max_attempts = max(self.max_retries, 6)
        for attempt in range(max_attempts):
            if cancel_event and cancel_event.is_set():
                raise CancelledError("download cancelled")
            if pause_event and pause_event.is_set():
                raise PausedError("download paused")
            job_acquired = False
            host_acquired = False
            host_active = 1
            try:
                if job_ctrl is not None and not skip_job_gate:
                    job_ctrl.gate.acquire(cancel_event)
                    job_acquired = True
                host_active = host_gate.acquire(cancel_event)
                host_acquired = True
                if cancel_event and cancel_event.is_set():
                    raise CancelledError("download cancelled")
                if pause_event and pause_event.is_set():
                    raise PausedError("download paused")
                req = urllib.request.Request(url, headers=hdrs, method="GET")
                resp = None
                try:
                    resp = urllib.request.urlopen(req, timeout=self.timeout)
                    if ev_key is not None:
                        with self._lock:
                            self._active_resps.setdefault(ev_key, set()).add(resp)
                    resp_hdrs = {k.lower(): v for k, v in resp.headers.items()}
                    buf = bytearray()
                    while True:
                        if cancel_event and cancel_event.is_set():
                            raise CancelledError("download cancelled")
                        if pause_event and pause_event.is_set():
                            raise PausedError("download paused")
                        piece = resp.read(32768)
                        if not piece:
                            break
                        buf.extend(piece)
                        if on_chunk is not None:
                            on_chunk(len(piece))
                    if cancel_event and cancel_event.is_set():
                        raise CancelledError("download cancelled")
                    if pause_event and pause_event.is_set():
                        raise PausedError("download paused")
                    return bytes(buf), resp_hdrs
                except (CancelledError, PausedError):
                    raise
                except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
                    if cancel_event and cancel_event.is_set():
                        raise CancelledError("download cancelled")
                    if pause_event and pause_event.is_set():
                        raise PausedError("download paused")
                    is_rate_limit = isinstance(exc, urllib.error.HTTPError) and exc.code in (429, 503, 509)
                    is_conn_reset = isinstance(exc, (ConnectionResetError, BrokenPipeError)) or "RemoteDisconnected" in type(exc).__name__
                    if is_rate_limit or (is_conn_reset and host_active > 1):
                        label = f"HTTP {exc.code}" if isinstance(exc, urllib.error.HTTPError) else type(exc).__name__
                        if isinstance(exc, urllib.error.HTTPError):
                            try:
                                exc.close()
                            except Exception:
                                pass
                        new_cap = self._record_host_rejection(host, host_active, label)
                        if job_ctrl is not None:
                            job_ctrl.on_host_rejection(host, host_active, label)
                        last_err = exc
                    elif isinstance(exc, urllib.error.HTTPError) and 400 <= exc.code < 500:
                        raise
                    else:
                        if isinstance(exc, urllib.error.HTTPError):
                            try:
                                exc.close()
                            except Exception:
                                pass
                        last_err = exc
                finally:
                    if resp is not None:
                        if ev_key is not None:
                            with self._lock:
                                bucket = self._active_resps.get(ev_key)
                                if bucket is not None:
                                    bucket.discard(resp)
                                    if not bucket:
                                        self._active_resps.pop(ev_key, None)
                        try:
                            resp.close()
                        except Exception:
                            pass
            finally:
                if host_acquired:
                    host_gate.release()
                if job_acquired and job_ctrl is not None:
                    job_ctrl.gate.release()
            delay = min(2.0, 0.15 * (2 ** min(attempt, 4)))
            if cancel_event is not None:
                if cancel_event.wait(delay):
                    raise CancelledError("download cancelled")
            else:
                time.sleep(delay)
        raise RuntimeError(f"failed fetching {url}: {last_err}")

    def _probe_head(self, url: str, headers: Optional[Dict[str, str]]) -> Tuple[int, bool]:
        hdrs = {"User-Agent": f"StreamCatch/{VERSION}"}
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(url, headers=hdrs, method="HEAD")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                length = int(resp.headers.get("Content-Length") or 0)
                accept_ranges = "bytes" in (resp.headers.get("Accept-Ranges") or "").lower()
                return length, accept_ranges
        except Exception:
            return 0, False

    def download_progressive(
        self,
        url: str,
        dest: Path,
        headers: Optional[Dict[str, str]] = None,
        connections: Any = None,
        cancel_event: Optional[threading.Event] = None,
        pause_event: Optional[threading.Event] = None,
        on_progress: Optional[Callable[[int, int, int, int], None]] = None,
        on_segments: Optional[Callable[[List[Dict[str, Any]]], None]] = None,
        job_ctrl: Optional[AdaptiveConcurrencyController] = None,
        on_first_block: Optional[Callable[[Path], None]] = None,
    ) -> Path:
        def wait_if_paused() -> None:
            while pause_event and pause_event.is_set():
                if cancel_event and cancel_event.is_set():
                    raise CancelledError("download cancelled")
                time.sleep(0.08)

        ctrl = job_ctrl or AdaptiveConcurrencyController(
            requested=connections if connections is not None else self.max_connections_per_job,
            hard_max=32,
        )
        host = self._host_key(url)
        wait_if_paused()
        total_bytes, accepts_ranges = self._probe_head(url, headers)
        dest.parent.mkdir(parents=True, exist_ok=True)

        if not accepts_ranges or total_bytes < self.min_split_bytes or (ctrl.requested != "auto" and int(ctrl.requested) == 1):
            if not accepts_ranges and (ctrl.requested == "auto" or int(ctrl.requested) > 1):
                ctrl.apply_external_cap(1, f"Host {host} does not support byte ranges — limited to 1 connection")
            while True:
                wait_if_paused()
                got = 0
                def single_chunk(n: int) -> None:
                    nonlocal got
                    got += n
                    if on_progress:
                        on_progress(got, total_bytes, 0, 1)
                    if on_segments and total_bytes > 0:
                        on_segments([{"start": 0.0, "span": 1.0, "done": min(1.0, got / total_bytes), "state": "active"}])

                try:
                    data, _ = self.fetch_bytes(
                        url,
                        headers=headers,
                        cancel_event=cancel_event,
                        pause_event=pause_event,
                        on_chunk=single_chunk if (on_progress or on_segments) else None,
                        job_ctrl=ctrl,
                    )
                    break
                except PausedError:
                    if on_segments:
                        on_segments([{"start": 0.0, "span": 1.0, "done": 0.0, "state": "pending"}])
                    continue
            dest.write_bytes(data)
            if on_first_block:
                try:
                    on_first_block(dest)
                except Exception:
                    pass
            if on_progress:
                on_progress(len(data), max(total_bytes, len(data)), 1, 1)
            if on_segments:
                on_segments([{"start": 0.0, "span": 1.0, "done": 1.0, "state": "done"}])
            return dest

        desired_chunks = (
            ctrl.effective
            if (ctrl.requested != "auto" and int(ctrl.requested) <= 8)
            else min(32, max(ctrl.effective, min(16, total_bytes // 262144)))
        )
        num_chunks = max(1, min(32, desired_chunks))
        chunk_size = (total_bytes + num_chunks - 1) // num_chunks
        ranges: List[Tuple[int, int, int]] = []
        for idx in range(num_chunks):
            start = idx * chunk_size
            if start >= total_bytes:
                break
            end = min(total_bytes - 1, start + chunk_size - 1)
            ranges.append((idx, start, end))

        chunk_paths: Dict[int, Path] = {}
        chunk_received = [0] * len(ranges)
        chunk_totals = [end - start + 1 for _, start, end in ranges]
        chunk_states = ["pending"] * len(ranges)
        done_chunks = 0
        prog_lock = threading.Lock()

        def emit_segments_locked() -> None:
            if not on_segments:
                return
            snapshot = []
            for i, (_, st, en) in enumerate(ranges):
                c_tot = max(1, en - st + 1)
                snapshot.append({
                    "start": round(st / total_bytes, 6),
                    "span": round(c_tot / total_bytes, 6),
                    "done": round(min(1.0, chunk_received[i] / c_tot), 4),
                    "state": chunk_states[i],
                })
            on_segments(snapshot)

        with prog_lock:
            emit_segments_locked()

        def strided_indices(n: int) -> List[int]:
            if n <= 1:
                return list(range(n))
            order: List[int] = [0]
            seen = {0}
            step = n
            while len(order) < n:
                half = max(1, step // 2)
                for i in range(half, n, step):
                    if i not in seen:
                        seen.add(i)
                        order.append(i)
                if half == 1:
                    for i in range(n):
                        if i not in seen:
                            seen.add(i)
                            order.append(i)
                    break
                step = half
            return order

        work_queue = collections.deque(strided_indices(len(ranges)))
        abort_err = threading.Event()

        def worker() -> None:
            nonlocal done_chunks
            while True:
                if cancel_event and cancel_event.is_set():
                    raise CancelledError("download cancelled")
                wait_if_paused()
                if abort_err.is_set():
                    return
                with prog_lock:
                    if not work_queue:
                        return
                ctrl.gate.acquire(cancel_event)
                try:
                    if pause_event and pause_event.is_set():
                        continue
                    with prog_lock:
                        if abort_err.is_set() or not work_queue:
                            return
                        idx = work_queue.popleft()
                        _, start, end = ranges[idx]
                        chunk_states[idx] = "active"
                        emit_segments_locked()

                    def on_piece(n: int, c_idx: int = idx) -> None:
                        with prog_lock:
                            chunk_received[c_idx] = min(chunk_totals[c_idx], chunk_received[c_idx] + n)
                            if on_progress:
                                on_progress(sum(chunk_received), total_bytes, done_chunks, len(ranges))
                            emit_segments_locked()

                    try:
                        data, _ = self.fetch_bytes(
                            url,
                            headers=headers,
                            byte_range=(start, end),
                            cancel_event=cancel_event,
                            pause_event=pause_event,
                            on_chunk=on_piece,
                            job_ctrl=ctrl,
                            skip_job_gate=True,
                        )
                    except PausedError:
                        with prog_lock:
                            chunk_received[idx] = 0
                            chunk_states[idx] = "pending"
                            work_queue.appendleft(idx)
                            emit_segments_locked()
                        continue
                    except Exception:
                        abort_err.set()
                        with prog_lock:
                            chunk_states[idx] = "error"
                            emit_segments_locked()
                        raise

                    part = dest.parent / f"{dest.name}.chunk_{idx:04d}.part"
                    part.write_bytes(data)
                    if idx == 0 and on_first_block:
                        try:
                            on_first_block(part)
                        except Exception:
                            pass
                    with prog_lock:
                        chunk_paths[idx] = part
                        chunk_received[idx] = chunk_totals[idx]
                        chunk_states[idx] = "done"
                        done_chunks += 1
                        if on_progress:
                            on_progress(sum(chunk_received), total_bytes, done_chunks, len(ranges))
                        emit_segments_locked()
                finally:
                    ctrl.gate.release()

        pool_size = max(1, min(len(ranges), ctrl.target_cap, 32))
        with concurrent.futures.ThreadPoolExecutor(max_workers=pool_size) as pool:
            futs = [pool.submit(worker) for _ in range(pool_size)]
            for f in concurrent.futures.as_completed(futs):
                f.result()

        with dest.open("wb") as out_f:
            for idx in range(len(ranges)):
                part = chunk_paths[idx]
                out_f.write(part.read_bytes())
                part.unlink(missing_ok=True)
        return dest

    def download_segments(
        self,
        segments: List[Dict[str, Any]],
        dest: Path,
        init_url: Optional[str] = None,
        headers: Optional[Dict[str, str]] = None,
        connections: Any = None,
        cancel_event: Optional[threading.Event] = None,
        pause_event: Optional[threading.Event] = None,
        on_progress: Optional[Callable[[int, int, int, int], None]] = None,
        on_segments: Optional[Callable[[List[Dict[str, Any]]], None]] = None,
        job_ctrl: Optional[AdaptiveConcurrencyController] = None,
        on_first_block: Optional[Callable[[Path], None]] = None,
    ) -> Path:
        def wait_if_paused() -> None:
            while pause_event and pause_event.is_set():
                if cancel_event and cancel_event.is_set():
                    raise CancelledError("download cancelled")
                time.sleep(0.08)

        ctrl = job_ctrl or AdaptiveConcurrencyController(
            requested=connections if connections is not None else self.max_connections_per_job,
            hard_max=32,
        )
        dest.parent.mkdir(parents=True, exist_ok=True)
        key_cache: Dict[str, bytes] = {}
        key_lock = threading.Lock()

        def get_key(uri: str) -> bytes:
            with key_lock:
                if uri in key_cache:
                    return key_cache[uri]
            raw, _ = self.fetch_bytes(uri, headers=headers, cancel_event=cancel_event, pause_event=pause_event)
            if len(raw) != 16:
                raise ValueError(f"HLS AES-128 key at {uri} is {len(raw)} bytes (expected 16)")
            with key_lock:
                key_cache[uri] = raw
            return raw

        init_bytes = b""
        if init_url:
            while True:
                wait_if_paused()
                try:
                    init_bytes, _ = self.fetch_bytes(init_url, headers=headers, cancel_event=cancel_event, pause_event=pause_event)
                    break
                except PausedError:
                    continue

        part_paths: Dict[int, Path] = {}
        done_bytes = len(init_bytes)
        done_segs = 0
        total_segs = len(segments)
        probed_first = {"done": False}
        num_parts = min(max(ctrl.effective, min(16, ctrl.target_cap)), max(1, total_segs))
        partitions: List[Tuple[int, int]] = []
        for p in range(num_parts):
            lo = (p * total_segs) // num_parts
            hi = ((p + 1) * total_segs) // num_parts
            if hi > lo:
                partitions.append((lo, hi))

        part_done = [0] * len(partitions)
        part_state = ["pending"] * len(partitions)
        prog_lock = threading.Lock()
        win_state = {"t": time.monotonic(), "bytes": 0}

        def emit_part_states_locked() -> None:
            if not on_segments or total_segs == 0:
                return
            out = []
            for p_idx, (lo, hi) in enumerate(partitions):
                count = max(1, hi - lo)
                out.append({
                    "start": round(lo / total_segs, 6),
                    "span": round(count / total_segs, 6),
                    "done": round(min(1.0, part_done[p_idx] / count), 4),
                    "state": part_state[p_idx],
                })
            on_segments(out)

        with prog_lock:
            emit_part_states_locked()

        def strided_part_order(n: int) -> List[int]:
            if n <= 1:
                return list(range(n))
            order: List[int] = [0]
            seen = {0}
            step = n
            while len(order) < n:
                half = max(1, step // 2)
                for i in range(half, n, step):
                    if i not in seen:
                        seen.add(i)
                        order.append(i)
                if half == 1:
                    for i in range(n):
                        if i not in seen:
                            seen.add(i)
                            order.append(i)
                    break
                step = half
            return order

        work_queue = collections.deque(
            (p_idx, partitions[p_idx][0], partitions[p_idx][1])
            for p_idx in strided_part_order(len(partitions))
        )
        abort_err = threading.Event()

        def worker_loop() -> None:
            nonlocal done_bytes, done_segs
            while True:
                if cancel_event and cancel_event.is_set():
                    raise CancelledError("download cancelled")
                wait_if_paused()
                if abort_err.is_set():
                    return
                with prog_lock:
                    if not work_queue:
                        return
                ctrl.gate.acquire(cancel_event)
                try:
                    if pause_event and pause_event.is_set():
                        continue
                    with prog_lock:
                        if abort_err.is_set() or not work_queue:
                            return
                        p_idx, cur_idx, hi = work_queue.popleft()
                        part_state[p_idx] = "active"
                        emit_part_states_locked()
                    idx = cur_idx
                    while idx < hi:
                        if cancel_event and cancel_event.is_set():
                            raise CancelledError("download cancelled")
                        if pause_event and pause_event.is_set():
                            with prog_lock:
                                part_state[p_idx] = "pending"
                                work_queue.appendleft((p_idx, idx, hi))
                                emit_part_states_locked()
                            break
                        if abort_err.is_set():
                            return
                        seg = segments[idx]
                        byte_range: Optional[Tuple[int, int]] = None
                        if seg.get("byteRange"):
                            br = seg["byteRange"]
                            if "@" in br:
                                length_s, off_s = br.split("@", 1)
                                off = int(off_s)
                                byte_range = (off, off + int(length_s) - 1)
                        try:
                            raw, _ = self.fetch_bytes(
                                seg["url"],
                                headers=headers,
                                byte_range=byte_range,
                                cancel_event=cancel_event,
                                pause_event=pause_event,
                                job_ctrl=ctrl,
                                skip_job_gate=True,
                            )
                            key_info = seg.get("key")
                            if key_info and key_info.get("method") == "AES-128" and key_info.get("uri"):
                                key_bytes = get_key(key_info["uri"])
                                iv_bytes = parse_hls_iv(key_info.get("iv"), seg.get("sequence", idx))
                                raw = aes128_cbc_decrypt(raw, key_bytes, iv_bytes)
                        except PausedError:
                            with prog_lock:
                                part_state[p_idx] = "pending"
                                work_queue.appendleft((p_idx, idx, hi))
                                emit_part_states_locked()
                            break
                        except Exception:
                            abort_err.set()
                            with prog_lock:
                                part_state[p_idx] = "error"
                                emit_part_states_locked()
                            raise
                        part = dest.parent / f"{dest.name}.seg_{idx:06d}.part"
                        part.write_bytes(raw)
                        fire_probe_path = None
                        observe_args = None
                        with prog_lock:
                            part_paths[idx] = part
                            part_done[p_idx] += 1
                            done_bytes += len(raw)
                            done_segs += 1
                            if on_first_block and not probed_first["done"] and (idx == 0 or done_segs == 1):
                                probed_first["done"] = True
                                if init_bytes:
                                    sample = dest.parent / f"{dest.name}.probe_sample.part"
                                    sample.write_bytes(init_bytes + raw)
                                    fire_probe_path = sample
                                else:
                                    fire_probe_path = part
                            win_state["bytes"] += len(raw)
                            now_m = time.monotonic()
                            dt = now_m - win_state["t"]
                            if dt >= 0.8 and win_state["bytes"] > 0:
                                observe_args = (win_state["bytes"], dt)
                                win_state["t"] = now_m
                                win_state["bytes"] = 0
                            if on_progress:
                                on_progress(done_bytes, 0, done_segs, total_segs)
                            emit_part_states_locked()
                        if fire_probe_path is not None:
                            try:
                                on_first_block(fire_probe_path)
                            except Exception:
                                pass
                            finally:
                                if fire_probe_path.name.endswith(".probe_sample.part"):
                                    fire_probe_path.unlink(missing_ok=True)
                        if observe_args is not None:
                            ctrl.observe_throughput(*observe_args)
                        idx += 1
                        if idx < hi and ctrl.gate.over_limit():
                            with prog_lock:
                                part_state[p_idx] = "pending"
                                work_queue.appendleft((p_idx, idx, hi))
                                emit_part_states_locked()
                            break
                    else:
                        with prog_lock:
                            part_state[p_idx] = "done"
                            emit_part_states_locked()
                finally:
                    ctrl.gate.release()

        pool_size = max(1, len(partitions))
        with concurrent.futures.ThreadPoolExecutor(max_workers=pool_size) as pool:
            futs = [pool.submit(worker_loop) for _ in range(pool_size)]
            for f in concurrent.futures.as_completed(futs):
                f.result()

        with dest.open("wb") as out_f:
            if init_bytes:
                out_f.write(init_bytes)
            for idx in range(total_segs):
                part = part_paths[idx]
                out_f.write(part.read_bytes())
                part.unlink(missing_ok=True)
        return dest


# ---------------------------------------------------------------------------
# FFmpeg MKV / MP4 multi-track muxer (spec §6)
# ---------------------------------------------------------------------------

def unique_output_path(output_dir: Path, filename: str, container: str, overwrite: bool = False) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    candidate = output_dir / f"{filename}.{container}"
    if overwrite or not candidate.exists():
        return candidate
    n = 2
    while True:
        alt = output_dir / f"{filename} ({n}).{container}"
        if not alt.exists():
            return alt
        n += 1


def _normalize_vcodec(raw: str) -> str:
    s = str(raw or "").lower()
    if "av1" in s or "av01" in s:
        return "av1"
    if "hevc" in s or "h265" in s or "hvc1" in s:
        return "hevc"
    if "h264" in s or "avc" in s:
        return "h264"
    if "vp9" in s:
        return "vp9"
    if "vp8" in s:
        return "vp8"
    return s


def _normalize_acodec(raw: str) -> str:
    s = str(raw or "").lower()
    if "eac3" in s or "ec-3" in s:
        return "eac3"
    if "ac3" in s or "ac-3" in s:
        return "ac3"
    if "opus" in s:
        return "opus"
    if "flac" in s:
        return "flac"
    if "aac" in s or "mp4a" in s:
        return "aac"
    if "mp3" in s:
        return "mp3"
    if "vorbis" in s:
        return "vorbis"
    return s


def _format_channels(count: int, layout: str = "") -> str:
    lay = str(layout or "").lower()
    if "7.1" in lay or count >= 8:
        return "7.1"
    if "5.1" in lay or count == 6:
        return "5.1"
    if "stereo" in lay or count == 2:
        return "2.0"
    if "mono" in lay or count == 1:
        return "1.0"
    return f"{count}ch" if count > 0 else ""


def probe_media_file(ffprobe_bin: Optional[str], path: Path) -> Optional[Dict[str, Any]]:
    if not ffprobe_bin or not path.exists() or path.stat().st_size == 0:
        return None
    try:
        proc = subprocess.run(
            [ffprobe_bin, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return None
        data = json.loads(proc.stdout)
    except Exception:
        return None

    streams = data.get("streams") or []
    fmt = data.get("format") or {}
    v_stream = next((s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")), None)
    a_streams = [s for s in streams if s.get("codec_type") == "audio"]
    s_streams = [s for s in streams if s.get("codec_type") == "subtitle"]

    fps = 0.0
    if v_stream:
        rfr = str(v_stream.get("avg_frame_rate") or v_stream.get("r_frame_rate") or "0/1")
        if "/" in rfr:
            num, den = rfr.split("/", 1)
            try:
                if float(den) > 0:
                    fps = round(float(num) / float(den), 2)
            except ValueError:
                pass

    audio_list = []
    for idx, a in enumerate(a_streams):
        ch = int(a.get("channels") or 0)
        tags = {k.lower(): v for k, v in (a.get("tags") or {}).items()}
        audio_list.append({
            "index": idx,
            "codec": _normalize_acodec(a.get("codec_name") or ""),
            "channels": _format_channels(ch, a.get("channel_layout") or ""),
            "channelCount": ch,
            "language": tags.get("language") or "",
            "title": tags.get("title") or "",
            "bitrateKbps": int(int(a.get("bit_rate") or 0) / 1000) if str(a.get("bit_rate") or "").isdigit() else 0,
        })

    sub_list = []
    for idx, s in enumerate(s_streams):
        tags = {k.lower(): v for k, v in (s.get("tags") or {}).items()}
        sub_list.append({
            "index": idx,
            "codec": str(s.get("codec_name") or "").lower(),
            "language": tags.get("language") or "",
            "title": tags.get("title") or "",
        })

    raw_br = fmt.get("bit_rate") or (v_stream.get("bit_rate") if v_stream else 0) or 0
    try:
        br_kbps = int(int(raw_br) / 1000)
    except (TypeError, ValueError):
        br_kbps = 0
    try:
        dur = round(float(fmt.get("duration") or 0.0), 2)
    except (TypeError, ValueError):
        dur = 0.0

    primary_audio = audio_list[0] if audio_list else {}
    return {
        "hasVideo": bool(v_stream),
        "vcodec": _normalize_vcodec(v_stream.get("codec_name") or "") if v_stream else "",
        "width": int(v_stream.get("width") or 0) if v_stream else 0,
        "height": int(v_stream.get("height") or 0) if v_stream else 0,
        "fps": fps,
        "acodec": primary_audio.get("codec", ""),
        "channels": primary_audio.get("channels", ""),
        "channelCount": primary_audio.get("channelCount", 0),
        "bitrateKbps": br_kbps,
        "durationSeconds": dur,
        "audioCount": len(audio_list),
        "subtitleCount": len(sub_list),
        "audioStreams": audio_list,
        "subtitleStreams": sub_list,
    }


def _http_get_json(url: str, timeout: float = 4.0) -> Optional[Any]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": f"StreamCatch/{VERSION}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None


def _looks_like_site_brand(segment: str, host_stem: str = "") -> bool:
    seg = str(segment or "").strip()
    if not seg:
        return True
    low = seg.lower()
    if host_stem and len(host_stem) >= 3 and host_stem in re.sub(r"[^a-z0-9]", "", low):
        return True
    if re.search(r"(?:\(\s*[a-z0-9-]+\.[a-z]{2,4}\s*\)?|\b[a-z0-9-]+\.(?:com|org|net|io|tv|to|de|cc|me|ac|gg|xyz|stream)\b)", low):
        return True
    if re.match(r"^(?:watch|stream|online|hd|free|kostenlos|deutsch|german|english|youtube|vimeo|twitch|dailymotion)\b", low):
        return True
    return False


_RELEASE_CLUTTER_TOK_RE = re.compile(
    r"^(?:2160p|1080p|1080i|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|"
    r"web[-.]?dl|web[-.]?rip|web|blu[-.]?ray|bd[-.]?rip|br[-.]?rip|dvd[-.]?rip|hdtv|remux|"
    r"hdr10\+?|hdr|dv|dovi|10bit|8bit|x264|x265|h\.?264|h\.?265|hevc|avc|av1|vp9|xvid|divx|"
    r"aac\d*(?:\.\d)?|ddp\d*(?:\.\d)?|dd\d*(?:\.\d)?|e?ac-?3d?|dts(?:-?hd)?|truehd|atmos|flac|opus|mp3|"
    r"proper|repack|internal|extended|uncut|unrated|directors?\.?cut|dual|multi|german|english|dl|ml|dubbed|subbed)$",
    flags=re.I,
)
_LEADING_PLAYER_VERB_RE = re.compile(r"^(?:watch|stream|play|download|view|anschauen|sehen)\s+", flags=re.I)
_IMDB_STOPWORDS = {"the", "a", "an", "of", "in", "on", "at", "to", "for", "and", "or", "watch", "stream", "play"}


def _strip_release_clutter_py(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    s = re.sub(r"^\[[^\]]+\]\s*", "", s)
    s = re.sub(r"\s*\[[^\]]+\]$", "", s)
    s = _LEADING_PLAYER_VERB_RE.sub("", s).strip()
    if (s.count(".") + s.count("_")) >= 2 and "  " not in s:
        s = re.sub(r"([257])\.([01])(?![0-9])", lambda m: f"{m.group(1)}\x00{m.group(2)}", s)
        s = re.sub(r"[._]+", " ", s)
        s = s.replace("\x00", ".")
    tokens = [t for t in re.split(r"\s+", s) if t]
    kept: List[str] = []
    hit_tech = False
    for i, tok in enumerate(tokens):
        clean_tok = tok.strip("()[].,")
        dash_parts = clean_tok.split("-")
        if len(dash_parts) == 2 and _RELEASE_CLUTTER_TOK_RE.match(dash_parts[0]) and re.fullmatch(r"[A-Za-z0-9]{2,}", dash_parts[1]):
            hit_tech = True
            break
        if _RELEASE_CLUTTER_TOK_RE.match(clean_tok):
            hit_tech = True
            continue
        if hit_tech and i == len(tokens) - 1 and re.fullmatch(r"-?[A-Za-z0-9]{2,16}", clean_tok):
            continue
        if not hit_tech:
            kept.append(tok)
    res = " ".join(kept).strip(" -–—:|.")
    return res or s.strip(" -–—:|.")


def _imdb_title_matches(query: str, candidate: str) -> bool:
    q_words = [w for w in re.findall(r"[a-z0-9]+", str(query or "").lower()) if len(w) >= 2 and w not in _IMDB_STOPWORDS]
    c_words = set(re.findall(r"[a-z0-9]+", str(candidate or "").lower()))
    if not q_words or not c_words:
        return False
    hits = sum(1 for w in q_words if w in c_words)
    return hits >= max(1, (len(q_words) + 1) // 2)


def _clean_lookup_query(raw_title: str, page_url: str = "") -> Tuple[str, Optional[int], Optional[int], Optional[int], str]:
    s = str(raw_title or "").strip()
    s = re.sub(r"^\[[^\]]+\]\s*", "", s)
    s = _LEADING_PLAYER_VERB_RE.sub("", s).strip()
    host_stem = ""
    if page_url:
        try:
            host = (urllib.parse.urlsplit(page_url).hostname or "").lower()
            host = re.sub(r"^www\.", "", host)
            host_stem = re.sub(r"[^a-z0-9]", "", host.split(".")[0]) if host else ""
        except Exception:
            host_stem = ""

    # Strip trailing site brand / domain suffixes separated by standard title delimiters
    for _ in range(3):
        m_sep = re.search(r"^(.*)\s+(?:-|\||—|–|::|·)\s+(.+)$", s)
        if not m_sep:
            break
        left, right = m_sep.group(1).strip(), m_sep.group(2).strip()
        if left and _looks_like_site_brand(right, host_stem):
            s = left
            continue
        break

    year: Optional[int] = None
    ym = re.search(r"[\(\[\s]((?:19|20)\d{2})[\)\]\s]?", s)
    if ym:
        year = int(ym.group(1))
    season: Optional[int] = None
    episode: Optional[int] = None
    ep_title = ""
    show_part = s
    m = re.search(r"\bS(\d{1,2})E(\d{1,3})\b", s, flags=re.I)
    if not m:
        m = re.search(r"\b(\d{1,2})x(\d{1,3})\b", s, flags=re.I)
    if not m:
        m = re.search(r"\b(?:season|staffel)\s*(\d{1,2})\s*[-–—,|]*\s*(?:episode|folge|ep\.?)\s*(\d{1,3})\b", s, flags=re.I)
    if m:
        season = int(m.group(1))
        episode = int(m.group(2))
        show_part = _strip_release_clutter_py(s[:m.start()].strip(" -–—:|."))
        rest = _strip_release_clutter_py(s[m.end():].strip(" -–—:|."))
        if rest and not _looks_like_site_brand(rest, host_stem):
            ep_title = rest
    else:
        if ym:
            show_part = s[:ym.start()].strip(" -–—:|.")
        show_part = _strip_release_clutter_py(show_part)
    show_part = re.sub(r"[._]+", " ", show_part).strip(" -–—:|.")
    return show_part or s, year, season, episode, ep_title


def _extract_wikidata_lang_map(labels: Dict[str, Any]) -> Dict[str, str]:
    lang_map = {"de": ("ger", "deu"), "en": ("eng",), "fr": ("fra",), "es": ("spa",), "ja": ("jpn",), "it": ("ita",)}
    out: Dict[str, str] = {}
    for w_lang, codes in lang_map.items():
        val = (labels.get(w_lang) or {}).get("value")
        if val:
            for c in codes:
                out[c] = str(val)
    return out


def _fetch_wikidata_labels(qid_wd: str) -> Dict[str, str]:
    wd_ent = _http_get_json(
        f"https://www.wikidata.org/w/api.php?action=wbgetentities&ids={urllib.parse.quote(qid_wd)}&props=labels&languages=de|en|fr|es|ja|it&format=json"
    )
    labels = (((wd_ent or {}).get("entities") or {}).get(qid_wd) or {}).get("labels") or {}
    return _extract_wikidata_lang_map(labels)


def _lookup_wikidata_episode_labels(
    showname: str,
    episodename: str,
    season: Optional[int] = None,
    episode: Optional[int] = None,
    alt_ep_title: str = "",
) -> Dict[str, str]:
    if not showname or not (episodename or alt_ep_title):
        return {}
    show_low = showname.lower()
    ep_low = episodename.lower()
    alt_low = str(alt_ep_title or "").strip().lower()

    candidate_qids: List[str] = []
    queries: List[str] = []
    if episodename:
        queries.append(f'"{episodename}" "{showname}"')
        queries.append(f'"{episodename}" {showname} episode')
    if alt_ep_title and alt_low != ep_low:
        queries.append(f'"{alt_ep_title}" "{showname}"')

    for q in queries:
        res = _http_get_json(
            f"https://www.wikidata.org/w/api.php?action=query&list=search&srsearch={urllib.parse.quote(q)}&srnamespace=0&srlimit=6&format=json"
        )
        hits = ((res or {}).get("query") or {}).get("search")
        if isinstance(hits, list):
            for h in hits:
                qid = str(h.get("title") or "")
                if qid.startswith("Q") and qid not in candidate_qids:
                    candidate_qids.append(qid)
        if candidate_qids:
            break

    # Fallback to label prefix search if full-text returned nothing
    if not candidate_qids and episodename:
        wd_ep_s = _http_get_json(
            f"https://www.wikidata.org/w/api.php?action=wbsearchentities&search={urllib.parse.quote(episodename)}&language=en&format=json&limit=8"
        )
        hits = (wd_ep_s or {}).get("search")
        if isinstance(hits, list):
            for h in hits:
                qid = str(h.get("id") or "")
                if qid.startswith("Q") and qid not in candidate_qids:
                    candidate_qids.append(qid)

    if not candidate_qids:
        return {}

    ids_param = "|".join(candidate_qids[:8])
    wd_ent = _http_get_json(
        f"https://www.wikidata.org/w/api.php?action=wbgetentities&ids={urllib.parse.quote(ids_param)}&props=labels|descriptions&languages=de|en|fr|es|ja|it&format=json"
    )
    entities = (wd_ent or {}).get("entities")
    if not isinstance(entities, dict):
        return {}

    se_re = None
    if season is not None and episode is not None:
        se_re = re.compile(rf"\bS0?{int(season)}\s*E0?{int(episode)}\b", flags=re.I)

    best_score = 0
    best_labels: Dict[str, Any] = {}
    for qid in candidate_qids[:8]:
        ent = entities.get(qid)
        if not isinstance(ent, dict):
            continue
        labels = ent.get("labels") or {}
        descs = ent.get("descriptions") or {}
        desc_all = " ".join(str((d or {}).get("value") or "").lower() for d in descs.values())
        lbl_all = [str((l or {}).get("value") or "").lower() for l in labels.values()]
        is_ep_desc = any(w in desc_all for w in ("episode", "folge", "épisode", "episodio", "episod"))
        if not is_ep_desc:
            continue
        score = 1
        if show_low in desc_all:
            score += 5
        if ep_low and any(l == ep_low for l in lbl_all):
            score += 4
        if alt_low and any(l == alt_low for l in lbl_all):
            score += 3
        if se_re and se_re.search(desc_all):
            score += 6
        if score > best_score:
            best_score = score
            best_labels = labels

    if best_score < 6:
        return {}
    return _extract_wikidata_lang_map(best_labels)


def lookup_media_metadata(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_title = str(payload.get("title") or "").strip()
    page_url = str(payload.get("pageUrl") or "").strip()
    media_type_req = str(payload.get("mediaType") or "auto").strip().lower()
    online = payload.get("online", True) is not False

    clean_name, parsed_year, parsed_season, parsed_episode, parsed_ep_title = _clean_lookup_query(raw_title, page_url=page_url)

    # URL fallback for season/episode
    if parsed_season is None and page_url:
        try:
            path = urllib.parse.urlsplit(page_url).path
            u1 = re.search(r"/(?:series|serie|show|shows|tv|media)/([^/]+)/(?:season|staffel)-?(\d{1,2})/(?:episode|folge|ep)-?(\d{1,3})", path, flags=re.I)
            if u1:
                if not clean_name or clean_name.lower() == "stream":
                    clean_name = urllib.parse.unquote(u1.group(1)).replace("-", " ").title()
                parsed_season = int(u1.group(2))
                parsed_episode = int(u1.group(3))
        except Exception:
            pass

    season = int(payload["season"]) if payload.get("season") not in (None, "") else parsed_season
    episode = int(payload["episode"]) if payload.get("episode") not in (None, "") else parsed_episode
    year = int(payload["year"]) if payload.get("year") not in (None, "") else parsed_year

    kind = media_type_req if media_type_req in ("movie", "show") else ("show" if (season is not None and episode is not None) else "movie")
    imdb_id = ""
    poster_url = ""
    name = clean_name
    showname = clean_name
    episodename = parsed_ep_title
    titles: Dict[str, str] = {"eng": name, "ger": name, "deu": name}
    episode_titles: Dict[str, str] = {}
    if episodename:
        episode_titles = {"eng": episodename, "ger": episodename, "deu": episodename}
    source = "local"

    if online and clean_name:
        # 1) TVmaze public REST API for TV shows & episode titles
        if kind == "show" or media_type_req == "auto":
            tv = _http_get_json(f"https://api.tvmaze.com/singlesearch/shows?q={urllib.parse.quote(clean_name)}&embed=episodes")
            if isinstance(tv, dict) and tv.get("name"):
                if kind == "show" or (season is not None and episode is not None):
                    kind = "show"
                    showname = str(tv["name"])
                    name = showname
                    titles["eng"] = showname
                    titles.setdefault("ger", showname)
                    titles.setdefault("deu", showname)
                    if not year and tv.get("premiered"):
                        try:
                            year = int(str(tv["premiered"])[:4])
                        except ValueError:
                            pass
                    imdb_id = str((tv.get("externals") or {}).get("imdb") or imdb_id)
                    if not poster_url and isinstance(tv.get("image"), dict):
                        poster_url = str(tv["image"].get("original") or tv["image"].get("medium") or "")
                    eps = ((tv.get("_embedded") or {}).get("episodes")) or []
                    if season is not None and episode is not None:
                        ep_hit = next((e for e in eps if e.get("season") == season and e.get("number") == episode), None)
                        if ep_hit and ep_hit.get("name"):
                            episodename = str(ep_hit["name"])
                            # Replace any unverified tab-title text with the authoritative TVmaze title
                            episode_titles = {"eng": episodename, "ger": episodename, "deu": episodename}
                    source = "tvmaze"

        # 2) IMDb public suggestion JSON for movies/shows, IMDb ID, year & poster
        slug = re.sub(r"[^a-z0-9]+", "_", clean_name.lower()).strip("_")
        if slug and (not imdb_id or not poster_url or source == "local"):
            imdb_data = _http_get_json(f"https://v3.sg.media-imdb.com/suggestion/{slug[0]}/{urllib.parse.quote(slug)}.json")
            items = (imdb_data or {}).get("d") if isinstance(imdb_data, dict) else None
            if isinstance(items, list):
                best = None
                for it in items:
                    qid = str(it.get("qid") or "").lower()
                    if not str(it.get("id") or "").startswith("tt"):
                        continue
                    if not _imdb_title_matches(clean_name, str(it.get("l") or "")):
                        continue
                    if kind == "show" and "tv" in qid:
                        best = it
                        break
                    if kind == "movie" and qid in ("movie", "tvmovie", "short", "video"):
                        best = it
                        break
                    if best is None:
                        best = it
                if best:
                    if not imdb_id:
                        imdb_id = str(best.get("id") or "")
                    if best.get("l") and source == "local":
                        name = str(best["l"])
                        showname = name
                        titles["eng"] = name
                    if best.get("y") and not year:
                        try:
                            year = int(best["y"])
                        except ValueError:
                            pass
                    if not poster_url and isinstance(best.get("i"), dict):
                        poster_url = str(best["i"].get("imageUrl") or "")
                    qid = str(best.get("qid") or "").lower()
                    if media_type_req == "auto" and season is None:
                        kind = "show" if "tv" in qid else "movie"
                    if source == "local":
                        source = "imdb"

        # 3) Wikidata public API for multilingual localized show/movie titles
        if name:
            wd_q = imdb_id or name
            wd_search = _http_get_json(
                f"https://www.wikidata.org/w/api.php?action=wbsearchentities&search={urllib.parse.quote(wd_q)}&language=en&format=json&limit=3"
            )
            wd_hits = (wd_search or {}).get("search") if isinstance(wd_search, dict) else None
            if isinstance(wd_hits, list) and wd_hits:
                qid_wd = wd_hits[0].get("id")
                if qid_wd:
                    localized = _fetch_wikidata_labels(qid_wd)
                    titles.update(localized)
                    if source == "local" and localized:
                        source = "wikidata"

        # 4) Wikidata localized episode title lookup (German, French, Spanish, Japanese, Italian, English)
        if kind == "show" and episodename and showname:
            ep_loc = _lookup_wikidata_episode_labels(
                showname,
                episodename,
                season=season,
                episode=episode,
                alt_ep_title=parsed_ep_title,
            )
            if ep_loc:
                episode_titles.update(ep_loc)

    return {
        "ok": True,
        "kind": kind,
        "imdbId": imdb_id,
        "name": name,
        "showname": showname,
        "year": year,
        "season": season,
        "episode": episode,
        "episodename": episodename,
        "titles": titles,
        "episodeTitles": episode_titles,
        "posterUrl": poster_url,
        "source": source,
    }


_NUMERIC_TPL_FIELDS = {"year", "season", "episode", "width", "height", "fps"}
_LOCALIZABLE_TPL_FIELDS = {"name", "showname", "show", "episodename", "title"}
_TPL_LANG_ALIAS = {
    "de": "ger", "at": "ger", "ch": "ger", "deu": "ger", "ger": "ger",
    "en": "eng", "us": "eng", "uk": "eng", "gb": "eng", "au": "eng", "ca": "eng", "eng": "eng",
    "fr": "fra", "fre": "fra", "fra": "fra",
    "es": "spa", "esp": "spa", "mx": "spa", "spa": "spa",
    "ja": "jpn", "jp": "jpn", "jpn": "jpn",
    "it": "ita", "ita": "ita",
    "ko": "kor", "kr": "kor", "kor": "kor",
    "pt": "por", "br": "por", "por": "por",
    "ru": "rus", "rus": "rus",
    "nl": "nld", "dut": "nld", "nld": "nld",
    "pl": "pol", "pol": "pol",
    "zh": "zho", "cn": "zho", "tw": "zho", "chi": "zho", "zho": "zho",
}
_WIN_RESERVED_RE = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", flags=re.I)


def _sanitize_filename_py(raw: str) -> str:
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', " ", str(raw or ""))
    s = re.sub(r"\s+", " ", s).strip(" .")
    if not s:
        return "stream"
    if _WIN_RESERVED_RE.match(s):
        s = f"{s}_"
    return s[:180].rstrip(" .") or "stream"


def _truncate_ellipsis_py(text: str, max_len: int) -> str:
    s = str(text or "")
    if max_len <= 0 or len(s) <= max_len:
        return s
    if max_len == 1:
        return s[:1]
    return re.sub(r"[\s,]+$", "", s[:max_len - 1]) + "\u2026"


def _lookup_localized_py(mapping: Any, raw_lang: str, fallback: str) -> str:
    if not isinstance(mapping, dict):
        return fallback
    low = str(raw_lang or "").strip().lower()
    canon = _TPL_LANG_ALIAS.get(low, low)
    alt = "deu" if canon == "ger" else ("ger" if canon == "deu" else canon)
    return str(mapping.get(low) or mapping.get(canon) or mapping.get(alt) or fallback)


def _is_generic_track_title(raw: Any) -> bool:
    s = str(raw or "").strip().lower()
    return (not s) or bool(re.match(r"^(?:default|main|primary|sound|audio(?:\s*\d+)?|track(?:\s*\d+)?|stream(?:\s*\d+)?|subtitle(?:\s*\d+)?|sub(?:\s*\d+)?|und|unknown)$", s))


def render_template_str(template: str, ctx: Dict[str, Any], for_filename: bool = False) -> str:
    mi = ctx.get("mediaInfo") if isinstance(ctx.get("mediaInfo"), dict) else {}
    name = str(ctx.get("name") or ctx.get("showname") or ctx.get("title") or "")
    showname = str(ctx.get("showname") or ctx.get("show") or name)
    episodename = str(ctx.get("episodename") or "")
    height = int(ctx.get("height") or mi.get("height") or 0)
    width = int(ctx.get("width") or mi.get("width") or 0)
    resolution = str(ctx.get("resolution") or (f"{height}p" if height > 0 else ""))
    br_kbps = int(ctx.get("bitrateKbps") or mi.get("bitrateKbps") or 0)
    bitrate = str(ctx.get("bitrate") or (f"{br_kbps}k" if br_kbps > 0 else ""))
    ext = str(ctx.get("ext") or ctx.get("container") or "mkv")
    domain = re.sub(r"^www\.", "", str(ctx.get("domain") or ""), flags=re.I)

    values: Dict[str, Any] = {
        "name": name,
        "title": str(ctx.get("title") or name),
        "showname": showname,
        "show": showname,
        "season": "" if ctx.get("season") is None else ctx.get("season"),
        "episode": "" if ctx.get("episode") is None else ctx.get("episode"),
        "episodename": episodename,
        "year": ctx.get("year") or "",
        "domain": domain,
        "date": time.strftime("%Y-%m-%d", time.gmtime()),
        "resolution": resolution,
        "width": width or "",
        "height": height or "",
        "vcodec": _normalize_vcodec(str(ctx.get("vcodec") or mi.get("vcodec") or "")),
        "acodec": _normalize_acodec(str(ctx.get("acodec") or mi.get("acodec") or "")),
        "channels": str(ctx.get("channels") or mi.get("channels") or ""),
        "bitrate": bitrate,
        "fps": ctx.get("fps") or mi.get("fps") or "",
        "lang": str(ctx.get("lang") or ""),
        "ext": ext,
    }

    def resolve_key(raw_key: str, raw_fmt: Optional[str]) -> str:
        key = str(raw_key or "").lower()
        fmt = str(raw_fmt or "").strip()
        val = values.get(key)
        lang_mod = ""
        max_len = 0
        pad_w = 0
        if fmt:
            if key in _NUMERIC_TPL_FIELDS and re.fullmatch(r"0+", fmt):
                pad_w = len(fmt)
            else:
                for part in (p.strip() for p in fmt.split(",") if p.strip()):
                    if re.fullmatch(r"[1-9]\d*", part):
                        max_len = int(part)
                    elif re.fullmatch(r"[a-z]{2,3}", part, flags=re.I):
                        lang_mod = part.lower()
        if val is None:
            m_loc = re.match(r"^([a-z]{2,3})-(name|showname|episodename)$", key)
            if m_loc:
                lc, fld = m_loc.group(1), m_loc.group(2)
                if fld == "episodename":
                    val = _lookup_localized_py(ctx.get("episodeTitles"), lc, episodename or name)
                elif fld == "showname":
                    val = _lookup_localized_py(ctx.get("titles"), lc, showname)
                else:
                    val = _lookup_localized_py(ctx.get("titles"), lc, name)
        elif lang_mod and key in _LOCALIZABLE_TPL_FIELDS:
            if key == "episodename":
                val = _lookup_localized_py(ctx.get("episodeTitles"), lang_mod, episodename or name)
            else:
                val = _lookup_localized_py(ctx.get("titles"), lang_mod, str(val))
        if val is None or val == "":
            return ""
        if pad_w > 0:
            try:
                return str(int(float(val))).zfill(pad_w)
            except (TypeError, ValueError):
                pass
        s_val = str(val)
        if max_len > 0:
            s_val = _truncate_ellipsis_py(s_val, max_len)
        return s_val

    base = str(template or "")
    if for_filename:
        base = re.sub(r"\.\{ext\}\s*$", "", base, flags=re.I)

    def repl_bracket(m: re.Match) -> str:
        v = resolve_key(m.group(1), m.group(2))
        return re.sub(r"\{[^}]+\}", v, m.group(0)) if v else ""

    def repl_dot(m: re.Match) -> str:
        v = resolve_key(m.group(1), m.group(2))
        return f".{v}" if v else ""

    def repl_plain(m: re.Match) -> str:
        return resolve_key(m.group(1), m.group(2))

    rendered = re.sub(r"\s*[\[\(]\{([a-z0-9_-]+)(?::([^}]+))?\}[\]\)]", repl_bracket, base, flags=re.I)
    rendered = re.sub(r"\.\{([a-z0-9_-]+)(?::([^}]+))?\}", repl_dot, rendered, flags=re.I)
    rendered = re.sub(r"\{([a-z0-9_-]+)(?::([^}]+))?\}", repl_plain, rendered, flags=re.I)
    rendered = re.sub(r"\s{2,}", " ", rendered)
    rendered = re.sub(r"\s+-\s*$", "", rendered).strip()
    return _sanitize_filename_py(rendered) if for_filename else rendered


def build_mux_command(
    ffmpeg_bin: str,
    container: str,
    out_file: Path,
    video_file: Optional[Path] = None,
    audio_files: Optional[List[Tuple[Path, Dict[str, Any]]]] = None,
    subtitle_files: Optional[List[Tuple[Path, Dict[str, Any]]]] = None,
    keep_video_audio: bool = False,
    video_language: Optional[str] = None,
    video_audio_language: Optional[str] = None,
    video_audio_title: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
    thumbnail_file: Optional[Path] = None,
    transcode_fallback: bool = False,
) -> List[str]:
    audio_files = audio_files or []
    subtitle_files = subtitle_files or []
    meta_cfg = metadata if isinstance(metadata, dict) else {}
    strip_existing = bool(meta_cfg.get("stripExisting"))
    supports_subs = container in SUBTITLE_CONTAINERS
    active_subs = subtitle_files if supports_subs else []
    embed_cover = bool(thumbnail_file and video_file is not None and container in COVER_ART_CONTAINERS)

    cmd: List[str] = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"]
    maps: List[str] = []
    meta: List[str] = []
    extra_codec: List[str] = []
    idx = 0

    if video_file is not None:
        cmd.extend(["-i", str(video_file)])
        maps.extend(["-map", f"{idx}:v:0?"])
        if video_language:
            meta.extend(["-metadata:s:v:0", f"language={video_language}"])
        if "videoTitle" in meta_cfg and meta_cfg["videoTitle"] is not None:
            meta.extend(["-metadata:s:v:0", f"title={meta_cfg['videoTitle']}"])
        elif strip_existing:
            meta.extend(["-metadata:s:v:0", "title="])
        if keep_video_audio or not audio_files:
            maps.extend(["-map", f"{idx}:a?"])
            if video_audio_language and not audio_files:
                meta.extend(["-metadata:s:a:0", f"language={video_audio_language}"])
            if video_audio_title is not None and not audio_files:
                meta.extend(["-metadata:s:a:0", f"title={video_audio_title}"])
            elif strip_existing and not audio_files:
                meta.extend(["-metadata:s:a:0", "title="])
        idx += 1

    audio_out_idx = 0
    for af, info in audio_files:
        cmd.extend(["-i", str(af)])
        maps.extend(["-map", f"{idx}:a:0"])
        if info.get("language"):
            meta.extend([f"-metadata:s:a:{audio_out_idx}", f"language={info['language']}"])
        title_val = info.get("title") if info.get("title") is not None else info.get("name")
        if title_val:
            meta.extend([f"-metadata:s:a:{audio_out_idx}", f"title={title_val}"])
        elif strip_existing:
            meta.extend([f"-metadata:s:a:{audio_out_idx}", "title="])
        audio_out_idx += 1
        idx += 1

    sub_out_idx = 0
    for sf, info in active_subs:
        cmd.extend(["-i", str(sf)])
        maps.extend(["-map", f"{idx}:s:0"])
        if info.get("language"):
            meta.extend([f"-metadata:s:s:{sub_out_idx}", f"language={info['language']}"])
        title_val = info.get("title") if info.get("title") is not None else info.get("name")
        if title_val:
            meta.extend([f"-metadata:s:s:{sub_out_idx}", f"title={title_val}"])
        elif strip_existing:
            meta.extend([f"-metadata:s:s:{sub_out_idx}", "title="])
        sub_out_idx += 1
        idx += 1

    if embed_cover and container in ("mp4", "mov"):
        cmd.extend(["-i", str(thumbnail_file)])
        maps.extend(["-map", f"{idx}:v:0"])
        extra_codec.extend(["-c:v:1", "mjpeg", "-disposition:v:1", "attached_pic"])
        idx += 1

    if strip_existing:
        cmd.extend(["-map_metadata", "-1"])

    cmd.extend(maps)

    if transcode_fallback:
        if container == "webm":
            cmd.extend(["-c:v:0", "libvpx-vp9", "-crf", "32", "-b:v:0", "0", "-c:a", "libopus"])
        elif container == "avi":
            cmd.extend(["-c:v:0", "mpeg4", "-q:v", "4", "-c:a", "aac"])
        else:
            cmd.extend(["-c:v:0", "libx264", "-crf", "21", "-c:a", "aac"])
    else:
        cmd.extend(["-c:v:0", "copy", "-c:a", "copy"])

    cmd.extend(extra_codec)

    if active_subs:
        sub_codec = "mov_text" if container in ("mp4", "mov") else ("webvtt" if container == "webm" else "srt")
        cmd.extend(["-c:s", sub_codec])

    if embed_cover and container == "mkv":
        cmd.extend([
            "-attach", str(thumbnail_file),
            "-metadata:s:t", "mimetype=image/jpeg",
            "-metadata:s:t", "filename=cover.jpg",
        ])

    if meta_cfg.get("title") is not None:
        meta.extend(["-metadata", f"title={meta_cfg['title']}"])
    src_url = str(meta_cfg.get("sourceUrl") or "").strip() if meta_cfg.get("embedSourceUrl") else ""
    custom_comment = str(meta_cfg.get("comment") or "").strip()
    if src_url:
        meta.extend(["-metadata", f"purl={src_url}"])
    comment_parts = []
    if src_url:
        comment_parts.append(f"Source: {src_url}")
    if custom_comment:
        comment_parts.append(custom_comment)
    if comment_parts:
        meta.extend(["-metadata", f"comment={' | '.join(comment_parts)}"])

    cmd.extend(meta)
    if container in ("mp4", "mov"):
        cmd.extend(["-movflags", "+faststart"])
    cmd.append(str(out_file))
    return cmd


# ---------------------------------------------------------------------------
# Companion application & loopback HTTP server (spec §8)
# ---------------------------------------------------------------------------

def default_output_dir() -> Path:
    env = os.environ.get("STREAMCATCH_OUTPUT_DIR")
    if env:
        return Path(env).expanduser()
    return Path.home() / "Downloads" / "StreamCatch"


def validate_job_payload(payload: Any) -> Optional[str]:
    if not isinstance(payload, dict):
        return "job payload must be a JSON object"
    audio = payload.get("audio") or []
    subs = payload.get("subtitles") or []
    video = payload.get("video")
    if (
        payload.get("drm")
        or (isinstance(video, dict) and video.get("drm"))
        or any(isinstance(t, dict) and t.get("drm") for t in audio)
        or any(isinstance(t, dict) and t.get("drm") for t in subs)
    ):
        return "DRM-protected streams cannot be downloaded"
    container = payload.get("container", "mkv")
    if container not in CONTAINERS:
        return f"unsupported container: {container} (expected one of: {', '.join(CONTAINERS)})"
    if not video and not audio and not subs:
        return "select at least one video, audio, or subtitle track"
    filename = str(payload.get("filename") or "").strip()
    if not filename or ".." in filename or "/" in filename or "\\" in filename:
        return "invalid filename: must not be empty or contain path separators"
    if "connections" in payload and payload["connections"] is not None:
        raw_c = payload["connections"]
        if isinstance(raw_c, str) and raw_c.strip().lower() == "auto":
            pass
        else:
            try:
                c = int(raw_c)
                if c < 1 or c > 128:
                    return "connections must be 'auto' or an integer between 1 and 128"
            except (TypeError, ValueError):
                return "connections must be 'auto' or an integer between 1 and 128"
    return None


def _normalize_url(url: str) -> str:
    if not url:
        return ""
    try:
        parts = urllib.parse.urlsplit(str(url).strip())
        return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))
    except Exception:
        return str(url).strip()


class CompanionApp:
    def __init__(
        self,
        output_dir: Optional[Path] = None,
        max_concurrent_jobs: int = 3,
        max_connections_per_job: int = 8,
        max_connections_per_host: int = 6,
    ):
        self.output_dir = Path(output_dir or default_output_dir())
        self.settings = {
            "outputDir": str(self.output_dir),
            "maxConcurrentJobs": max_concurrent_jobs,
            "maxConnectionsPerJob": _parse_conn_setting(max_connections_per_job, 8),
            "maxConnectionsPerHost": _parse_conn_setting(max_connections_per_host, 8),
            "hostLimits": {},
        }
        self.downloader = MultiHostDownloader(
            max_connections_per_job=self.settings["maxConnectionsPerJob"],
            max_connections_per_host=self.settings["maxConnectionsPerHost"],
        )
        self.ffmpeg = shutil.which("ffmpeg")
        self.ffprobe = shutil.which("ffprobe")
        self.ytdlp = shutil.which("yt-dlp")
        self._lock = threading.Lock()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._job_payloads: Dict[str, Dict[str, Any]] = {}
        self._job_user_edited: Dict[str, set] = {}
        self._cancel_events: Dict[str, threading.Event] = {}
        self._pause_events: Dict[str, threading.Event] = {}
        self._stop_events: Dict[str, threading.Event] = {}
        self._job_ctrls: Dict[str, AdaptiveConcurrencyController] = {}
        self._procs: Dict[str, subprocess.Popen] = {}
        self._job_gate = DynamicPermitGate(max(1, min(8, int(max_concurrent_jobs))))
        self._executor = concurrent.futures.ThreadPoolExecutor(max_workers=8)

    def status(self) -> Dict[str, Any]:
        with self._lock:
            active = sum(1 for j in self._jobs.values() if j["state"] in ("queued", "probing", "downloading", "recording", "muxing"))
        return {
            "ok": True,
            "version": VERSION,
            "protocolVersion": PROTOCOL_VERSION,
            "pid": os.getpid(),
            "scriptPath": str(Path(__file__).resolve()),
            "platform": platform.system().lower(),
            "ffmpeg": bool(self.ffmpeg),
            "ffprobe": bool(self.ffprobe),
            "ytdlp": bool(self.ytdlp),
            "outputDir": str(self.output_dir),
            "settings": {**self.settings, "hostLimits": dict(self.downloader.host_limits)},
            "hosts": self.downloader.get_host_states(),
            "activeJobs": active,
        }

    def _probe_first_sample(
        self,
        stream_type: str,
        parsed: Dict[str, Any],
        url: str,
        headers: Optional[Dict[str, str]],
    ) -> Optional[Dict[str, Any]]:
        if not self.ffprobe:
            return None
        tmp_dir = self.output_dir / ".streamcatch-tmp" / f"probe_{uuid.uuid4().hex[:8]}"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        try:
            sample_path = tmp_dir / "sample.bin"
            if stream_type == "hls":
                media_parsed = parsed
                if parsed.get("kind") == "master" and parsed.get("variants"):
                    v_url = parsed["variants"][0]["url"]
                    raw_m, _ = self.downloader.fetch_bytes(v_url, headers=headers)
                    media_parsed = parse_hls_manifest(raw_m.decode("utf-8", errors="replace"), v_url)
                segs = media_parsed.get("segments") or []
                if not segs:
                    return None
                init_b = b""
                if media_parsed.get("initUrl"):
                    init_b, _ = self.downloader.fetch_bytes(media_parsed["initUrl"], headers=headers)
                seg0 = segs[0]
                raw0, _ = self.downloader.fetch_bytes(seg0["url"], headers=headers)
                key_info = seg0.get("key")
                if key_info and key_info.get("method") == "AES-128" and key_info.get("uri"):
                    kb, _ = self.downloader.fetch_bytes(key_info["uri"], headers=headers)
                    if len(kb) == 16:
                        raw0 = aes128_cbc_decrypt(raw0, kb, parse_hls_iv(key_info.get("iv"), seg0.get("sequence", 0)))
                sample_path.write_bytes(init_b + raw0)
                return probe_media_file(self.ffprobe, sample_path)
            if stream_type == "dash":
                variants = parsed.get("variants") or []
                if not variants:
                    return None
                v0 = variants[0]
                init_b = b""
                if v0.get("initUrl"):
                    init_b, _ = self.downloader.fetch_bytes(v0["initUrl"], headers=headers)
                segs = v0.get("segments") or []
                raw0 = b""
                if segs:
                    raw0, _ = self.downloader.fetch_bytes(segs[0]["url"], headers=headers)
                elif v0.get("url"):
                    raw0, _ = self.downloader.fetch_bytes(v0["url"], headers=headers, byte_range=(0, 262143))
                if not (init_b or raw0):
                    return None
                sample_path.write_bytes(init_b + raw0)
                return probe_media_file(self.ffprobe, sample_path)
            raw0, _ = self.downloader.fetch_bytes(url, headers=headers, byte_range=(0, 262143))
            if raw0:
                sample_path.write_bytes(raw0)
                return probe_media_file(self.ffprobe, sample_path)
            return None
        except Exception:
            return None
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def probe_url(self, url: str, headers: Optional[Dict[str, str]] = None, use_extractor: bool = False, probe_sample: bool = False) -> Dict[str, Any]:
        if use_extractor:
            return probe_with_ytdlp(url, ytdlp_bin=self.ytdlp)
        lower_url = url.lower().split("?", 1)[0]
        is_manifest_ext = lower_url.endswith(".m3u8") or lower_url.endswith(".mpd")
        if is_manifest_ext:
            raw, resp_hdrs = self.downloader.fetch_bytes(url, headers=headers)
        else:
            # Use a bounded first-block Range request so probing progressive streams never downloads the whole file.
            raw, resp_hdrs = self.downloader.fetch_bytes(url, headers=headers, byte_range=(0, 524287))

        ctype = resp_hdrs.get("content-type", "").lower()
        cr = resp_hdrs.get("content-range", "")
        total_size = 0
        m_cr = re.search(r"/(\d+)\s*$", cr)
        if m_cr:
            total_size = int(m_cr.group(1))
        elif resp_hdrs.get("content-length", "").isdigit():
            total_size = int(resp_hdrs["content-length"])

        is_hls = lower_url.endswith(".m3u8") or "mpegurl" in ctype or raw.lstrip().startswith(b"#EXTM3U")
        is_dash = lower_url.endswith(".mpd") or "dash+xml" in ctype or b"<MPD" in raw[:512]
        if (is_hls or is_dash) and not is_manifest_ext and total_size > len(raw):
            raw, resp_hdrs = self.downloader.fetch_bytes(url, headers=headers)

        if is_hls:
            parsed = parse_hls_manifest(raw.decode("utf-8", errors="replace"), url)
            out = {"ok": True, **parsed}
            if probe_sample and not parsed.get("drm"):
                mi = self._probe_first_sample("hls", parsed, url, headers)
                if mi:
                    out["mediaInfo"] = mi
            return out
        if is_dash:
            parsed = parse_dash_manifest(raw.decode("utf-8", errors="replace"), url)
            out = {"ok": True, **parsed}
            if probe_sample and not parsed.get("drm"):
                mi = self._probe_first_sample("dash", parsed, url, headers)
                if mi:
                    out["mediaInfo"] = mi
            return out
        out = {
            "ok": True,
            "streamType": "progressive",
            "drm": False,
            "drmReason": None,
            "sizeBytes": total_size or len(raw),
            "variants": [{"id": "prog_0", "type": "progressive", "url": url, "width": 0, "height": 0}],
            "audioTracks": [],
            "subtitleTracks": [],
        }
        if probe_sample and raw and self.ffprobe:
            tmp_dir = self.output_dir / ".streamcatch-tmp" / f"probe_{uuid.uuid4().hex[:8]}"
            tmp_dir.mkdir(parents=True, exist_ok=True)
            try:
                sample_path = tmp_dir / "sample.bin"
                sample_path.write_bytes(raw)
                mi = probe_media_file(self.ffprobe, sample_path)
                if mi:
                    out["mediaInfo"] = mi
                    if mi.get("durationSeconds"):
                        out["durationSeconds"] = mi["durationSeconds"]
            finally:
                shutil.rmtree(tmp_dir, ignore_errors=True)
        return out

    def _job_meta_view(self, payload: Dict[str, Any], state: str) -> Dict[str, Any]:
        meta_raw = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
        video_spec = payload.get("video") if isinstance(payload.get("video"), dict) else {}
        audio_specs = payload.get("audio") if isinstance(payload.get("audio"), list) else []
        sub_specs = payload.get("subtitles") if isinstance(payload.get("subtitles"), list) else []
        video_lang = str(payload.get("videoLanguage") or video_spec.get("language") or "")
        return {
            "metadataEditable": state in ("queued", "probing", "downloading", "paused", "recording"),
            "resolvedMeta": copy.deepcopy(payload.get("resolvedMeta")) if isinstance(payload.get("resolvedMeta"), dict) else None,
            "metadata": {
                "stripExisting": bool(meta_raw.get("stripExisting", True)),
                "title": str(meta_raw.get("title") or ""),
                "videoTitle": str(meta_raw.get("videoTitle") or ""),
                "sourceUrl": str(meta_raw.get("sourceUrl") or payload.get("sourceUrl") or ""),
                "embedSourceUrl": bool(meta_raw.get("embedSourceUrl", True)),
                "comment": str(meta_raw.get("comment") or ""),
            },
            "videoLanguage": video_lang,
            "videoAudioLanguage": str(payload.get("videoAudioLanguage") or ""),
            "videoAudioTitle": str(payload.get("videoAudioTitle") or ""),
            "audioTracks": [
                {
                    "index": idx,
                    "name": str(a.get("name") or f"Audio {idx + 1}"),
                    "language": str(a.get("language") or ""),
                    "title": str(a.get("title") or a.get("name") or ""),
                    "codec": str(a.get("codec") or ""),
                    "channels": str(a.get("channels") or ""),
                }
                for idx, a in enumerate(audio_specs) if isinstance(a, dict)
            ],
            "subtitleTracks": [
                {
                    "index": idx,
                    "name": str(s.get("name") or f"Subtitle {idx + 1}"),
                    "language": str(s.get("language") or ""),
                    "title": str(s.get("title") or s.get("name") or ""),
                    "format": str(s.get("format") or "vtt"),
                }
                for idx, s in enumerate(sub_specs) if isinstance(s, dict)
            ],
        }

    def list_jobs(self) -> List[Dict[str, Any]]:
        with self._lock:
            return sorted((dict(j) for j in self._jobs.values()), key=lambda x: x["createdAt"], reverse=True)

    def enqueue_job(self, payload: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], bool, Optional[str]]:
        video = payload.get("video") if isinstance(payload.get("video"), dict) else {}
        audio = payload.get("audio") if isinstance(payload.get("audio"), list) else []
        video_url = str(video.get("url") or "")
        source_url = str(
            payload.get("sourceUrl")
            or video_url
            or (audio[0].get("url") if audio and isinstance(audio[0], dict) else "")
            or ""
        )
        filename = str(payload["filename"]).strip()
        container = str(payload.get("container", "mkv")).strip().lower() or "mkv"
        allow_dup = bool(payload.get("allowDuplicate"))
        is_auto = bool(payload.get("auto"))

        incoming_urls = {u for u in (_normalize_url(source_url), _normalize_url(video_url)) if u}
        target_name = filename.lower()

        if not allow_dup and is_auto:
            target_file = self.output_dir / f"{filename}.{container}"
            try:
                if target_file.exists() and target_file.stat().st_size > 0:
                    return None, True, f"already exists on disk ({target_file.name})"
            except OSError:
                pass

        job_id = uuid.uuid4().hex[:12]
        now = time.time()
        req_conns = _parse_conn_setting(
            payload.get("connections") if payload.get("connections") is not None else self.settings["maxConnectionsPerJob"],
            self.settings["maxConnectionsPerJob"],
        )
        host_name = self.downloader._host_key(video_url or source_url)
        ctrl = AdaptiveConcurrencyController(
            requested=req_conns,
            hard_max=32,
            on_change=lambda snap: self._update_job(job_id, **snap),
        )
        snap = ctrl.snapshot()
        stored_payload = copy.deepcopy(payload)
        has_async_meta = isinstance(stored_payload.get("metadataQuery"), dict) and not isinstance(stored_payload.get("resolvedMeta"), dict)
        temp_file = f".streamcatch-{job_id}.part.{container}"
        meta_src_url = str((stored_payload.get("metadata") or {}).get("sourceUrl") or "")
        page_host = str(stored_payload.get("pageHost") or "").strip().lower()
        if not page_host and meta_src_url:
            page_host = self.downloader._host_key(meta_src_url)
        hoster_host = str(stored_payload.get("hosterHost") or "").strip().lower()
        if not hoster_host:
            ref_hdr = str((stored_payload.get("headers") or {}).get("Referer") or (stored_payload.get("headers") or {}).get("referer") or "")
            if ref_hdr:
                hoster_host = self.downloader._host_key(ref_hdr)
        favicon_url = str(stored_payload.get("faviconUrl") or "").strip()
        job = {
            "id": job_id,
            "sourceUrl": source_url,
            "videoUrl": video_url,
            "host": host_name,
            "pageHost": page_host,
            "hosterHost": hoster_host,
            "faviconUrl": favicon_url,
            "filename": filename,
            "container": container,
            "tempFile": temp_file,
            "metadataStatus": "resolving" if has_async_meta else "ready",
            "state": "queued",
            "bytesDownloaded": 0,
            "totalBytes": 0,
            "segmentsDone": 0,
            "segmentsTotal": 0,
            "segmentStates": [],
            "mediaInfo": None,
            "requestedConnections": snap["requestedConnections"],
            "effectiveConnections": snap["effectiveConnections"],
            "autoAdjusted": snap["autoAdjusted"],
            "adjustReason": snap["adjustReason"],
            "speedBps": 0,
            "speedHistory": [],
            "etaSeconds": None,
            "outputPath": None,
            "error": None,
            "createdAt": now,
            "updatedAt": now,
            **self._job_meta_view(stored_payload, "queued"),
        }
        cancel_ev = threading.Event()
        pause_ev = threading.Event()
        stop_ev = threading.Event()
        with self._lock:
            if not allow_dup:
                for existing in self._jobs.values():
                    st = existing.get("state")
                    is_active = st in ("queued", "probing", "downloading", "paused", "recording", "muxing")
                    is_done = st == "done"
                    if not (is_active or (is_auto and is_done)):
                        continue
                    ex_urls = {
                        u for u in (
                            _normalize_url(existing.get("sourceUrl") or ""),
                            _normalize_url(existing.get("videoUrl") or ""),
                        ) if u
                    }
                    ex_name = str(existing.get("filename") or "").strip().lower()
                    ex_cont = str(existing.get("container") or "mkv").strip().lower()
                    if (incoming_urls and (incoming_urls & ex_urls)) or (target_name and ex_name == target_name and ex_cont == container):
                        reason = "already active in download queue" if is_active else "already downloaded"
                        return dict(existing), True, reason
            self._jobs[job_id] = job
            self._job_payloads[job_id] = stored_payload
            self._job_user_edited[job_id] = set()
            self._cancel_events[job_id] = cancel_ev
            self._pause_events[job_id] = pause_ev
            self._stop_events[job_id] = stop_ev
            self._job_ctrls[job_id] = ctrl
        self._executor.submit(self._run_job, job_id, stored_payload, cancel_ev, pause_ev, stop_ev, ctrl)
        return dict(job), False, None

    def _recompute_job_metadata_locked(self, job_id: str) -> None:
        job = self._jobs.get(job_id)
        payload = self._job_payloads.get(job_id)
        if job is None or payload is None:
            return
        if job.get("state") not in ("queued", "probing", "downloading", "recording"):
            return
        edited = self._job_user_edited.get(job_id, set())
        resolved = payload.get("resolvedMeta") if isinstance(payload.get("resolvedMeta"), dict) else None
        spec = payload.get("templateSpec") if isinstance(payload.get("templateSpec"), dict) else None
        mi = job.get("mediaInfo") if isinstance(job.get("mediaInfo"), dict) else None
        if not resolved and not spec:
            return

        container = str(payload.get("container") or "mkv").strip().lower() or "mkv"
        base_fn = str(payload.get("filename") or "stream")
        meta_ctx: Dict[str, Any] = {
            **(resolved or {"name": base_fn, "showname": base_fn, "title": base_fn}),
            "domain": (spec or {}).get("domain") or job.get("host") or "",
            "container": container,
            "mediaInfo": mi or {},
        }
        is_show = meta_ctx.get("kind") == "show" or (
            meta_ctx.get("kind") != "movie"
            and meta_ctx.get("season") not in (None, "")
        )
        kind = "show" if is_show else "movie"
        branch = (spec.get(kind) if isinstance(spec, dict) and isinstance(spec.get(kind), dict) else None)
        has_real_meta = bool(
            resolved and (
                resolved.get("episodename")
                or resolved.get("showname")
                or resolved.get("name")
                or resolved.get("titles")
                or resolved.get("episodeTitles")
            )
        )

        dom_v_lang = str((spec or {}).get("defaultVideoLanguage") or "").strip().lower()
        dom_a_langs = [str(x).strip().lower() for x in ((spec or {}).get("defaultAudioLanguages") or []) if str(x).strip()]
        dom_s_langs = [str(x).strip().lower() for x in ((spec or {}).get("defaultSubtitleLanguages") or []) if str(x).strip()]
        pref_a_langs = [str(x).strip().lower() for x in ((spec or {}).get("preferredAudioLanguages") or []) if str(x).strip()]

        def clean_l(v: Any) -> str:
            s = str(v or "").strip().lower()
            return "" if (not s or s == "und") else s

        def loc_title(lang_c: str) -> str:
            lc = clean_l(lang_c)
            if is_show:
                ep = render_template_str(f"{{episodename:{lc}}}" if lc else "{episodename}", meta_ctx)
                if ep:
                    return ep
                return render_template_str((f"{{showname:{lc}}}" if lc else "{showname}") + " - S{season:00}E{episode:00}", meta_ctx)
            return render_template_str(f"{{name:{lc}}}" if lc else "{name}", meta_ctx)

        if "filename" not in edited:
            fn_tpl = (
                (spec or {}).get("domainFilenameTemplate")
                or (branch or {}).get("filename")
                or (spec or {}).get("globalFilenameTemplate")
                or (spec or {}).get("filenameTemplate")
            )
            if not fn_tpl and has_real_meta:
                if is_show and meta_ctx.get("season") not in (None, "") and meta_ctx.get("episode") not in (None, ""):
                    fn_tpl = "{show} - S{season:00}E{episode:00}.{ext}"
                else:
                    fn_tpl = "{name} ({year:0000}).{ext}"
            if fn_tpl:
                new_fn = render_template_str(fn_tpl, meta_ctx, for_filename=True)
                if new_fn:
                    payload["filename"] = new_fn
                    job["filename"] = new_fn

        if "videoLanguage" not in edited:
            v_lang = (
                clean_l(dom_v_lang)
                or clean_l((branch or {}).get("videoLanguage"))
                or clean_l(dom_a_langs[0] if dom_a_langs else "")
                or clean_l(payload.get("videoLanguage"))
            )
            if v_lang:
                payload["videoLanguage"] = v_lang

        cur_meta = dict(payload.get("metadata") or {})
        v_lang_eff = clean_l(payload.get("videoLanguage"))
        prim_lang = clean_l(dom_a_langs[0] if dom_a_langs else "") or v_lang_eff

        if "meta:title" not in edited:
            if (branch or {}).get("containerTitle"):
                ct = render_template_str(branch["containerTitle"], meta_ctx)
                if ct:
                    cur_meta["title"] = ct
            elif has_real_meta:
                if is_show:
                    sh = f"{{showname:{prim_lang}}}" if prim_lang else "{showname}"
                    ep = f"{{episodename:{prim_lang}}}" if prim_lang else "{episodename}"
                    ct = render_template_str(f"{sh} - S{{season:00}}E{{episode:00}} - {ep}", meta_ctx)
                else:
                    nm = f"{{name:{prim_lang}}}" if prim_lang else "{name}"
                    ct = render_template_str(f"{nm} ({{year:0000}})", meta_ctx)
                if ct:
                    cur_meta["title"] = ct

        if "meta:videoTitle" not in edited:
            if (branch or {}).get("videoTitle"):
                cur_meta["videoTitle"] = render_template_str(branch["videoTitle"], meta_ctx)
            elif has_real_meta and not cur_meta.get("videoTitle"):
                if is_show:
                    sh = f"{{showname:{v_lang_eff}}}" if v_lang_eff else "{showname}"
                    cur_meta["videoTitle"] = render_template_str(f"{sh} - S{{season:00}}E{{episode:00}}", meta_ctx)
                else:
                    cur_meta["videoTitle"] = loc_title(v_lang_eff)
        payload["metadata"] = cur_meta

        a_rules = list((branch or {}).get("audioRules") or [])
        audio_list = payload.get("audio") if isinstance(payload.get("audio"), list) else []
        if audio_list:
            for idx, tr in enumerate(audio_list):
                if not isinstance(tr, dict):
                    continue
                dom_l = clean_l(dom_a_langs[idx] if idx < len(dom_a_langs) else "")
                p_rule = a_rules[idx] if idx < len(a_rules) and isinstance(a_rules[idx], dict) else None
                p_l = clean_l(p_rule.get("language") if p_rule else "")
                m_l = clean_l(tr.get("language"))
                eff_l = clean_l(tr.get("language")) if f"audio:{idx}:language" in edited else (
                    dom_l or p_l or m_l or clean_l(pref_a_langs[idx] if idx < len(pref_a_langs) else "")
                )
                if f"audio:{idx}:language" not in edited and eff_l:
                    tr["language"] = eff_l
                if f"audio:{idx}:title" not in edited:
                    overrode = bool(dom_l and p_l and dom_l != p_l)
                    if p_rule and p_rule.get("title") and not overrode:
                        tr["title"] = render_template_str(p_rule["title"], meta_ctx)
                    elif has_real_meta:
                        tr["title"] = loc_title(eff_l)
        else:
            dom_l0 = clean_l(dom_a_langs[0] if dom_a_langs else "")
            p_rule0 = a_rules[0] if a_rules and isinstance(a_rules[0], dict) else None
            p_l0 = clean_l(p_rule0.get("language") if p_rule0 else "")
            if "videoAudioLanguage" not in edited:
                eff_l0 = dom_l0 or p_l0 or clean_l(pref_a_langs[0] if pref_a_langs else "") or v_lang_eff
                if eff_l0:
                    payload["videoAudioLanguage"] = eff_l0
            eff_l0 = clean_l(payload.get("videoAudioLanguage"))
            if "videoAudioTitle" not in edited:
                overrode = bool(dom_l0 and p_l0 and dom_l0 != p_l0)
                if p_rule0 and p_rule0.get("title") and not overrode:
                    payload["videoAudioTitle"] = render_template_str(p_rule0["title"], meta_ctx)
                elif has_real_meta:
                    payload["videoAudioTitle"] = loc_title(eff_l0)

        s_rules = list((branch or {}).get("subtitleRules") or [])
        sub_list = payload.get("subtitles") if isinstance(payload.get("subtitles"), list) else []
        for idx, tr in enumerate(sub_list):
            if not isinstance(tr, dict):
                continue
            dom_l = clean_l(dom_s_langs[idx] if idx < len(dom_s_langs) else "")
            p_rule = s_rules[idx] if idx < len(s_rules) and isinstance(s_rules[idx], dict) else None
            p_l = clean_l(p_rule.get("language") if p_rule else "")
            eff_l = clean_l(tr.get("language")) if f"sub:{idx}:language" in edited else (dom_l or p_l or clean_l(tr.get("language")))
            if f"sub:{idx}:language" not in edited and eff_l:
                tr["language"] = eff_l
            if f"sub:{idx}:title" not in edited:
                overrode = bool(dom_l and p_l and dom_l != p_l)
                if p_rule and p_rule.get("title") and not overrode:
                    tr["title"] = render_template_str(p_rule["title"], meta_ctx)
                elif has_real_meta and _is_generic_track_title(tr.get("title") or tr.get("name")):
                    tr["title"] = loc_title(eff_l)

        thumb = payload.get("thumbnail")
        if isinstance(thumb, dict) and thumb.get("mode") == "website" and not thumb.get("url") and resolved and resolved.get("posterUrl"):
            thumb["url"] = resolved["posterUrl"]

        job.update(self._job_meta_view(payload, job["state"]))
        job["metadataStatus"] = "edited" if edited else "ready"
        job["updatedAt"] = time.time()

    def update_job_metadata(self, job_id: str, updates: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], int, Optional[str]]:
        if not isinstance(updates, dict):
            return None, 400, "metadata update payload must be an object"
        with self._lock:
            job = self._jobs.get(job_id)
            payload = self._job_payloads.get(job_id)
            if job is None or payload is None:
                return None, 404, "unknown job"
            if job.get("state") not in ("queued", "probing", "downloading", "paused", "recording"):
                return None, 409, f"cannot edit metadata while job is {job.get('state')}"
            edited = self._job_user_edited.setdefault(job_id, set())

            if "filename" in updates and updates["filename"] is not None:
                fn = str(updates["filename"]).strip()
                if not fn or ".." in fn or "/" in fn or "\\" in fn:
                    return None, 400, "invalid filename"
                payload["filename"] = fn
                job["filename"] = fn
                edited.add("filename")

            if "container" in updates and updates["container"] is not None:
                cont = str(updates["container"]).strip().lower()
                if cont not in CONTAINERS:
                    return None, 400, f"unsupported container: {cont}"
                payload["container"] = cont
                job["container"] = cont
                job["tempFile"] = f".streamcatch-{job_id}.part.{cont}"
                edited.add("container")

            if "videoLanguage" in updates:
                payload["videoLanguage"] = str(updates["videoLanguage"] or "").strip()
                edited.add("videoLanguage")
            if "videoAudioLanguage" in updates:
                payload["videoAudioLanguage"] = str(updates["videoAudioLanguage"] or "").strip()
                edited.add("videoAudioLanguage")
            if "videoAudioTitle" in updates:
                payload["videoAudioTitle"] = str(updates["videoAudioTitle"] or "")
                edited.add("videoAudioTitle")

            if isinstance(updates.get("metadata"), dict):
                cur_meta = dict(payload.get("metadata") or {})
                for mk in ("title", "videoTitle", "sourceUrl", "comment"):
                    if mk in updates["metadata"] and updates["metadata"][mk] is not None:
                        cur_meta[mk] = str(updates["metadata"][mk])
                        edited.add(f"meta:{mk}")
                for bk in ("stripExisting", "embedSourceUrl"):
                    if bk in updates["metadata"] and updates["metadata"][bk] is not None:
                        cur_meta[bk] = bool(updates["metadata"][bk])
                payload["metadata"] = cur_meta

            if isinstance(updates.get("resolvedMeta"), dict):
                payload["resolvedMeta"] = copy.deepcopy(updates["resolvedMeta"])

            if isinstance(updates.get("audioTracks"), list) and isinstance(payload.get("audio"), list):
                for item in updates["audioTracks"]:
                    if not isinstance(item, dict):
                        continue
                    idx = item.get("index")
                    if isinstance(idx, int) and 0 <= idx < len(payload["audio"]) and isinstance(payload["audio"][idx], dict):
                        if "language" in item:
                            payload["audio"][idx]["language"] = str(item["language"] or "").strip()
                            edited.add(f"audio:{idx}:language")
                        if "title" in item:
                            payload["audio"][idx]["title"] = str(item["title"] or "")
                            edited.add(f"audio:{idx}:title")

            if isinstance(updates.get("subtitleTracks"), list) and isinstance(payload.get("subtitles"), list):
                for item in updates["subtitleTracks"]:
                    if not isinstance(item, dict):
                        continue
                    idx = item.get("index")
                    if isinstance(idx, int) and 0 <= idx < len(payload["subtitles"]) and isinstance(payload["subtitles"][idx], dict):
                        if "language" in item:
                            payload["subtitles"][idx]["language"] = str(item["language"] or "").strip()
                            edited.add(f"sub:{idx}:language")
                        if "title" in item:
                            payload["subtitles"][idx]["title"] = str(item["title"] or "")
                            edited.add(f"sub:{idx}:title")

            job.update(self._job_meta_view(payload, job["state"]))
            job["metadataStatus"] = "edited"
            job["updatedAt"] = time.time()
            return copy.deepcopy(job), 200, None

    def set_job_connections(self, job_id: str, value: Any) -> Optional[Dict[str, Any]]:
        with self._lock:
            ctrl = self._job_ctrls.get(job_id)
            if job_id not in self._jobs or ctrl is None:
                return None
        snap = ctrl.set_requested(value)
        self._update_job(job_id, **snap)
        with self._lock:
            return dict(self._jobs[job_id])

    def pause_job(self, job_id: str) -> Tuple[Optional[Dict[str, Any]], int, Optional[str]]:
        cancel_ev = None
        ctrl = None
        with self._lock:
            job = self._jobs.get(job_id)
            pev = self._pause_events.get(job_id)
            if job is None or pev is None:
                return None, 404, "unknown job"
            if job.get("state") not in ("queued", "probing", "downloading"):
                return None, 409, f"cannot pause job in state {job.get('state')}"
            pev.set()
            cancel_ev = self._cancel_events.get(job_id)
            ctrl = self._job_ctrls.get(job_id)
            job["state"] = "paused"
            job["speedBps"] = 0
            self._append_speed_sample_locked(job, 0)
            job["etaSeconds"] = None
            job["metadataEditable"] = True
            job["updatedAt"] = time.time()
            snap = copy.deepcopy(job)
        if ctrl is not None:
            ctrl.gate.wake_all()
        self._job_gate.wake_all()
        if cancel_ev is not None:
            self.downloader.abort_sockets_only(cancel_ev)
        return snap, 200, None

    def resume_job(self, job_id: str) -> Tuple[Optional[Dict[str, Any]], int, Optional[str]]:
        ctrl = None
        with self._lock:
            job = self._jobs.get(job_id)
            pev = self._pause_events.get(job_id)
            if job is None or pev is None:
                return None, 404, "unknown job"
            if job.get("state") != "paused":
                return None, 409, f"job is not paused (state is {job.get('state')})"
            pev.clear()
            ctrl = self._job_ctrls.get(job_id)
            job["state"] = "downloading"
            job["metadataEditable"] = True
            job["updatedAt"] = time.time()
            snap = copy.deepcopy(job)
        if ctrl is not None:
            ctrl.gate.wake_all()
        self._job_gate.wake_all()
        return snap, 200, None

    def stop_job(self, job_id: str) -> bool:
        """Stop an active live recording cleanly so captured segments are muxed to disk."""
        with self._lock:
            if job_id not in self._jobs:
                return False
            ev = self._stop_events.get(job_id)
            if ev:
                ev.set()
            return True

    def cancel_job(self, job_id: str) -> bool:
        ev = None
        proc = None
        ctrl = None
        with self._lock:
            if job_id not in self._jobs:
                return False
            ev = self._cancel_events.get(job_id)
            if ev:
                ev.set()
            pev = self._pause_events.get(job_id)
            if pev:
                pev.clear()
            sev = self._stop_events.get(job_id)
            if sev:
                sev.set()
            ctrl = self._job_ctrls.get(job_id)
            proc = self._procs.get(job_id)
            self._jobs[job_id]["state"] = "cancelled"
            self._jobs[job_id]["speedBps"] = 0
            self._jobs[job_id]["etaSeconds"] = None
            self._jobs[job_id]["updatedAt"] = time.time()
        if ctrl is not None:
            ctrl.gate.wake_all()
        self._job_gate.wake_all()
        if ev is not None:
            self.downloader.abort_event(ev)
        if proc and proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass
        return True

    def delete_job(self, job_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            if job["state"] in ("queued", "probing", "downloading", "paused", "recording", "muxing"):
                return False
            del self._jobs[job_id]
            self._job_payloads.pop(job_id, None)
            self._job_user_edited.pop(job_id, None)
            self._cancel_events.pop(job_id, None)
            self._pause_events.pop(job_id, None)
            self._stop_events.pop(job_id, None)
            self._job_ctrls.pop(job_id, None)
            return True

    @staticmethod
    def _append_speed_sample_locked(job: Dict[str, Any], bps: int, max_points: int = 60) -> None:
        hist = job.get("speedHistory")
        if not isinstance(hist, list):
            hist = []
            job["speedHistory"] = hist
        hist.append(max(0, int(bps)))
        if len(hist) > max_points:
            del hist[:-max_points]

    def _update_job(self, job_id: str, **fields: Any) -> None:
        speed_sample = fields.pop("speedSample", None)
        with self._lock:
            j = self._jobs.get(job_id)
            if j is not None:
                if j.get("state") == "cancelled":
                    return
                if j.get("state") == "paused" and fields.get("state") not in ("downloading", "cancelled", "failed", "done", "muxing"):
                    fields.pop("speedBps", None)
                    fields.pop("etaSeconds", None)
                    speed_sample = None
                    if fields.get("state") == "downloading":
                        fields.pop("state", None)
                if "state" in fields:
                    fields["metadataEditable"] = fields["state"] in ("queued", "probing", "downloading", "paused", "recording")
                j.update(fields)
                if speed_sample is not None:
                    self._append_speed_sample_locked(j, speed_sample)
                elif fields.get("state") == "done" and not j.get("speedHistory") and int(j.get("bytesDownloaded") or 0) > 0:
                    self._append_speed_sample_locked(j, max(1, int(j.get("speedBps") or j.get("bytesDownloaded") or 0)))
                j["updatedAt"] = time.time()

    def _record_live_hls(
        self,
        media_url: str,
        initial_parsed: Dict[str, Any],
        dest_stem: Path,
        headers: Dict[str, str],
        cancel_ev: threading.Event,
        stop_ev: threading.Event,
        progress_cb: Callable[[int, int, int, int], None],
        on_recording: Callable[[], None],
        max_duration: Optional[float] = None,
        on_segments: Optional[Callable[[List[Dict[str, Any]]], None]] = None,
    ) -> Path:
        on_recording()
        ext = ".mp4" if initial_parsed.get("initUrl") else ".ts"
        dest = dest_stem.with_suffix(ext)
        dest.parent.mkdir(parents=True, exist_ok=True)
        seen_keys: set = set()
        key_cache: Dict[str, bytes] = {}
        total_bytes = 0
        total_segs = 0
        captured_dur = 0.0
        parsed = initial_parsed

        with dest.open("wb") as out_f:
            if parsed.get("initUrl"):
                init_raw, _ = self.downloader.fetch_bytes(parsed["initUrl"], headers=headers, cancel_event=cancel_ev)
                out_f.write(init_raw)
                total_bytes += len(init_raw)

            while True:
                if cancel_ev.is_set():
                    raise CancelledError("download cancelled")
                if parsed["drm"]:
                    raise ValueError(f"DRM-protected streams cannot be downloaded ({parsed['drmReason']})")

                for seg in parsed.get("segments") or []:
                    if cancel_ev.is_set():
                        raise CancelledError("download cancelled")
                    seg_key = (seg.get("sequence"), seg["url"])
                    if seg_key in seen_keys:
                        continue
                    seen_keys.add(seg_key)
                    raw, _ = self.downloader.fetch_bytes(seg["url"], headers=headers, cancel_event=cancel_ev)
                    key_info = seg.get("key")
                    if key_info and key_info.get("method") == "AES-128" and key_info.get("uri"):
                        k_uri = key_info["uri"]
                        if k_uri not in key_cache:
                            k_raw, _ = self.downloader.fetch_bytes(k_uri, headers=headers, cancel_event=cancel_ev)
                            if len(k_raw) != 16:
                                raise ValueError(f"HLS AES-128 key at {k_uri} is {len(k_raw)} bytes (expected 16)")
                            key_cache[k_uri] = k_raw
                        raw = aes128_cbc_decrypt(raw, key_cache[k_uri], parse_hls_iv(key_info.get("iv"), seg.get("sequence", total_segs)))
                    out_f.write(raw)
                    out_f.flush()
                    total_bytes += len(raw)
                    total_segs += 1
                    captured_dur += float(seg.get("duration") or 0)
                    progress_cb(total_bytes, 0, total_segs, 0)
                    if max_duration and captured_dur >= max_duration:
                        return dest
                    if stop_ev.is_set():
                        return dest

                if not parsed.get("isLive") or stop_ev.is_set():
                    return dest

                wait_s = max(0.5, min(6.0, float(parsed.get("targetDuration") or 4.0) / 2.0))
                if stop_ev.wait(timeout=wait_s):
                    if cancel_ev.is_set():
                        raise CancelledError("download cancelled")
                    return dest
                if cancel_ev.is_set():
                    raise CancelledError("download cancelled")

                raw_pl, _ = self.downloader.fetch_bytes(media_url, headers=headers, cancel_event=cancel_ev)
                parsed = parse_hls_manifest(raw_pl.decode("utf-8", errors="replace"), media_url)

    def _record_live_dash(
        self,
        mpd_url: str,
        initial_parsed: Dict[str, Any],
        rep_id: Optional[str],
        dest_stem: Path,
        headers: Dict[str, str],
        cancel_ev: threading.Event,
        stop_ev: threading.Event,
        progress_cb: Callable[[int, int, int, int], None],
        on_recording: Callable[[], None],
        max_duration: Optional[float] = None,
        on_segments: Optional[Callable[[List[Dict[str, Any]]], None]] = None,
    ) -> Path:
        on_recording()
        dest = dest_stem.with_suffix(".mp4")
        dest.parent.mkdir(parents=True, exist_ok=True)
        seen_urls: set = set()
        total_bytes = 0
        total_segs = 0
        captured_dur = 0.0
        parsed = initial_parsed
        init_written = False

        with dest.open("wb") as out_f:
            while True:
                if cancel_ev.is_set():
                    raise CancelledError("download cancelled")
                if parsed["drm"]:
                    raise ValueError(f"DRM-protected streams cannot be downloaded ({parsed['drmReason']})")
                pool = parsed["variants"] + parsed["audioTracks"] + parsed["subtitleTracks"]
                chosen = next((r for r in pool if rep_id and r.get("id") == rep_id), None) or (parsed["variants"][0] if parsed["variants"] else None)
                if not chosen:
                    raise RuntimeError("DASH live manifest contains no downloadable representations")
                if not init_written and chosen.get("initUrl"):
                    init_raw, _ = self.downloader.fetch_bytes(chosen["initUrl"], headers=headers, cancel_event=cancel_ev)
                    out_f.write(init_raw)
                    total_bytes += len(init_raw)
                    init_written = True
                for seg in chosen.get("segments") or []:
                    if cancel_ev.is_set():
                        raise CancelledError("download cancelled")
                    if seg["url"] in seen_urls:
                        continue
                    seen_urls.add(seg["url"])
                    raw, _ = self.downloader.fetch_bytes(seg["url"], headers=headers, cancel_event=cancel_ev)
                    out_f.write(raw)
                    out_f.flush()
                    total_bytes += len(raw)
                    total_segs += 1
                    captured_dur += float(seg.get("duration") or 0)
                    progress_cb(total_bytes, 0, total_segs, 0)
                    if (max_duration and captured_dur >= max_duration) or stop_ev.is_set():
                        return dest
                if not parsed.get("isLive") or stop_ev.is_set():
                    return dest
                wait_s = max(0.5, min(6.0, float(parsed.get("refreshSeconds") or 2.0)))
                if stop_ev.wait(timeout=wait_s):
                    if cancel_ev.is_set():
                        raise CancelledError("download cancelled")
                    return dest
                if cancel_ev.is_set():
                    raise CancelledError("download cancelled")
                raw_mpd, _ = self.downloader.fetch_bytes(mpd_url, headers=headers, cancel_event=cancel_ev)
                parsed = parse_dash_manifest(raw_mpd.decode("utf-8", errors="replace"), mpd_url)

    def _download_track(
        self,
        track: Dict[str, Any],
        dest_stem: Path,
        default_headers: Dict[str, str],
        connections: Any,
        cancel_ev: threading.Event,
        pause_ev: Optional[threading.Event],
        stop_ev: threading.Event,
        progress_cb: Callable[[int, int, int, int], None],
        on_recording: Callable[[], None],
        max_duration: Optional[float] = None,
        on_segments: Optional[Callable[[List[Dict[str, Any]]], None]] = None,
        job_ctrl: Optional[AdaptiveConcurrencyController] = None,
        on_first_block: Optional[Callable[[Path], None]] = None,
    ) -> Path:
        t_headers = {**default_headers, **(track.get("headers") or {})}
        t_type = (track.get("type") or "progressive").lower()
        url = track.get("url", "")

        if t_type == "hls" or url.lower().split("?", 1)[0].endswith(".m3u8"):
            raw, _ = self.downloader.fetch_bytes(url, headers=t_headers, cancel_event=cancel_ev)
            parsed = parse_hls_manifest(raw.decode("utf-8", errors="replace"), url)
            if parsed["drm"]:
                raise ValueError(f"DRM-protected streams cannot be downloaded ({parsed['drmReason']})")
            media_url = url
            if parsed["kind"] == "master" and parsed["variants"]:
                best = parsed["variants"][0]
                media_url = best["url"]
                raw, _ = self.downloader.fetch_bytes(media_url, headers=t_headers, cancel_event=cancel_ev)
                parsed = parse_hls_manifest(raw.decode("utf-8", errors="replace"), media_url)
                if parsed["drm"]:
                    raise ValueError(f"DRM-protected streams cannot be downloaded ({parsed['drmReason']})")
            if parsed.get("isLive"):
                return self._record_live_hls(
                    media_url, parsed, dest_stem, t_headers, cancel_ev, stop_ev, progress_cb, on_recording, max_duration
                )
            first_seg_url = parsed["segments"][0]["url"].lower().split("?", 1)[0] if parsed["segments"] else ""
            if first_seg_url.endswith(".vtt") or track.get("format") == "vtt":
                dest = dest_stem.with_suffix(".vtt")
                self.downloader.download_segments(
                    parsed["segments"],
                    dest,
                    init_url=None,
                    headers=t_headers,
                    connections=connections,
                    cancel_event=cancel_ev,
                    pause_event=pause_ev,
                    on_progress=progress_cb,
                    job_ctrl=job_ctrl,
                )
                text = dest.read_text(encoding="utf-8", errors="replace")
                parts = re.split(r"(?m)^WEBVTT[^\n]*\n+", text)
                cleaned = "WEBVTT\n\n" + "\n\n".join(p.strip() for p in parts if p.strip()) + "\n"
                dest.write_text(cleaned, encoding="utf-8")
                return dest
            ext = ".mp4" if parsed.get("initUrl") else ".ts"
            dest = dest_stem.with_suffix(ext)
            return self.downloader.download_segments(
                parsed["segments"],
                dest,
                init_url=parsed.get("initUrl"),
                headers=t_headers,
                connections=connections,
                cancel_event=cancel_ev,
                pause_event=pause_ev,
                on_progress=progress_cb,
                on_segments=on_segments,
                job_ctrl=job_ctrl,
                on_first_block=on_first_block,
            )

        if (t_type == "dash" or url.lower().split("?", 1)[0].endswith(".mpd")) and not track.get("segments"):
            raw, _ = self.downloader.fetch_bytes(url, headers=t_headers, cancel_event=cancel_ev)
            parsed = parse_dash_manifest(raw.decode("utf-8", errors="replace"), url)
            if parsed["drm"]:
                raise ValueError(f"DRM-protected streams cannot be downloaded ({parsed['drmReason']})")
            rep_id = track.get("representationId") or track.get("id")
            if parsed.get("isLive"):
                return self._record_live_dash(
                    url, parsed, rep_id, dest_stem, t_headers, cancel_ev, stop_ev, progress_cb, on_recording, max_duration
                )
            pool = parsed["variants"] + parsed["audioTracks"] + parsed["subtitleTracks"]
            chosen = next((r for r in pool if rep_id and r.get("id") == rep_id), None) or (parsed["variants"][0] if parsed["variants"] else None)
            if not chosen:
                raise RuntimeError("DASH manifest contains no downloadable representations")
            if chosen.get("segments"):
                dest = dest_stem.with_suffix(".mp4")
                return self.downloader.download_segments(
                    chosen["segments"],
                    dest,
                    init_url=chosen.get("initUrl"),
                    headers=t_headers,
                    connections=connections,
                    cancel_event=cancel_ev,
                    pause_event=pause_ev,
                    on_progress=progress_cb,
                    on_segments=on_segments,
                    job_ctrl=job_ctrl,
                    on_first_block=on_first_block,
                )
            ext = Path(urllib.parse.urlsplit(chosen["url"]).path).suffix or ".mp4"
            return self.downloader.download_progressive(
                chosen["url"],
                dest_stem.with_suffix(ext),
                headers=t_headers,
                connections=connections,
                cancel_event=cancel_ev,
                pause_event=pause_ev,
                on_progress=progress_cb,
                on_segments=on_segments,
                job_ctrl=job_ctrl,
                on_first_block=on_first_block,
            )

        if track.get("segments"):
            dest = dest_stem.with_suffix(".mp4")
            return self.downloader.download_segments(
                track["segments"],
                dest,
                init_url=track.get("initUrl"),
                headers=t_headers,
                connections=connections,
                cancel_event=cancel_ev,
                pause_event=pause_ev,
                on_progress=progress_cb,
                on_segments=on_segments,
                job_ctrl=job_ctrl,
                on_first_block=on_first_block,
            )

        ext = Path(urllib.parse.urlsplit(url).path).suffix or (".vtt" if track.get("format") == "vtt" else ".bin")
        dest = dest_stem.with_suffix(ext)
        return self.downloader.download_progressive(
            url,
            dest,
            headers=t_headers,
            connections=connections,
            cancel_event=cancel_ev,
            pause_event=pause_ev,
            on_progress=progress_cb,
            on_segments=on_segments,
            job_ctrl=job_ctrl,
            on_first_block=on_first_block,
        )

    def _prepare_thumbnail(
        self,
        thumb_cfg: Any,
        video_file: Optional[Path],
        staging: Path,
        headers: Dict[str, str],
        cancel_ev: threading.Event,
    ) -> Optional[Path]:
        if not isinstance(thumb_cfg, dict):
            return None
        mode = str(thumb_cfg.get("mode") or "none").strip().lower()
        if mode not in ("website", "generate"):
            return None
        cover_path = staging / "cover.jpg"

        if mode == "website":
            url = str(thumb_cfg.get("url") or "").strip()
            if url:
                try:
                    raw, _ = self.downloader.fetch_bytes(url, headers=headers, cancel_event=cancel_ev)
                    if raw:
                        if raw[:3] == b"\xff\xd8\xff":
                            cover_path.write_bytes(raw)
                            return cover_path
                        raw_path = staging / "raw_thumb"
                        raw_path.write_bytes(raw)
                        if self.ffmpeg:
                            res = subprocess.run(
                                [self.ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", str(raw_path), "-frames:v", "1", "-q:v", "2", str(cover_path)],
                                stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE,
                            )
                            if res.returncode == 0 and cover_path.exists() and cover_path.stat().st_size > 0:
                                return cover_path
                except CancelledError:
                    raise
                except Exception:
                    pass
            if not thumb_cfg.get("fallbackGenerate", True):
                return None
            mode = "generate"

        if mode == "generate" and video_file is not None and self.ffmpeg:
            ts = max(0.0, float(thumb_cfg.get("timestampSeconds") or 5.0))
            for seek in (ts, 0.0):
                res = subprocess.run(
                    [
                        self.ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
                        "-ss", f"{seek:.2f}", "-i", str(video_file),
                        "-vframes", "1", "-q:v", "2", str(cover_path),
                    ],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                )
                if res.returncode == 0 and cover_path.exists() and cover_path.stat().st_size > 0:
                    return cover_path
        return None

    def _run_job(
        self,
        job_id: str,
        payload: Dict[str, Any],
        cancel_ev: threading.Event,
        pause_ev: threading.Event,
        stop_ev: threading.Event,
        ctrl: AdaptiveConcurrencyController,
    ) -> None:
        gate_acquired = False
        try:
            while pause_ev.is_set():
                if cancel_ev.is_set():
                    raise CancelledError("download cancelled")
                time.sleep(0.08)
            self._job_gate.acquire(cancel_ev)
            gate_acquired = True
        except CancelledError:
            self._update_job(job_id, state="cancelled")
            return
        staging = self.output_dir / ".streamcatch-tmp" / job_id
        staging.mkdir(parents=True, exist_ok=True)
        started = time.time()
        default_headers = payload.get("headers") or {}
        connections = ctrl.requested
        container = payload.get("container", "mkv")
        max_duration = float(payload["maxDurationSeconds"]) if payload.get("maxDurationSeconds") else None

        def mark_recording() -> None:
            self._update_job(job_id, state="recording")

        track_progress: Dict[str, Tuple[int, int, int, int]] = {}
        prog_lock = threading.Lock()
        sample_state = {"ts": started, "bytes": 0, "has_sample": False}

        def make_cb(key: str) -> Callable[[int, int, int, int], None]:
            def cb(done_b: int, tot_b: int, done_s: int, tot_s: int) -> None:
                if cancel_ev.is_set():
                    return
                now_ts = time.time()
                sample_to_record: Optional[int] = None
                with prog_lock:
                    track_progress[key] = (done_b, tot_b, done_s, tot_s)
                    sum_b = sum(v[0] for v in track_progress.values())
                    sum_tot = sum(v[1] for v in track_progress.values())
                    sum_ds = sum(v[2] for v in track_progress.values())
                    sum_ts = sum(v[3] for v in track_progress.values())
                    dt_win = now_ts - sample_state["ts"]
                    db_win = max(0, sum_b - sample_state["bytes"])
                    elapsed = max(0.05, now_ts - started)
                    if dt_win > 3.0 and db_win > 0:
                        # After a pause/idle gap, avoid diluting resumed speed by the paused duration
                        sample_state["ts"] = now_ts - 0.5
                        dt_win = 0.5
                    if dt_win >= 0.4 and db_win > 0:
                        inst_speed = int(db_win / dt_win)
                    else:
                        inst_speed = int(sum_b / elapsed) if sum_b > 0 else 0
                    if (not sample_state["has_sample"] and sum_b > 0) or dt_win >= 0.8:
                        sample_state["ts"] = now_ts
                        sample_state["bytes"] = sum_b
                        sample_state["has_sample"] = True
                        sample_to_record = inst_speed
                avg_speed = int(sum_b / max(0.05, now_ts - started)) if sum_b > 0 else 0
                speed = inst_speed or avg_speed
                eta = int((sum_tot - sum_b) / speed) if (sum_tot > sum_b and speed > 0) else None
                upd: Dict[str, Any] = {
                    "bytesDownloaded": sum_b,
                    "totalBytes": sum_tot,
                    "segmentsDone": sum_ds,
                    "segmentsTotal": sum_ts,
                    "speedBps": speed,
                    "etaSeconds": eta,
                }
                if sample_to_record is not None:
                    upd["speedSample"] = sample_to_record
                self._update_job(job_id, **upd)
            return cb

        try:
            if cancel_ev.is_set():
                raise CancelledError("download cancelled")
            self._update_job(job_id, state="downloading")
            video_spec = payload.get("video")
            audio_specs = payload.get("audio") or []
            sub_specs = payload.get("subtitles") or []

            # Run online/local metadata lookup in parallel while segments download to temp staging
            meta_thread: Optional[threading.Thread] = None
            meta_query = payload.get("metadataQuery")
            if isinstance(meta_query, dict) and not isinstance(payload.get("resolvedMeta"), dict):
                def _resolve_meta_bg() -> None:
                    try:
                        res = lookup_media_metadata(meta_query)
                        if isinstance(res, dict) and res.get("ok"):
                            with self._lock:
                                pl = self._job_payloads.get(job_id)
                                if pl is not None and not cancel_ev.is_set():
                                    pl["resolvedMeta"] = res
                                    self._recompute_job_metadata_locked(job_id)
                    except Exception:
                        with self._lock:
                            j_ref = self._jobs.get(job_id)
                            if j_ref is not None and j_ref.get("metadataStatus") == "resolving":
                                j_ref["metadataStatus"] = "ready"
                meta_thread = threading.Thread(target=_resolve_meta_bg, daemon=True)
                meta_thread.start()

            # Download video, audio and subtitle tracks concurrently (across multiple hosts!)
            tasks: List[Tuple[str, Dict[str, Any], Path]] = []
            if video_spec:
                tasks.append(("video", video_spec, staging / "video"))
            for i, a in enumerate(audio_specs):
                tasks.append((f"audio_{i}", a, staging / f"audio_{i}"))
            for i, s in enumerate(sub_specs):
                tasks.append((f"sub_{i}", s, staging / f"sub_{i}"))

            results: Dict[str, Path] = {}
            primary_key = "video" if video_spec else (tasks[0][0] if tasks else None)
            def on_primary_segments(states: List[Dict[str, Any]]) -> None:
                if cancel_ev.is_set():
                    return
                self._update_job(job_id, segmentStates=states)

            def on_primary_first_block(sample_path: Path) -> None:
                if cancel_ev.is_set():
                    return
                mi = probe_media_file(self.ffprobe, sample_path)
                if mi:
                    with self._lock:
                        j_ref = self._jobs.get(job_id)
                        if j_ref is not None and j_ref.get("state") != "cancelled":
                            j_ref["mediaInfo"] = mi
                            j_ref["updatedAt"] = time.time()
                            self._recompute_job_metadata_locked(job_id)

            with concurrent.futures.ThreadPoolExecutor(max_workers=min(4, max(1, len(tasks)))) as track_pool:
                fut_map = {
                    track_pool.submit(
                        self._download_track,
                        spec,
                        stem,
                        default_headers,
                        connections,
                        cancel_ev,
                        pause_ev,
                        stop_ev,
                        make_cb(key),
                        mark_recording,
                        max_duration,
                        on_primary_segments if key == primary_key else None,
                        ctrl,
                        on_primary_first_block if key == primary_key else None,
                    ): key
                    for key, spec, stem in tasks
                }
                for fut in concurrent.futures.as_completed(fut_map):
                    key = fut_map[fut]
                    results[key] = fut.result()

            if cancel_ev.is_set():
                raise CancelledError("download cancelled")

            # Wait briefly for parallel metadata lookup to finish before locking metadata for muxing
            if meta_thread is not None and meta_thread.is_alive():
                wait_until = time.time() + 5.0
                while meta_thread.is_alive() and time.time() < wait_until and not cancel_ev.is_set():
                    meta_thread.join(timeout=0.1)

            if cancel_ev.is_set():
                raise CancelledError("download cancelled")

            # Atomically lock metadataEditable=False and snapshot any live edits made while downloading
            with self._lock:
                live_payload = copy.deepcopy(self._job_payloads.get(job_id) or payload)
                j_ref = self._jobs.get(job_id)
                if j_ref is not None and j_ref.get("state") != "cancelled":
                    j_ref["state"] = "muxing"
                    j_ref["metadataEditable"] = False
                    j_ref["updatedAt"] = time.time()
            if not self.ffmpeg:
                raise RuntimeError("ffmpeg not found on PATH")

            container = str(live_payload.get("container") or container).strip().lower() or "mkv"
            self.output_dir.mkdir(parents=True, exist_ok=True)
            part_path = self.output_dir / f".streamcatch-{job_id}.part.{container}"

            live_audio_specs = live_payload.get("audio") if isinstance(live_payload.get("audio"), list) else audio_specs
            live_sub_specs = live_payload.get("subtitles") if isinstance(live_payload.get("subtitles"), list) else sub_specs
            video_file = results.get("video")
            audio_files = [(results[f"audio_{i}"], live_audio_specs[i]) for i in range(len(audio_specs))]
            sub_files = [(results[f"sub_{i}"], live_sub_specs[i]) for i in range(len(sub_specs))]

            thumb_cfg = live_payload.get("thumbnail") if isinstance(live_payload.get("thumbnail"), dict) else None
            thumb_file = self._prepare_thumbnail(thumb_cfg, video_file, staging, default_headers, cancel_ev) if thumb_cfg else None
            embed_thumb = thumb_file if (thumb_file and thumb_cfg.get("embed", True)) else None

            meta_cfg = live_payload.get("metadata") if isinstance(live_payload.get("metadata"), dict) else {}
            video_lang = live_payload.get("videoLanguage") or (video_spec.get("language") if isinstance(video_spec, dict) else None)

            def run_ffmpeg(transcode: bool) -> Tuple[int, str]:
                cmd = build_mux_command(
                    self.ffmpeg,
                    container=container,
                    out_file=part_path,
                    video_file=video_file,
                    audio_files=audio_files,
                    subtitle_files=sub_files,
                    keep_video_audio=bool(live_payload.get("keepVideoAudio")),
                    video_language=video_lang,
                    video_audio_language=live_payload.get("videoAudioLanguage"),
                    video_audio_title=live_payload.get("videoAudioTitle"),
                    metadata=meta_cfg,
                    thumbnail_file=embed_thumb,
                    transcode_fallback=transcode,
                )
                proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                with self._lock:
                    self._procs[job_id] = proc
                _, err_text = proc.communicate()
                with self._lock:
                    self._procs.pop(job_id, None)
                return proc.returncode, err_text

            rc, stderr = run_ffmpeg(False)
            if rc != 0 and not cancel_ev.is_set():
                part_path.unlink(missing_ok=True)
                rc, stderr = run_ffmpeg(True)

            if cancel_ev.is_set():
                part_path.unlink(missing_ok=True)
                raise CancelledError("download cancelled")
            if rc != 0:
                part_path.unlink(missing_ok=True)
                raise RuntimeError(f"ffmpeg failed ({rc}): {stderr.strip()}")

            # Atomically rename temporary output file to final resolved filename only after everything is done
            final_path = unique_output_path(self.output_dir, live_payload["filename"], container, bool(live_payload.get("overwrite")))
            os.replace(part_path, final_path)
            if thumb_file and thumb_file.exists():
                want_sidecar = bool(thumb_cfg.get("saveSidecar")) or not bool(thumb_cfg.get("embed", True)) or (container not in COVER_ART_CONTAINERS)
                if want_sidecar:
                    shutil.copyfile(thumb_file, final_path.with_suffix(".jpg"))
            self._update_job(job_id, state="done", outputPath=str(final_path), etaSeconds=0)
        except CancelledError:
            self._update_job(job_id, state="cancelled")
        except Exception as exc:
            self._update_job(job_id, state="failed", error=str(exc))
        finally:
            shutil.rmtree(staging, ignore_errors=True)
            if gate_acquired:
                self._job_gate.release()


class _ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def create_http_server(host: str, port: int, app: CompanionApp) -> _ThreadedServer:
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _send_json(self, status: int, body: Dict[str, Any]) -> None:
            raw = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            origin = self.headers.get("Origin")
            if origin and (origin.startswith("chrome-extension://") or origin.startswith("moz-extension://")):
                self.send_header("Access-Control-Allow-Origin", origin)
            self.end_headers()
            self.wfile.write(raw)

        def _authorized(self) -> bool:
            if self.headers.get(COMPANION_HEADER) != "1":
                self._send_json(403, {"error": f"missing {COMPANION_HEADER}: 1 header"})
                return False
            origin = self.headers.get("Origin")
            if origin and not (origin.startswith("chrome-extension://") or origin.startswith("moz-extension://")):
                self._send_json(403, {"error": "forbidden origin"})
                return False
            return True

        def _read_json(self) -> Optional[Dict[str, Any]]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            try:
                return json.loads(self.rfile.read(length).decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": "invalid JSON body"})
                return None

        def do_OPTIONS(self):
            # Never grant CORS preflight so web pages cannot probe or drive the companion.
            self._send_json(403, {"error": "CORS preflight rejected"})

        def do_GET(self):
            if not self._authorized():
                return
            path = urllib.parse.urlsplit(self.path).path
            if path == "/status":
                self._send_json(200, app.status())
            elif path == "/jobs":
                self._send_json(200, {
                    "jobs": app.list_jobs(),
                    "hosts": app.downloader.get_host_states(),
                    "settings": {**app.settings, "hostLimits": dict(app.downloader.host_limits)},
                })
            else:
                self._send_json(404, {"error": "not found"})

        def do_POST(self):
            if not self._authorized():
                return
            path = urllib.parse.urlsplit(self.path).path
            body = self._read_json()
            if body is None:
                return

            if path == "/probe":
                url = body.get("url")
                if not url:
                    self._send_json(400, {"error": "url is required"})
                    return
                try:
                    res = app.probe_url(
                        url,
                        headers=body.get("headers"),
                        use_extractor=bool(body.get("useExtractor")),
                        probe_sample=bool(body.get("probeSample")),
                    )
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(502, {"ok": False, "error": str(exc)})
                return

            if path == "/metadata/lookup":
                try:
                    res = lookup_media_metadata(body)
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            if path == "/jobs":
                err = validate_job_payload(body)
                if err:
                    self._send_json(400, {"error": err})
                    return
                job, deduplicated, reason = app.enqueue_job(body)
                if deduplicated:
                    self._send_json(200, {"job": job, "deduplicated": True, "reason": reason})
                else:
                    self._send_json(201, {"job": job, "deduplicated": False})
                return

            m_pause = re.match(r"^/jobs/([A-Za-z0-9_-]+)/pause$", path)
            if m_pause:
                updated, status_code, err_msg = app.pause_job(m_pause.group(1))
                if err_msg:
                    self._send_json(status_code, {"ok": False, "error": err_msg})
                else:
                    self._send_json(200, {"ok": True, "job": updated})
                return

            m_resume = re.match(r"^/jobs/([A-Za-z0-9_-]+)/resume$", path)
            if m_resume:
                updated, status_code, err_msg = app.resume_job(m_resume.group(1))
                if err_msg:
                    self._send_json(status_code, {"ok": False, "error": err_msg})
                else:
                    self._send_json(200, {"ok": True, "job": updated})
                return

            m_stop = re.match(r"^/jobs/([A-Za-z0-9_-]+)/stop$", path)
            if m_stop:
                if app.stop_job(m_stop.group(1)):
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(404, {"error": "unknown job"})
                return

            m_cancel = re.match(r"^/jobs/([A-Za-z0-9_-]+)/cancel$", path)
            if m_cancel:
                if app.cancel_job(m_cancel.group(1)):
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(404, {"error": "unknown job"})
                return

            m_conn = re.match(r"^/jobs/([A-Za-z0-9_-]+)/connections$", path)
            if m_conn:
                if "connections" not in body:
                    self._send_json(400, {"error": "connections is required ('auto' or 1..128)"})
                    return
                updated = app.set_job_connections(m_conn.group(1), body["connections"])
                if updated is None:
                    self._send_json(404, {"error": "unknown job"})
                else:
                    self._send_json(200, {"ok": True, "job": updated})
                return

            m_meta = re.match(r"^/jobs/([A-Za-z0-9_-]+)/metadata$", path)
            if m_meta:
                updated, status_code, err_msg = app.update_job_metadata(m_meta.group(1), body)
                if err_msg:
                    self._send_json(status_code, {"ok": False, "error": err_msg})
                else:
                    self._send_json(200, {"ok": True, "job": updated})
                return

            if path == "/settings":
                if "outputDir" in body and body["outputDir"]:
                    app.output_dir = Path(str(body["outputDir"])).expanduser()
                    app.settings["outputDir"] = str(app.output_dir)
                if "maxConcurrentJobs" in body:
                    mj = max(1, min(8, int(body["maxConcurrentJobs"])))
                    app.settings["maxConcurrentJobs"] = mj
                    app._job_gate.set_limit(mj)
                if "maxConnectionsPerJob" in body:
                    app.settings["maxConnectionsPerJob"] = _parse_conn_setting(body["maxConnectionsPerJob"], app.settings["maxConnectionsPerJob"])
                if "maxConnectionsPerHost" in body:
                    app.settings["maxConnectionsPerHost"] = _parse_conn_setting(body["maxConnectionsPerHost"], app.settings["maxConnectionsPerHost"])
                app.downloader.set_global_limits(
                    per_job=app.settings["maxConnectionsPerJob"],
                    per_host=app.settings["maxConnectionsPerHost"],
                )
                if isinstance(body.get("hostLimits"), dict):
                    for host_k, host_v in body["hostLimits"].items():
                        app.downloader.set_host_limit(host_k, host_v)
                app.settings["hostLimits"] = dict(app.downloader.host_limits)
                self._send_json(200, {
                    "ok": True,
                    "settings": dict(app.settings),
                    "hosts": app.downloader.get_host_states(),
                })
                return

            self._send_json(404, {"error": "not found"})

        def do_DELETE(self):
            if not self._authorized():
                return
            path = urllib.parse.urlsplit(self.path).path
            m_del = re.match(r"^/jobs/([A-Za-z0-9_-]+)$", path)
            if m_del:
                if app.delete_job(m_del.group(1)):
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(400, {"error": "job not found or still active"})
                return
            self._send_json(404, {"error": "not found"})

    return _ThreadedServer((host, port), Handler)


# ---------------------------------------------------------------------------
# WebExtension Native Messaging host & cross-platform installer (spec §8, §10)
# ---------------------------------------------------------------------------

def _companion_alive(port: int, timeout: float = 0.6) -> bool:
    req = urllib.request.Request(f"http://127.0.0.1:{port}/status", headers={COMPANION_HEADER: "1"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def ensure_companion_running(port: int = DEFAULT_PORT, output_dir: Optional[str] = None) -> Dict[str, Any]:
    if _companion_alive(port):
        return {"ok": True, "started": False, "port": port, "version": VERSION}
    cmd = [sys.executable, str(Path(__file__).resolve()), "serve", "--port", str(port)]
    if output_dir:
        cmd.extend(["--output-dir", str(output_dir)])
    popen_kwargs: Dict[str, Any] = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "close_fds": True,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        popen_kwargs["start_new_session"] = True
    subprocess.Popen(cmd, **popen_kwargs)
    deadline = time.time() + 4.0
    while time.time() < deadline:
        if _companion_alive(port, timeout=0.4):
            return {"ok": True, "started": True, "port": port, "version": VERSION}
        time.sleep(0.1)
    return {"ok": False, "error": f"companion did not respond on 127.0.0.1:{port}"}


def handle_native_messaging_stdio(stdin_buf=None, stdout_buf=None) -> int:
    in_b = stdin_buf or sys.stdin.buffer
    out_b = stdout_buf or sys.stdout.buffer

    def send(obj: Dict[str, Any]) -> None:
        raw = json.dumps(obj).encode("utf-8")
        out_b.write(struct.pack("<I", len(raw)))
        out_b.write(raw)
        out_b.flush()

    while True:
        hdr = in_b.read(4)
        if not hdr or len(hdr) < 4:
            return 0
        msg_len = struct.unpack("<I", hdr)[0]
        if msg_len == 0 or msg_len > 1024 * 1024:
            send({"ok": False, "error": "invalid native message length"})
            return 1
        body = in_b.read(msg_len)
        try:
            req = json.loads(body.decode("utf-8"))
        except Exception as exc:
            send({"ok": False, "error": f"invalid JSON: {exc}"})
            continue

        cmd = req.get("cmd")
        if cmd == "ping":
            send({"ok": True, "host": NATIVE_HOST_NAME, "version": VERSION})
        elif cmd == "ensure_running":
            port = int(req.get("port") or DEFAULT_PORT)
            send(ensure_companion_running(port=port, output_dir=req.get("outputDir")))
        else:
            send({"ok": False, "error": f"unknown native-host command: {cmd}"})


def _chromium_path_extension_id(unpacked_dir: Path) -> str:
    digest = hashlib.sha256(str(unpacked_dir.resolve()).encode("utf-8")).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in digest)


def _browser_specs(home: Path, plat: str) -> List[Dict[str, Any]]:
    if plat == "darwin":
        base = home / "Library" / "Application Support"
        return [
            {"id": "vivaldi", "name": "Vivaldi", "family": "chromium", "root": base / "Vivaldi", "nmDir": base / "Vivaldi" / "NativeMessagingHosts"},
            {"id": "chrome", "name": "Google Chrome", "family": "chromium", "root": base / "Google" / "Chrome", "nmDir": base / "Google" / "Chrome" / "NativeMessagingHosts"},
            {"id": "chromium", "name": "Chromium", "family": "chromium", "root": base / "Chromium", "nmDir": base / "Chromium" / "NativeMessagingHosts"},
            {"id": "brave", "name": "Brave", "family": "chromium", "root": base / "BraveSoftware" / "Brave-Browser", "nmDir": base / "BraveSoftware" / "Brave-Browser" / "NativeMessagingHosts"},
            {"id": "edge", "name": "Microsoft Edge", "family": "chromium", "root": base / "Microsoft Edge", "nmDir": base / "Microsoft Edge" / "NativeMessagingHosts"},
            {"id": "firefox", "name": "Firefox", "family": "firefox", "root": base / "Firefox", "nmDir": base / "Mozilla" / "NativeMessagingHosts"},
        ]
    if plat == "windows":
        local = Path(os.environ.get("LOCALAPPDATA") or (home / "AppData" / "Local"))
        roaming = Path(os.environ.get("APPDATA") or (home / "AppData" / "Roaming"))
        return [
            {"id": "vivaldi", "name": "Vivaldi", "family": "chromium", "root": local / "Vivaldi" / "User Data", "regKey": rf"Software\Vivaldi\NativeMessagingHosts\{NATIVE_HOST_NAME}"},
            {"id": "chrome", "name": "Google Chrome", "family": "chromium", "root": local / "Google" / "Chrome" / "User Data", "regKey": rf"Software\Google\Chrome\NativeMessagingHosts\{NATIVE_HOST_NAME}"},
            {"id": "chromium", "name": "Chromium", "family": "chromium", "root": local / "Chromium" / "User Data", "regKey": rf"Software\Chromium\NativeMessagingHosts\{NATIVE_HOST_NAME}"},
            {"id": "brave", "name": "Brave", "family": "chromium", "root": local / "BraveSoftware" / "Brave-Browser" / "User Data", "regKey": rf"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{NATIVE_HOST_NAME}"},
            {"id": "edge", "name": "Microsoft Edge", "family": "chromium", "root": local / "Microsoft" / "Edge" / "User Data", "regKey": rf"Software\Microsoft\Edge\NativeMessagingHosts\{NATIVE_HOST_NAME}"},
            {"id": "firefox", "name": "Firefox", "family": "firefox", "root": roaming / "Mozilla" / "Firefox", "regKey": rf"Software\Mozilla\NativeMessagingHosts\{NATIVE_HOST_NAME}"},
        ]
    cfg = home / ".config"
    return [
        {"id": "vivaldi", "name": "Vivaldi", "family": "chromium", "root": cfg / "vivaldi", "nmDir": cfg / "vivaldi" / "NativeMessagingHosts"},
        {"id": "vivaldi-snapshot", "name": "Vivaldi Snapshot", "family": "chromium", "root": cfg / "vivaldi-snapshot", "nmDir": cfg / "vivaldi-snapshot" / "NativeMessagingHosts"},
        {"id": "chrome", "name": "Google Chrome", "family": "chromium", "root": cfg / "google-chrome", "nmDir": cfg / "google-chrome" / "NativeMessagingHosts"},
        {"id": "chromium", "name": "Chromium", "family": "chromium", "root": cfg / "chromium", "nmDir": cfg / "chromium" / "NativeMessagingHosts"},
        {"id": "brave", "name": "Brave", "family": "chromium", "root": cfg / "BraveSoftware" / "Brave-Browser", "nmDir": cfg / "BraveSoftware" / "Brave-Browser" / "NativeMessagingHosts"},
        {"id": "edge", "name": "Microsoft Edge", "family": "chromium", "root": cfg / "microsoft-edge", "nmDir": cfg / "microsoft-edge" / "NativeMessagingHosts"},
        {"id": "firefox", "name": "Firefox", "family": "firefox", "root": home / ".mozilla" / "firefox", "nmDir": home / ".mozilla" / "native-messaging-hosts"},
    ]


def _chromium_browser_roots(home: Path, plat: str) -> List[Path]:
    return [s["root"] for s in _browser_specs(home, plat) if s["family"] == "chromium"]


def detect_installed_browsers(home_dir: Optional[Path] = None, force_platform: Optional[str] = None) -> List[Dict[str, Any]]:
    plat = (force_platform or platform.system()).lower()
    home = Path(home_dir or Path.home())
    out: List[Dict[str, Any]] = []
    for spec in _browser_specs(home, plat):
        out.append({
            "id": spec["id"],
            "name": spec["name"],
            "family": spec["family"],
            "detected": spec["root"].exists(),
            "configPath": str(spec["root"]),
        })
    return out


def discover_installed_extension_ids(home: Path, plat: str) -> List[str]:
    found: set = set()
    # Include deterministic unpacked ID for sibling dist/chromium if present
    repo_unpacked = Path(__file__).resolve().parent.parent / "dist" / "chromium"
    if repo_unpacked.is_dir():
        found.add(_chromium_path_extension_id(repo_unpacked))

    for browser_root in _chromium_browser_roots(home, plat):
        if not browser_root.is_dir():
            continue
        for pref_name in ("Preferences", "Secure Preferences"):
            for pref_path in browser_root.glob(f"*/{pref_name}"):
                try:
                    data = json.loads(pref_path.read_text(encoding="utf-8", errors="ignore"))
                    settings = data.get("extensions", {}).get("settings", {})
                    for ext_id, info in settings.items():
                        if not isinstance(info, dict):
                            continue
                        m_name = (info.get("manifest") or {}).get("name", "")
                        p_str = str(info.get("path") or "")
                        if m_name == "StreamCatch" or "streamcatch" in p_str.lower():
                            if re.fullmatch(r"[a-p]{32}", ext_id):
                                found.add(ext_id)
                except Exception:
                    continue
    return sorted(found)


def install_native_host(
    extension_ids: Optional[List[str]] = None,
    home_dir: Optional[Path] = None,
    force_platform: Optional[str] = None,
    browsers: Optional[List[str]] = None,
) -> Dict[str, Any]:
    plat = (force_platform or platform.system()).lower()
    home = Path(home_dir or Path.home())
    script_path = Path(__file__).resolve()
    selected_browsers = {b.strip().lower() for b in (browsers or []) if b and b.strip()} or None

    all_ids = set(discover_installed_extension_ids(home, plat))
    for eid in (extension_ids or []):
        eid = eid.strip().lower()
        if re.fullmatch(r"[a-p]{32}", eid):
            all_ids.add(eid)

    if plat == "windows":
        launcher_dir = Path(os.environ.get("LOCALAPPDATA") or (home / "AppData" / "Local")) / "StreamCatch"
        launcher_dir.mkdir(parents=True, exist_ok=True)
        launcher = launcher_dir / "streamcatch-host.bat"
        launcher.write_text(f'@echo off\r\n"{sys.executable}" "{script_path}" native-host %*\r\n', encoding="utf-8")
    else:
        launcher_dir = home / ".local" / "share" / "streamcatch"
        launcher_dir.mkdir(parents=True, exist_ok=True)
        launcher = launcher_dir / "streamcatch-host.sh"
        launcher.write_text(f'#!/usr/bin/env sh\nexec "{sys.executable}" "{script_path}" native-host "$@"\n', encoding="utf-8")
        launcher.chmod(0o755)

    chromium_manifest = {
        "name": NATIVE_HOST_NAME,
        "description": "StreamCatch local companion autostart host",
        "path": str(launcher),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{eid}/" for eid in sorted(all_ids)],
    }
    firefox_manifest = {
        "name": NATIVE_HOST_NAME,
        "description": "StreamCatch local companion autostart host",
        "path": str(launcher),
        "type": "stdio",
        "allowed_extensions": [GECKO_ID],
    }

    written: List[Path] = []
    wired_browsers: List[str] = []
    specs = _browser_specs(home, plat)

    if plat == "windows":
        need_chromium = any(s["family"] == "chromium" and (selected_browsers is None or s["id"] in selected_browsers) for s in specs)
        need_firefox = any(s["family"] == "firefox" and (selected_browsers is None or s["id"] in selected_browsers) for s in specs)
        c_path = launcher_dir / f"{NATIVE_HOST_NAME}.chromium.json"
        f_path = launcher_dir / f"{NATIVE_HOST_NAME}.firefox.json"
        if need_chromium:
            c_path.write_text(json.dumps(chromium_manifest, indent=2) + "\n", encoding="utf-8")
            written.append(c_path)
        if need_firefox:
            f_path.write_text(json.dumps(firefox_manifest, indent=2) + "\n", encoding="utf-8")
            written.append(f_path)
        try:
            import winreg  # type: ignore
            for spec in specs:
                if selected_browsers is not None and spec["id"] not in selected_browsers:
                    continue
                m_path = f_path if spec["family"] == "firefox" else c_path
                with winreg.CreateKey(winreg.HKEY_CURRENT_USER, spec["regKey"]) as k:
                    winreg.SetValueEx(k, "", 0, winreg.REG_SZ, str(m_path))
                wired_browsers.append(spec["id"])
        except Exception:
            for spec in specs:
                if selected_browsers is None or spec["id"] in selected_browsers:
                    wired_browsers.append(spec["id"])
    else:
        for spec in specs:
            if selected_browsers is not None:
                if spec["id"] not in selected_browsers:
                    continue
            else:
                if spec["family"] == "chromium" and not (
                    spec["root"].exists() or "vivaldi" in spec["id"] or spec["id"] == "chrome"
                ):
                    continue
            nm_dir = spec["nmDir"]
            nm_dir.mkdir(parents=True, exist_ok=True)
            target = nm_dir / f"{NATIVE_HOST_NAME}.json"
            manifest_obj = firefox_manifest if spec["family"] == "firefox" else chromium_manifest
            target.write_text(json.dumps(manifest_obj, indent=2) + "\n", encoding="utf-8")
            written.append(target)
            wired_browsers.append(spec["id"])

    return {
        "ok": True,
        "host": NATIVE_HOST_NAME,
        "launcher": str(launcher),
        "extensionIds": sorted(all_ids),
        "browsers": wired_browsers,
        "manifests": written,
    }


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="streamcatch", description="StreamCatch local companion")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_serve = sub.add_parser("serve", help="Start the loopback companion server")
    p_serve.add_argument("--port", type=int, default=int(os.environ.get("STREAMCATCH_PORT", DEFAULT_PORT)))
    p_serve.add_argument("--output-dir", type=Path, default=default_output_dir())

    sub.add_parser("native-host", help="Run as a WebExtension Native Messaging host (autostarts serve)")

    sub.add_parser("detect-browsers", help="Print detected installed browsers as JSON")

    p_inst = sub.add_parser("install-host", help="Register Native Messaging host for Vivaldi, Chrome, Edge, Brave and Firefox")
    p_inst.add_argument("--extension-id", action="append", default=[], help="Additional Chromium extension ID (32 chars a-p)")
    p_inst.add_argument("--browsers", default="", help="Comma-separated browser IDs to wire (e.g. vivaldi,firefox)")

    p_probe = sub.add_parser("probe", help="Probe a stream URL and print tracks as JSON")
    p_probe.add_argument("url")
    p_probe.add_argument("--extractor", action="store_true", help="Use installed yt-dlp binary")

    p_dl = sub.add_parser("download", help="Download a stream URL directly to MKV or MP4")
    p_dl.add_argument("--url", required=True)
    p_dl.add_argument("--container", choices=CONTAINERS, default="mkv")
    p_dl.add_argument("--output", default="stream")
    p_dl.add_argument("--output-dir", type=Path, default=default_output_dir())
    p_dl.add_argument("--connections", type=int, default=8)

    p_status = sub.add_parser("status", help="Check a running companion server")
    p_status.add_argument("--port", type=int, default=int(os.environ.get("STREAMCATCH_PORT", DEFAULT_PORT)))

    args = parser.parse_args(argv)

    if args.cmd == "serve":
        app = CompanionApp(output_dir=args.output_dir)
        srv = create_http_server("127.0.0.1", args.port, app)
        print(f"StreamCatch companion v{VERSION} listening on http://127.0.0.1:{args.port} (output: {app.output_dir})", flush=True)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            srv.server_close()
        return 0

    if args.cmd == "native-host":
        return handle_native_messaging_stdio()

    if args.cmd == "detect-browsers":
        print(json.dumps(detect_installed_browsers(), indent=2))
        return 0

    if args.cmd == "install-host":
        chosen = [b.strip() for b in (args.browsers or "").split(",") if b.strip()] or None
        res = install_native_host(extension_ids=args.extension_id, browsers=chosen)
        out = {**res, "manifests": [str(p) for p in res["manifests"]]}
        print(json.dumps(out, indent=2))
        return 0

    if args.cmd == "probe":
        app = CompanionApp()
        res = app.probe_url(args.url, use_extractor=args.extractor)
        print(json.dumps(res, indent=2))
        return 0 if res.get("ok") else 1

    if args.cmd == "download":
        app = CompanionApp(output_dir=args.output_dir)
        probed = app.probe_url(args.url)
        if probed.get("drm"):
            print(f"Refused: DRM-protected stream ({probed.get('drmReason')})", file=sys.stderr)
            return 2
        video = probed["variants"][0] if probed.get("variants") else {"url": args.url, "type": probed.get("streamType", "progressive")}
        job, _, _ = app.enqueue_job({
            "container": args.container,
            "filename": args.output,
            "connections": args.connections,
            "video": video,
            "audio": probed.get("audioTracks", []),
            "subtitles": probed.get("subtitleTracks", []),
        })
        while True:
            cur = next(j for j in app.list_jobs() if j["id"] == job["id"])
            if cur["state"] in ("done", "failed", "cancelled"):
                print(json.dumps(cur, indent=2))
                return 0 if cur["state"] == "done" else 1
            time.sleep(0.2)

    if args.cmd == "status":
        req = urllib.request.Request(f"http://127.0.0.1:{args.port}/status", headers={COMPANION_HEADER: "1"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            print(resp.read().decode("utf-8"))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
