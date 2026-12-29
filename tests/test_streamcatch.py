import hashlib
import http.server
import json
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "companion"))


def make_work_dir(prefix: str) -> Path:
    for base in (Path.home() / "tmp" / "streamcatch-tests", ROOT / ".test-tmp"):
        try:
            base.mkdir(parents=True, exist_ok=True)
            return Path(tempfile.mkdtemp(prefix=prefix, dir=str(base)))
        except OSError:
            continue
    raise RuntimeError("unable to create writable test work directory")


class RangeFileHandler(http.server.BaseHTTPRequestHandler):
    routes: dict = {}
    range_hits: list = []

    def log_message(self, format, *args):
        pass

    def _get_entry(self):
        path = self.path.split("?", 1)[0]
        return self.routes.get(path)

    def do_HEAD(self):
        entry = self._get_entry()
        if entry is None:
            self.send_error(404)
            return
        data, ctype = entry
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()

    def do_GET(self):
        entry = self._get_entry()
        if entry is None:
            self.send_error(404)
            return
        data, ctype = entry
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            spec = rng[6:].split(",")[0]
            start_s, end_s = spec.split("-", 1)
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else len(data) - 1
            end = min(end, len(data) - 1)
            chunk = data[start : end + 1]
            self.range_hits.append((self.path, start, end))
            self.send_response(206)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(chunk)))
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            self.wfile.write(chunk)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        self.wfile.write(data)


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start_mock_server(routes: dict):
    hits = []
    handler = type("BoundHandler", (RangeFileHandler,), {"routes": routes, "range_hits": hits})
    server = ThreadedHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    return server, f"http://127.0.0.1:{port}", hits


def api_request(base_url: str, method: str, path: str, body=None, headers=None):
    hdrs = {"X-StreamCatch": "1"}
    if headers is not None:
        hdrs = dict(headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    if data is not None:
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(f"{base_url}{path}", data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            raw = e.read().decode("utf-8", errors="replace")
            code = e.code
        finally:
            e.close()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"raw": raw}
        return code, payload


class CompanionTests(unittest.TestCase):
    def setUp(self):
        self.work = make_work_dir("sc-")
        self.out_dir = self.work / "downloads"
        self.out_dir.mkdir(parents=True, exist_ok=True)

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def test_aes128_cbc_matches_openssl_oracle_and_rfc8216_iv(self):
        import streamcatch

        key = bytes.fromhex("2b7e151628aed2a6abf7158809cf4f3c")
        iv = streamcatch.hls_sequence_iv(42)
        self.assertEqual(len(iv), 16)
        self.assertEqual(int.from_bytes(iv, "big"), 42)

        plaintext = b"StreamCatch RFC 8216 AES-128-CBC verification payload! " * 17
        openssl = shutil.which("openssl")
        if not openssl:
            self.skipTest("openssl not available")

        enc = subprocess.run(
            [openssl, "enc", "-aes-128-cbc", "-K", key.hex(), "-iv", iv.hex()],
            input=plaintext,
            capture_output=True,
            check=True,
        ).stdout
        decrypted = streamcatch.aes128_cbc_decrypt(enc, key, iv)
        self.assertEqual(decrypted, plaintext)

    def test_security_headers_origin_and_drm_refusal(self):
        import streamcatch

        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            # Missing X-StreamCatch header -> 403
            code, _ = api_request(base, "GET", "/status", headers={})
            self.assertEqual(code, 403)

            # Web origin -> 403
            code, _ = api_request(
                base,
                "GET",
                "/status",
                headers={"X-StreamCatch": "1", "Origin": "https://evil.example"},
            )
            self.assertEqual(code, 403)

            # CORS preflight OPTIONS -> 403
            code, _ = api_request(
                base,
                "OPTIONS",
                "/jobs",
                headers={"Origin": "https://evil.example"},
            )
            self.assertEqual(code, 403)

            # Extension origin + header -> 200
            code, status = api_request(
                base,
                "GET",
                "/status",
                headers={"X-StreamCatch": "1", "Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop"},
            )
            self.assertEqual(code, 200)
            self.assertTrue(status["ok"])
            self.assertGreaterEqual(status.get("protocolVersion", 0), 5)
            self.assertIsInstance(status.get("pid"), int)
            self.assertTrue(str(status.get("scriptPath") or "").endswith("streamcatch.py"))

            # Path traversal filename -> 400
            code, err = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "../escape",
                    "video": {"url": "http://127.0.0.1/v.mp4", "type": "progressive"},
                },
            )
            self.assertEqual(code, 400)
            self.assertIn("filename", err.get("error", "").lower())

            # DRM stream refusal -> 400
            code, err = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "ProtectedVideo",
                    "drm": True,
                    "video": {"url": "http://127.0.0.1/drm.mpd", "type": "dash", "drm": True},
                },
            )
            self.assertEqual(code, 400)
            self.assertIn("drm", err.get("error", "").lower())
        finally:
            srv.shutdown()
            srv.server_close()

    def test_multi_connection_range_download_progressive(self):
        import streamcatch

        payload = os.urandom(1_500_000)
        expected_sha = hashlib.sha256(payload).hexdigest()
        mock_srv, mock_url, hits = start_mock_server({"/big.bin": (payload, "application/octet-stream")})
        try:
            dest = self.work / "out.bin"
            dl = streamcatch.MultiHostDownloader(max_connections_per_job=4, max_connections_per_host=4, min_split_bytes=262144)
            dl.download_progressive(f"{mock_url}/big.bin", dest, headers={}, connections=4)
            self.assertEqual(hashlib.sha256(dest.read_bytes()).hexdigest(), expected_sha)
            # At least 4 distinct byte-range requests issued
            self.assertGreaterEqual(len(hits), 4)
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_hls_aes128_multihost_multiaudio_multisub_mux_mkv_and_mp4(self):
        import streamcatch

        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        openssl = shutil.which("openssl")
        if not (ffmpeg and ffprobe and openssl):
            self.skipTest("ffmpeg, ffprobe, or openssl not available")

        # Build synthetic media: 2 MPEG-TS video segments, 2 separate AAC audio tracks, 2 VTT subtitles
        seg1 = self.work / "seg1.ts"
        seg2 = self.work / "seg2.ts"
        aud_en = self.work / "en.m4a"
        aud_de = self.work / "de.m4a"

        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=25", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mpegts", str(seg1)],
            check=True, capture_output=True,
        )
        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=25", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mpegts", str(seg2)],
            check=True, capture_output=True,
        )
        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", str(aud_en)],
            check=True, capture_output=True,
        )
        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", "sine=frequency=880:duration=2", "-c:a", "aac", str(aud_de)],
            check=True, capture_output=True,
        )

        # Encrypt HLS segments using standard RFC 8216 AES-128-CBC with sequence IVs (seq 10 and 11)
        key = bytes.fromhex("00112233445566778899aabbccddeeff")
        enc1 = subprocess.run(
            [openssl, "enc", "-aes-128-cbc", "-K", key.hex(), "-iv", streamcatch.hls_sequence_iv(10).hex()],
            input=seg1.read_bytes(), capture_output=True, check=True,
        ).stdout
        enc2 = subprocess.run(
            [openssl, "enc", "-aes-128-cbc", "-K", key.hex(), "-iv", streamcatch.hls_sequence_iv(11).hex()],
            input=seg2.read_bytes(), capture_output=True, check=True,
        ).stdout

        vtt_en = b"WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello world\n"
        vtt_es = b"WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHola mundo\n"

        # Host 1 serves HLS playlist + encrypted segments + key; Host 2 serves audio + subtitles (multi-host!)
        host2_srv, host2_url, _ = start_mock_server({
            "/audio/en.m4a": (aud_en.read_bytes(), "audio/mp4"),
            "/audio/de.m4a": (aud_de.read_bytes(), "audio/mp4"),
            "/subs/en.vtt": (vtt_en, "text/vtt"),
            "/subs/es.vtt": (vtt_es, "text/vtt"),
        })

        media_m3u8 = (
            "#EXTM3U\n"
            "#EXT-X-VERSION:3\n"
            "#EXT-X-TARGETDURATION:2\n"
            "#EXT-X-MEDIA-SEQUENCE:10\n"
            "#EXT-X-KEY:METHOD=AES-128,URI=\"/key.bin\"\n"
            "#EXTINF:1.0,\n"
            "/seg1.ts\n"
            "#EXTINF:1.0,\n"
            "/seg2.ts\n"
            "#EXT-X-ENDLIST\n"
        ).encode("utf-8")

        host1_srv, host1_url, _ = start_mock_server({
            "/video.m3u8": (media_m3u8, "application/vnd.apple.mpegurl"),
            "/key.bin": (key, "application/octet-stream"),
            "/seg1.ts": (enc1, "video/mp2t"),
            "/seg2.ts": (enc2, "video/mp2t"),
        })

        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"

        try:
            for container in ("mkv", "mp4"):
                code, res = api_request(
                    base,
                    "POST",
                    "/jobs",
                    body={
                        "container": container,
                        "filename": f"MultiTrack Sample {container.upper()}",
                        "connections": 4,
                        "video": {"url": f"{host1_url}/video.m3u8", "type": "hls"},
                        "audio": [
                            {"url": f"{host2_url}/audio/en.m4a", "type": "audio", "language": "eng", "title": "English"},
                            {"url": f"{host2_url}/audio/de.m4a", "type": "audio", "language": "deu", "title": "Deutsch"},
                        ],
                        "subtitles": [
                            {"url": f"{host2_url}/subs/en.vtt", "format": "vtt", "language": "eng", "title": "English"},
                            {"url": f"{host2_url}/subs/es.vtt", "format": "vtt", "language": "spa", "title": "Espanol"},
                        ],
                    },
                )
                self.assertEqual(code, 201, res)
                job_id = res["job"]["id"]

                # Poll until finished
                deadline = time.time() + 30
                final_job = None
                while time.time() < deadline:
                    _, listing = api_request(base, "GET", "/jobs")
                    final_job = next(j for j in listing["jobs"] if j["id"] == job_id)
                    if final_job["state"] in ("done", "failed", "cancelled"):
                        break
                    time.sleep(0.1)

                self.assertIsNotNone(final_job)
                self.assertEqual(final_job["state"], "done", final_job.get("error"))
                out_path = Path(final_job["outputPath"])
                self.assertTrue(out_path.exists())
                self.assertEqual(out_path.suffix, f".{container}")

                probe = json.loads(
                    subprocess.run(
                        [ffprobe, "-v", "error", "-show_streams", "-of", "json", str(out_path)],
                        capture_output=True, text=True, check=True,
                    ).stdout
                )
                streams = probe["streams"]
                videos = [s for s in streams if s["codec_type"] == "video"]
                audios = [s for s in streams if s["codec_type"] == "audio"]
                subs = [s for s in streams if s["codec_type"] == "subtitle"]
                self.assertEqual(len(videos), 1)
                self.assertEqual(len(audios), 2)
                self.assertEqual(len(subs), 2)
                self.assertEqual(audios[0].get("tags", {}).get("language"), "eng")
                self.assertEqual(audios[1].get("tags", {}).get("language"), "deu")
                self.assertEqual(subs[0].get("tags", {}).get("language"), "eng")
                self.assertEqual(subs[1].get("tags", {}).get("language"), "spa")
        finally:
            srv.shutdown()
            srv.server_close()
            host1_srv.shutdown()
            host1_srv.server_close()
            host2_srv.shutdown()
            host2_srv.server_close()

    def test_probe_detects_hls_and_dash_drm_and_refuses_job(self):
        import streamcatch

        drm_mpd = (
            '<?xml version="1.0"?>'
            '<MPD mediaPresentationDuration="PT60S"><Period>'
            '<AdaptationSet contentType="video">'
            '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>'
            '<Representation id="1" bandwidth="1000000" width="1280" height="720"><BaseURL>v.mp4</BaseURL></Representation>'
            '</AdaptationSet></Period></MPD>'
        ).encode("utf-8")

        mock_srv, mock_url, _ = start_mock_server({"/drm.mpd": (drm_mpd, "application/dash+xml")})
        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            code, probed = api_request(base, "POST", "/probe", body={"url": f"{mock_url}/drm.mpd"})
            self.assertEqual(code, 200)
            self.assertTrue(probed["drm"])
            self.assertIn("Widevine", probed["drmReason"])
        finally:
            srv.shutdown()
            srv.server_close()
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_optional_ytdlp_extractor_maps_tracks_and_flags_drm(self):
        import streamcatch

        stub = self.work / "yt-dlp"
        stub.write_text(
            "#!/usr/bin/env python3\n"
            "import json, sys\n"
            "url = sys.argv[-1]\n"
            "if 'drm' in url:\n"
            "  print(json.dumps({'title': 'Paid Movie', '_has_drm': True, 'formats': []}))\n"
            "else:\n"
            "  print(json.dumps({\n"
            "    'title': 'Open Documentary',\n"
            "    'duration': 312,\n"
            "    'formats': [\n"
            "      {'format_id': '137', 'url': 'https://cdn.example/1080.mp4', 'vcodec': 'avc1', 'acodec': 'none', 'width': 1920, 'height': 1080, 'fps': 30, 'tbr': 4200},\n"
            "      {'format_id': '140', 'url': 'https://cdn.example/en.m4a', 'vcodec': 'none', 'acodec': 'mp4a', 'language': 'en', 'abr': 128},\n"
            "      {'format_id': '141', 'url': 'https://cdn.example/de.m4a', 'vcodec': 'none', 'acodec': 'mp4a', 'language': 'de', 'abr': 128}\n"
            "    ],\n"
            "    'subtitles': {'en': [{'ext': 'vtt', 'url': 'https://cdn.example/en.vtt', 'name': 'English'}]}\n"
            "  }))\n",
            encoding="utf-8",
        )
        stub.chmod(0o755)

        res = streamcatch.probe_with_ytdlp("https://youtube.com/watch?v=abc", ytdlp_bin=str(stub))
        self.assertFalse(res["drm"])
        self.assertEqual(res["title"], "Open Documentary")
        self.assertEqual(len(res["variants"]), 1)
        self.assertEqual(len(res["audioTracks"]), 2)
        self.assertEqual(len(res["subtitleTracks"]), 1)

        drm_res = streamcatch.probe_with_ytdlp("https://youtube.com/watch?v=drm123", ytdlp_bin=str(stub))
        self.assertTrue(drm_res["drm"])

    def test_dash_mpd_direct_download_and_mkv_mux(self):
        import streamcatch

        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        if not (ffmpeg and ffprobe):
            self.skipTest("ffmpeg or ffprobe not available")

        vid = self.work / "dash_v.mp4"
        aud = self.work / "dash_a.m4a"
        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=25", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(vid)],
            check=True, capture_output=True,
        )
        subprocess.run(
            [ffmpeg, "-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=1", "-c:a", "aac", str(aud)],
            check=True, capture_output=True,
        )

        host2_srv, host2_url, _ = start_mock_server({"/audio.m4a": (aud.read_bytes(), "audio/mp4")})
        mpd_xml = (
            '<?xml version="1.0"?>'
            '<MPD mediaPresentationDuration="PT1S"><Period>'
            '<AdaptationSet contentType="video" mimeType="video/mp4">'
            '<Representation id="v1" bandwidth="500000" width="320" height="240"><BaseURL>/video.mp4</BaseURL></Representation>'
            '</AdaptationSet>'
            f'<AdaptationSet contentType="audio" mimeType="audio/mp4" lang="eng"><Representation id="a1" bandwidth="128000"><BaseURL>{host2_url}/audio.m4a</BaseURL></Representation></AdaptationSet>'
            '</Period></MPD>'
        ).encode("utf-8")
        host1_srv, host1_url, _ = start_mock_server({
            "/manifest.mpd": (mpd_xml, "application/dash+xml"),
            "/video.mp4": (vid.read_bytes(), "video/mp4"),
        })

        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            code, res = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "Dash Direct",
                    "video": {"url": f"{host1_url}/manifest.mpd", "type": "dash"},
                    "audio": [{"url": f"{host2_url}/audio.m4a", "type": "audio", "language": "eng", "title": "English"}],
                },
            )
            self.assertEqual(code, 201, res)
            job_id = res["job"]["id"]
            deadline = time.time() + 20
            final_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                final_job = next(j for j in listing["jobs"] if j["id"] == job_id)
                if final_job["state"] in ("done", "failed", "cancelled"):
                    break
                time.sleep(0.1)
            self.assertEqual(final_job["state"], "done", final_job.get("error"))
            probe = json.loads(
                subprocess.run(
                    [ffprobe, "-v", "error", "-show_streams", "-of", "json", final_job["outputPath"]],
                    capture_output=True, text=True, check=True,
                ).stdout
            )
            self.assertEqual(len([s for s in probe["streams"] if s["codec_type"] == "video"]), 1)
            self.assertEqual(len([s for s in probe["streams"] if s["codec_type"] == "audio"]), 1)
        finally:
            srv.shutdown()
            srv.server_close()
            host1_srv.shutdown()
            host1_srv.server_close()
            host2_srv.shutdown()
            host2_srv.server_close()

    def test_live_hls_sliding_window_record_stop_and_mux(self):
        import streamcatch

        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        if not (ffmpeg and ffprobe):
            self.skipTest("ffmpeg or ffprobe not available")

        # Generate 3 real 1-second MPEG-TS segments with video + audio
        segs = []
        for idx, freq in enumerate((440, 550, 660), 100):
            p = self.work / f"live_{idx}.ts"
            subprocess.run(
                [
                    ffmpeg, "-y",
                    "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=25",
                    "-f", "lavfi", "-i", f"sine=frequency={freq}:duration=1",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    "-f", "mpegts", str(p),
                ],
                check=True, capture_output=True,
            )
            segs.append((idx, p.read_bytes()))

        # Dynamic live HLS server whose sliding window advances on each playlist poll
        poll_count = {"n": 0}
        seg_map = {f"/seg{idx}.ts": data for idx, data in segs}

        class LiveHlsHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                path = self.path.split("?", 1)[0]
                if path == "/live.m3u8":
                    poll_count["n"] += 1
                    # Poll 1: seg100, seg101; Poll 2+: sliding window shifts to seg101, seg102 (no ENDLIST!)
                    if poll_count["n"] == 1:
                        body = (
                            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n"
                            "#EXT-X-MEDIA-SEQUENCE:100\n"
                            "#EXTINF:1.0,\n/seg100.ts\n"
                            "#EXTINF:1.0,\n/seg101.ts\n"
                        ).encode("utf-8")
                    else:
                        body = (
                            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n"
                            "#EXT-X-MEDIA-SEQUENCE:101\n"
                            "#EXTINF:1.0,\n/seg101.ts\n"
                            "#EXTINF:1.0,\n/seg102.ts\n"
                        ).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path in seg_map:
                    data = seg_map[path]
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                self.send_error(404)

        live_srv = ThreadedHTTPServer(("127.0.0.1", 0), LiveHlsHandler)
        threading.Thread(target=live_srv.serve_forever, daemon=True).start()
        live_url = f"http://127.0.0.1:{live_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"

        try:
            code, res = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "Live Concert",
                    "video": {"url": f"{live_url}/live.m3u8", "type": "hls"},
                },
            )
            self.assertEqual(code, 201, res)
            job_id = res["job"]["id"]

            # Wait until sliding window has advanced and at least 3 unique segments were captured
            deadline = time.time() + 15
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] == "recording" and j["segmentsDone"] >= 3:
                    break
                self.assertNotIn(j["state"], ("failed", "cancelled"), j)
                time.sleep(0.15)

            self.assertEqual(j["state"], "recording")
            self.assertEqual(j["segmentsDone"], 3, "sliding window should deduplicate seg101 and capture exactly 3 unique segments")

            # Stop & Save -> muxes captured segments cleanly into MKV
            code, stop_res = api_request(base, "POST", f"/jobs/{job_id}/stop", body={})
            self.assertEqual(code, 200, stop_res)

            deadline = time.time() + 15
            final_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                final_job = next(x for x in listing["jobs"] if x["id"] == job_id)
                if final_job["state"] in ("done", "failed", "cancelled"):
                    break
                time.sleep(0.1)

            self.assertEqual(final_job["state"], "done", final_job.get("error"))
            out_path = Path(final_job["outputPath"])
            self.assertTrue(out_path.exists())
            probe = json.loads(
                subprocess.run(
                    [ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(out_path)],
                    capture_output=True, text=True, check=True,
                ).stdout
            )
            self.assertEqual(len([s for s in probe["streams"] if s["codec_type"] == "video"]), 1)
            self.assertEqual(len([s for s in probe["streams"] if s["codec_type"] == "audio"]), 1)
            self.assertGreaterEqual(float(probe["format"]["duration"]), 2.5)
        finally:
            srv.shutdown()
            srv.server_close()
            live_srv.shutdown()
            live_srv.server_close()

    def test_live_hls_aborts_if_refresh_introduces_drm(self):
        import streamcatch

        poll_count = {"n": 0}

        class LiveDrmSwitchHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path == "/switch.m3u8":
                    poll_count["n"] += 1
                    if poll_count["n"] == 1:
                        body = b"#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:1.0,\n/s1.ts\n"
                    else:
                        body = (
                            b"#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:2\n"
                            b'#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"\n'
                            b"#EXTINF:1.0,\n/s2.ts\n"
                        )
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path == "/s1.ts":
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Content-Length", "4")
                    self.end_headers()
                    self.wfile.write(b"TS01")
                    return
                self.send_error(404)

        live_srv = ThreadedHTTPServer(("127.0.0.1", 0), LiveDrmSwitchHandler)
        threading.Thread(target=live_srv.serve_forever, daemon=True).start()
        live_url = f"http://127.0.0.1:{live_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            code, res = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "DrmSwitch",
                    "video": {"url": f"{live_url}/switch.m3u8", "type": "hls"},
                },
            )
            self.assertEqual(code, 201)
            job_id = res["job"]["id"]
            deadline = time.time() + 10
            final_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                final_job = next(x for x in listing["jobs"] if x["id"] == job_id)
                if final_job["state"] in ("done", "failed", "cancelled"):
                    break
                time.sleep(0.1)
            self.assertEqual(final_job["state"], "failed")
            self.assertIn("drm", (final_job.get("error") or "").lower())
        finally:
            srv.shutdown()
            srv.server_close()
            live_srv.shutdown()
            live_srv.server_close()

    def test_hls_disguised_segment_extensions_and_extensionless_playlist_mux(self):
        import streamcatch

        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        if not (ffmpeg and ffprobe):
            self.skipTest("ffmpeg or ffprobe not available")

        seg_ts = self.work / "disguised.ts"
        subprocess.run(
            [
                ffmpeg, "-y",
                "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=25",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                "-f", "mpegts", str(seg_ts),
            ],
            check=True, capture_output=True,
        )
        # Playlist served at extensionless URL with text/plain, referencing .png/.jpg disguised TS segments
        playlist = b"#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:1.0,\n/img/chunk01.png\n#EXTINF:1.0,\n/img/chunk02.jpg\n#EXT-X-ENDLIST\n"
        mock_srv, mock_url, _ = start_mock_server({
            "/stream/token9912": (playlist, "text/plain"),
            "/img/chunk01.png": (seg_ts.read_bytes(), "image/png"),
            "/img/chunk02.jpg": (seg_ts.read_bytes(), "image/jpeg"),
        })
        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            # Probe detects #EXTM3U signature despite text/plain and no .m3u8 extension
            code, probed = api_request(base, "POST", "/probe", body={"url": f"{mock_url}/stream/token9912"})
            self.assertEqual(code, 200)
            self.assertEqual(probed["streamType"], "hls")
            self.assertFalse(probed["drm"])

            # Download and mux disguised .png/.jpg TS segments cleanly into MKV
            code, res = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "Disguised Segments",
                    "video": {"url": f"{mock_url}/stream/token9912", "type": "hls"},
                },
            )
            self.assertEqual(code, 201, res)
            job_id = res["job"]["id"]
            deadline = time.time() + 20
            final_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                final_job = next(j for j in listing["jobs"] if j["id"] == job_id)
                if final_job["state"] in ("done", "failed", "cancelled"):
                    break
                time.sleep(0.1)
            self.assertEqual(final_job["state"], "done", final_job.get("error"))
            probe = json.loads(
                subprocess.run(
                    [ffprobe, "-v", "error", "-show_streams", "-of", "json", final_job["outputPath"]],
                    capture_output=True, text=True, check=True,
                ).stdout
            )
            self.assertEqual(len([s for s in probe["streams"] if s["codec_type"] == "video"]), 1)
            self.assertEqual(len([s for s in probe["streams"] if s["codec_type"] == "audio"]), 1)
        finally:
            srv.shutdown()
            srv.server_close()
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_native_messaging_framing_and_install_host_manifests(self):
        import io
        import struct
        import streamcatch

        # Verify Native Messaging 4-byte LE framing on ping
        req_bytes = json.dumps({"cmd": "ping"}).encode("utf-8")
        stdin_buf = io.BytesIO(struct.pack("<I", len(req_bytes)) + req_bytes)
        stdout_buf = io.BytesIO()
        streamcatch.handle_native_messaging_stdio(stdin_buf, stdout_buf)
        stdout_buf.seek(0)
        resp_len = struct.unpack("<I", stdout_buf.read(4))[0]
        resp = json.loads(stdout_buf.read(resp_len).decode("utf-8"))
        self.assertTrue(resp["ok"])
        self.assertEqual(resp["host"], streamcatch.NATIVE_HOST_NAME)

        # Verify install-host writes Chromium + Firefox Native Messaging manifests
        fake_home = self.work / "fakehome"
        vivaldi_dir = fake_home / ".config" / "vivaldi" / "Default"
        vivaldi_dir.mkdir(parents=True)
        (vivaldi_dir / "Preferences").write_text(
            json.dumps({
                "extensions": {
                    "settings": {
                        "kdajnjkjejpbjalpcjpoiecfdgkflmhn": {"manifest": {"name": "StreamCatch"}}
                    }
                }
            }),
            encoding="utf-8",
        )
        installed = streamcatch.install_native_host(
            extension_ids=["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
            home_dir=fake_home,
            force_platform="linux",
        )
        self.assertTrue(any("vivaldi" in str(p).lower() for p in installed["manifests"]))
        self.assertTrue(any("mozilla" in str(p).lower() for p in installed["manifests"]))
        viv_manifest = next(p for p in installed["manifests"] if "vivaldi" in str(p).lower())
        data = json.loads(viv_manifest.read_text(encoding="utf-8"))
        self.assertEqual(data["name"], streamcatch.NATIVE_HOST_NAME)
        self.assertEqual(data["type"], "stdio")
        self.assertIn("chrome-extension://kdajnjkjejpbjalpcjpoiecfdgkflmhn/", data["allowed_origins"])
        self.assertIn("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/", data["allowed_origins"])
        self.assertTrue(Path(data["path"]).exists())

    def test_multi_connection_emits_segment_states_and_video_audio_language_metadata(self):
        import streamcatch

        ffmpeg = shutil.which("ffmpeg")
        ffprobe = shutil.which("ffprobe")
        if not (ffmpeg and ffprobe):
            self.skipTest("ffmpeg or ffprobe not available")

        # Build a muxed MP4 with video + untagged audio (larger than min_split_bytes=65536)
        src_mp4 = self.work / "muxed.mp4"
        subprocess.run(
            [
                ffmpeg, "-y",
                "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=25",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-c:v", "libx264", "-b:v", "800k", "-pix_fmt", "yuv420p", "-c:a", "aac",
                str(src_mp4),
            ],
            check=True, capture_output=True,
        )
        raw_bytes = src_mp4.read_bytes()
        mock_srv, mock_url, _ = start_mock_server({"/movie.mp4": (raw_bytes, "video/mp4")})

        # Verify downloader emits per-chunk segmentStates with start/span/done
        seen_states = []
        dl = streamcatch.MultiHostDownloader(max_connections_per_job=4, max_connections_per_host=4, min_split_bytes=16384)
        dl.download_progressive(
            f"{mock_url}/movie.mp4",
            self.work / "direct.mp4",
            connections=4,
            on_segments=lambda states: seen_states.append(states),
        )
        self.assertTrue(len(seen_states) > 0)
        final_states = seen_states[-1]
        self.assertEqual(len(final_states), 4)
        self.assertAlmostEqual(final_states[0]["start"], 0.0, places=3)
        self.assertTrue(all(s["state"] == "done" and s["done"] == 1.0 for s in final_states))
        self.assertAlmostEqual(sum(s["span"] for s in final_states), 1.0, places=2)

        # Verify companion job applies videoAudioLanguage ("deu") to muxed video's audio track
        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        app.downloader.min_split_bytes = 16384
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            code, res = api_request(
                base,
                "POST",
                "/jobs",
                body={
                    "container": "mkv",
                    "filename": "Tagged Audio",
                    "connections": 4,
                    "videoAudioLanguage": "deu",
                    "video": {"url": f"{mock_url}/movie.mp4", "type": "progressive"},
                },
            )
            self.assertEqual(code, 201, res)
            job_id = res["job"]["id"]
            deadline = time.time() + 20
            final_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                final_job = next(j for j in listing["jobs"] if j["id"] == job_id)
                if final_job["state"] in ("done", "failed", "cancelled"):
                    break
                time.sleep(0.1)
            self.assertEqual(final_job["state"], "done", final_job.get("error"))
            self.assertTrue(len(final_job.get("segmentStates") or []) >= 4)

            probe = json.loads(
                subprocess.run(
                    [ffprobe, "-v", "error", "-show_streams", "-of", "json", final_job["outputPath"]],
                    capture_output=True, text=True, check=True,
                ).stdout
            )
            audios = [s for s in probe["streams"] if s["codec_type"] == "audio"]
            self.assertEqual(len(audios), 1)
            self.assertEqual(audios[0].get("tags", {}).get("language"), "deu")
        finally:
            srv.shutdown()
            srv.server_close()
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_hls_partitioned_segments_download_from_start_and_middle_concurrently(self):
        import streamcatch

        # 16 segments split across 4 workers -> partitions [0..4), [4..8), [8..12), [12..16)
        routes = {}
        expected = bytearray()
        for i in range(16):
            chunk = f"SEG-{i:02d}-".encode("utf-8") * 64
            routes[f"/s{i:02d}.ts"] = (chunk, "video/mp2t")
            expected.extend(chunk)

        mock_srv, mock_url, _ = start_mock_server(routes)
        snapshots = []
        try:
            segs = [{"sequence": i, "url": f"{mock_url}/s{i:02d}.ts"} for i in range(16)]
            dest = self.work / "partitioned.ts"
            dl = streamcatch.MultiHostDownloader(max_connections_per_job=4, max_connections_per_host=4)
            dl.download_segments(segs, dest, connections=4, on_segments=lambda st: snapshots.append(st))
            self.assertEqual(dest.read_bytes(), bytes(expected))
            self.assertTrue(len(snapshots) >= 4)
            # Final snapshot has 4 contiguous partitions starting at 0.0, 0.25, 0.5, 0.75
            last = snapshots[-1]
            self.assertEqual(len(last), 4)
            self.assertEqual([s["start"] for s in last], [0.0, 0.25, 0.5, 0.75])
            self.assertTrue(all(s["done"] == 1.0 and s["state"] == "done" for s in last))
            # During execution, multiple partitions (start and middle/later) ran concurrently
            had_concurrent = any(sum(1 for s in snap if s["state"] == "active") >= 2 for snap in snapshots)
            self.assertTrue(had_concurrent, "expected start and middle partitions active simultaneously")
        finally:
            mock_srv.shutdown()
            mock_srv.server_close()

    def test_cancel_aborts_inflight_and_queued_downloads_immediately(self):
        import streamcatch

        # Slow-trickling HLS server: each segment takes ~3 seconds if not aborted mid-read
        playlist = (
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:3\n"
            + "".join(f"#EXTINF:1.0,\n/slow{i}.ts\n" for i in range(12))
            + "#EXT-X-ENDLIST\n"
        ).encode("utf-8")

        class SlowHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path.startswith("/slow.m3u8"):
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(playlist)))
                    self.end_headers()
                    self.wfile.write(playlist)
                    return
                if self.path.startswith("/slow"):
                    total = 60 * 4096
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Content-Length", str(total))
                    self.end_headers()
                    try:
                        for _ in range(60):
                            self.wfile.write(b"X" * 4096)
                            self.wfile.flush()
                            time.sleep(0.05)
                    except (BrokenPipeError, ConnectionResetError, OSError):
                        pass
                    return
                self.send_error(404)

        slow_srv = ThreadedHTTPServer(("127.0.0.1", 0), SlowHandler)
        threading.Thread(target=slow_srv.serve_forever, daemon=True).start()
        slow_url = f"http://127.0.0.1:{slow_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=1)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            _, r1 = api_request(base, "POST", "/jobs", body={
                "container": "mkv", "filename": "SlowActive", "connections": 4,
                "video": {"url": f"{slow_url}/slow.m3u8", "type": "hls"},
            })
            _, r2 = api_request(base, "POST", "/jobs", body={
                "container": "mkv", "filename": "SlowQueued", "connections": 4,
                "video": {"url": f"{slow_url}/slow.m3u8?ep=2", "type": "hls"},
            })
            id1, id2 = r1["job"]["id"], r2["job"]["id"]

            # Wait briefly for job 1 to enter downloading
            deadline = time.time() + 5
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j1 = next(j for j in listing["jobs"] if j["id"] == id1)
                if j1["state"] == "downloading":
                    break
                time.sleep(0.05)
            time.sleep(0.15)

            # Cancel queued job 2 first, then active job 1
            api_request(base, "POST", f"/jobs/{id2}/cancel", body={})
            t_cancel = time.time()
            api_request(base, "POST", f"/jobs/{id1}/cancel", body={})

            # Job 1's worker MUST actually exit and remove its staging dir within 1.0s (not wait 3s for resp.read())
            staging1 = self.out_dir / ".streamcatch-tmp" / id1
            exited_fast = False
            deadline = time.time() + 1.0
            while time.time() < deadline:
                if not staging1.exists():
                    exited_fast = True
                    break
                time.sleep(0.05)
            self.assertTrue(exited_fast, "active download worker kept running inside blocking resp.read() after cancel")
            self.assertLess(time.time() - t_cancel, 1.0)

            # Give executor a moment to pick up queued job 2 — it MUST stay cancelled, never resurrect into downloading!
            time.sleep(0.25)
            _, snap = api_request(base, "GET", "/jobs")
            j1_final = next(j for j in snap["jobs"] if j["id"] == id1)
            j2_final = next(j for j in snap["jobs"] if j["id"] == id2)
            self.assertEqual(j1_final["state"], "cancelled")
            self.assertEqual(j1_final["speedBps"], 0)
            self.assertEqual(j2_final["state"], "cancelled", "cancelled queued job resurrected into downloading")
            self.assertEqual(j2_final["bytesDownloaded"], 0)
            self.assertEqual(j1_final["sourceUrl"], f"{slow_url}/slow.m3u8")
        finally:
            srv.shutdown()
            srv.server_close()
            slow_srv.shutdown()
            slow_srv.server_close()

    def test_duplicate_jobs_are_deduplicated_and_cancelled_can_be_redownloaded(self):
        import streamcatch
        playlist = (
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n"
            "#EXTINF:1.0,\n/seg0.ts\n#EXT-X-ENDLIST\n"
        ).encode("utf-8")

        class SlowDedupHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path.startswith("/ep3"):
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(playlist)))
                    self.end_headers()
                    self.wfile.write(playlist)
                    return
                if self.path.startswith("/seg"):
                    total = 40 * 4096
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Content-Length", str(total))
                    self.end_headers()
                    try:
                        for _ in range(40):
                            self.wfile.write(b"Y" * 4096)
                            self.wfile.flush()
                            time.sleep(0.05)
                    except (BrokenPipeError, ConnectionResetError, OSError):
                        pass
                    return
                self.send_error(404)

        media_srv = ThreadedHTTPServer(("127.0.0.1", 0), SlowDedupHandler)
        threading.Thread(target=media_srv.serve_forever, daemon=True).start()
        media_url = f"http://127.0.0.1:{media_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            # First submission creates a job (201)
            st1, r1 = api_request(base, "POST", "/jobs", body={
                "sourceUrl": f"{media_url}/ep3-master.m3u8",
                "container": "mkv",
                "filename": "Example Show S04E03",
                "connections": 2,
                "auto": True,
                "video": {"url": f"{media_url}/ep3-v1.m3u8", "type": "hls"},
            })
            self.assertEqual(st1, 201)
            self.assertFalse(r1.get("deduplicated"))
            job1_id = r1["job"]["id"]

            # Second submission with child variant URL as sourceUrl -> deduplicated (200, same job id)
            st2, r2 = api_request(base, "POST", "/jobs", body={
                "sourceUrl": f"{media_url}/ep3-v1.m3u8",
                "container": "mkv",
                "filename": "Different Name",
                "connections": 2,
                "auto": True,
                "video": {"url": f"{media_url}/ep3-v1.m3u8", "type": "hls"},
            })
            self.assertEqual(st2, 200)
            self.assertTrue(r2.get("deduplicated"))
            self.assertEqual(r2["job"]["id"], job1_id)

            # Third submission with fresh signed token URL but identical filename+container -> deduplicated
            st3, r3 = api_request(base, "POST", "/jobs", body={
                "sourceUrl": f"{media_url}/ep3-master.m3u8?token=fresh",
                "container": "mkv",
                "filename": "example show s04e03",
                "connections": 2,
                "auto": True,
                "video": {"url": f"{media_url}/ep3-v1.m3u8?token=fresh", "type": "hls"},
            })
            self.assertEqual(st3, 200)
            self.assertTrue(r3.get("deduplicated"))
            self.assertEqual(r3["job"]["id"], job1_id)

            _, listing = api_request(base, "GET", "/jobs")
            self.assertEqual(len(listing["jobs"]), 1)

            # Auto-download also skips when a non-empty target file already exists on disk
            existing = self.out_dir / "Already Saved S04E02.mkv"
            existing.write_bytes(b"0" * 1024)
            st_disk, r_disk = api_request(base, "POST", "/jobs", body={
                "sourceUrl": f"{media_url}/ep3-other.m3u8",
                "container": "mkv",
                "filename": "Already Saved S04E02",
                "connections": 2,
                "auto": True,
                "video": {"url": f"{media_url}/ep3-other.m3u8", "type": "hls"},
            })
            self.assertEqual(st_disk, 200)
            self.assertTrue(r_disk.get("deduplicated"))

            # Cancelling job 1 allows manual re-download of the same stream & filename
            api_request(base, "POST", f"/jobs/{job1_id}/cancel", body={})
            st4, r4 = api_request(base, "POST", "/jobs", body={
                "sourceUrl": f"{media_url}/ep3-master.m3u8",
                "container": "mkv",
                "filename": "Example Show S04E03",
                "connections": 2,
                "video": {"url": f"{media_url}/ep3-v1.m3u8", "type": "hls"},
            })
            self.assertEqual(st4, 201)
            self.assertFalse(r4.get("deduplicated"))
            self.assertNotEqual(r4["job"]["id"], job1_id)
            api_request(base, "POST", f"/jobs/{r4['job']['id']}/cancel", body={})
        finally:
            srv.shutdown()
            srv.server_close()
            media_srv.shutdown()
            media_srv.server_close()

    def test_video_language_metadata_cleaning_source_url_thumbnails_and_avi_container(self):
        import streamcatch

        # Generate a tiny real MP4 with dirty existing metadata and a JPEG poster image
        src_mp4 = self.work / "dirty_source.mp4"
        poster_jpg = self.work / "poster.jpg"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=15",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                "-metadata", "title=DIRTY.RELEASE.TITLE.x264-GRP",
                "-metadata:s:v:0", "title=Encoded.by.DirtyGroup",
                str(src_mp4),
            ],
            check=True,
        )
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=blue:s=160x90:d=0.1",
                "-vframes", "1", str(poster_jpg),
            ],
            check=True,
        )
        mp4_bytes = src_mp4.read_bytes()
        jpg_bytes = poster_jpg.read_bytes()

        class MediaMetaHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path == "/video.mp4":
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp4")
                    self.send_header("Content-Length", str(len(mp4_bytes)))
                    self.end_headers()
                    self.wfile.write(mp4_bytes)
                    return
                if self.path == "/poster.jpg":
                    self.send_response(200)
                    self.send_header("Content-Type", "image/jpeg")
                    self.send_header("Content-Length", str(len(jpg_bytes)))
                    self.end_headers()
                    self.wfile.write(jpg_bytes)
                    return
                self.send_error(404)

        m_srv = ThreadedHTTPServer(("127.0.0.1", 0), MediaMetaHandler)
        threading.Thread(target=m_srv.serve_forever, daemon=True).start()
        m_url = f"http://127.0.0.1:{m_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"

        def wait_done(job_id: str) -> dict:
            deadline = time.time() + 20
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] in ("done", "failed", "cancelled"):
                    return j
                time.sleep(0.1)
            self.fail(f"job {job_id} timed out")

        try:
            # 1) MKV with videoLanguage, cleaned metadata, sourceUrl, and website thumbnail attachment
            st1, r1 = api_request(base, "POST", "/jobs", body={
                "container": "mkv",
                "filename": "Clean Episode MKV",
                "connections": 1,
                "video": {"url": f"{m_url}/video.mp4", "type": "progressive"},
                "videoLanguage": "deu",
                "videoAudioLanguage": "eng",
                "metadata": {
                    "stripExisting": True,
                    "title": "Clean Episode Title",
                    "videoTitle": "Main Video",
                    "sourceUrl": "https://videos.example/watch/ep1",
                    "embedSourceUrl": True,
                },
                "thumbnail": {
                    "mode": "website",
                    "url": f"{m_url}/poster.jpg",
                    "embed": True,
                    "saveSidecar": True,
                },
            })
            self.assertEqual(st1, 201)
            j1 = wait_done(r1["job"]["id"])
            self.assertEqual(j1["state"], "done", f"MKV job failed: {j1.get('error')}")
            out1 = Path(j1["outputPath"])
            self.assertTrue(out1.exists())
            self.assertTrue(out1.with_suffix(".jpg").exists(), "sidecar thumbnail jpg should be saved")

            probe1 = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(out1),
            ], text=True))
            fmt_tags = {k.lower(): v for k, v in (probe1.get("format", {}).get("tags") or {}).items()}
            self.assertEqual(fmt_tags.get("title"), "Clean Episode Title")
            self.assertIn("https://videos.example/watch/ep1", fmt_tags.get("purl", "") + fmt_tags.get("comment", ""))
            v_stream = next(s for s in probe1["streams"] if s["codec_type"] == "video")
            v_tags = {k.lower(): v for k, v in (v_stream.get("tags") or {}).items()}
            self.assertEqual(v_tags.get("language"), "deu")
            self.assertEqual(v_tags.get("title"), "Main Video")
            att = [
                s for s in probe1["streams"]
                if s.get("codec_type") == "attachment" or s.get("disposition", {}).get("attached_pic") == 1
            ]
            self.assertGreaterEqual(len(att), 1, "MKV should have embedded cover.jpg attachment")

            # 2) AVI with generated thumbnail frame (sidecar) and cleaned title
            st2, r2 = api_request(base, "POST", "/jobs", body={
                "container": "avi",
                "filename": "Clean Episode AVI",
                "connections": 1,
                "allowDuplicate": True,
                "video": {"url": f"{m_url}/video.mp4", "type": "progressive"},
                "metadata": {
                    "stripExisting": True,
                    "title": "Clean AVI Title",
                    "sourceUrl": "https://videos.example/watch/ep1",
                    "embedSourceUrl": True,
                },
                "thumbnail": {
                    "mode": "generate",
                    "timestampSeconds": 1,
                    "embed": True,
                    "saveSidecar": False,
                },
            })
            self.assertEqual(st2, 201)
            j2 = wait_done(r2["job"]["id"])
            self.assertEqual(j2["state"], "done", f"AVI job failed: {j2.get('error')}")
            out2 = Path(j2["outputPath"])
            self.assertEqual(out2.suffix, ".avi")
            self.assertTrue(out2.exists() and out2.stat().st_size > 0)
            # Since AVI does not support embedded cover art, generated thumbnail is saved as sidecar .jpg
            self.assertTrue(out2.with_suffix(".jpg").exists() and out2.with_suffix(".jpg").stat().st_size > 0)
        finally:
            srv.shutdown()
            srv.server_close()
            m_srv.shutdown()
            m_srv.server_close()

    def test_adaptive_concurrency_scales_back_on_host_429_and_supports_live_adjustments(self):
        import streamcatch

        # Generate a valid TS segment
        ts_path = self.work / "adapt.ts"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=0.4:size=64x64:rate=10",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4",
                "-c:v", "mpeg2video", "-c:a", "mp2", "-f", "mpegts", str(ts_path),
            ],
            check=True,
        )
        ts_bytes = ts_path.read_bytes()
        seg_count = 16
        playlist = (
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n"
            + "".join(f"#EXTINF:0.4,\n/s{i}.ts\n" for i in range(seg_count))
            + "#EXT-X-ENDLIST\n"
        ).encode("utf-8")

        # Strict hoster that rejects >3 concurrent segment requests with HTTP 429
        lock = threading.Lock()
        in_flight = {"n": 0}
        rejected_429 = {"count": 0}

        class StrictHosterHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path == "/adapt.m3u8":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(playlist)))
                    self.end_headers()
                    self.wfile.write(playlist)
                    return
                if self.path.startswith("/s") and self.path.endswith(".ts"):
                    with lock:
                        in_flight["n"] += 1
                        cur = in_flight["n"]
                    try:
                        if cur > 3:
                            with lock:
                                rejected_429["count"] += 1
                            self.send_response(429)
                            self.send_header("Content-Length", "0")
                            self.end_headers()
                            return
                        time.sleep(0.12)
                        self.send_response(200)
                        self.send_header("Content-Type", "video/mp2t")
                        self.send_header("Content-Length", str(len(ts_bytes)))
                        self.end_headers()
                        self.wfile.write(ts_bytes)
                    finally:
                        with lock:
                            in_flight["n"] -= 1
                    return
                self.send_error(404)

        h_srv = ThreadedHTTPServer(("127.0.0.1", 0), StrictHosterHandler)
        threading.Thread(target=h_srv.serve_forever, daemon=True).start()
        h_url = f"http://127.0.0.1:{h_srv.server_address[1]}"

        # Unit check for bandwidth saturation plateau controller directly
        ctrl = streamcatch.AdaptiveConcurrencyController(requested=100, initial=2, hard_max=32)
        self.assertEqual(ctrl.effective, 2)
        # Step 2 -> 4 gained strong throughput (+80%) -> keeps stepping up to 6
        ctrl.observe_throughput(bytes_delta=1_000_000, elapsed_s=1.0)
        self.assertGreater(ctrl.effective, 2)
        eff_mid = ctrl.effective
        # Step up gained < 5% (saturated!) -> scales back to previous effective and explains why
        ctrl.observe_throughput(bytes_delta=1_010_000, elapsed_s=1.0)
        self.assertLess(ctrl.effective, eff_mid)
        self.assertTrue(ctrl.auto_adjusted)
        self.assertIn("saturated", (ctrl.reason or "").lower())

        # Integration test: user requests 100 concurrent segments, host rejects >3 with HTTP 429 -> scales back <=3 and finishes!
        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_connections_per_job=16, max_connections_per_host=16)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            st, r1 = api_request(base, "POST", "/jobs", body={
                "container": "mkv",
                "filename": "Adaptive Hoster Cap",
                "connections": 100,
                "video": {"url": f"{h_url}/adapt.m3u8", "type": "hls"},
            })
            self.assertEqual(st, 201)
            job_id = r1["job"]["id"]

            # Live adjustment endpoint works on active/queued job
            st_adj, r_adj = api_request(base, "POST", f"/jobs/{job_id}/connections", body={"connections": 100})
            self.assertEqual(st_adj, 200)
            self.assertTrue(r_adj.get("ok"))

            deadline = time.time() + 20
            final_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] in ("done", "failed", "cancelled"):
                    final_job = j
                    break
                time.sleep(0.1)

            self.assertIsNotNone(final_job)
            self.assertEqual(final_job["state"], "done", f"Adaptive job failed: {final_job.get('error')}")
            self.assertGreater(rejected_429["count"], 0, "strict hoster should have triggered 429")
            self.assertTrue(final_job.get("autoAdjusted"), "job should report autoAdjusted=True after 429 scale-back")
            self.assertLessEqual(final_job.get("effectiveConnections", 99), 3)
            self.assertEqual(final_job.get("requestedConnections"), 100)
            self.assertTrue(final_job.get("adjustReason"), "job should explain why concurrency was scaled back")

            # Global & per-host live settings update
            st_set, r_set = api_request(base, "POST", "/settings", body={
                "maxConnectionsPerJob": "auto",
                "maxConnectionsPerHost": 6,
                "hostLimits": {"cdn.example.org": 4},
            })
            self.assertEqual(st_set, 200)
            self.assertEqual(r_set["settings"]["maxConnectionsPerJob"], "auto")
            self.assertEqual(r_set["settings"]["hostLimits"]["cdn.example.org"], 4)
        finally:
            srv.shutdown()
            srv.server_close()
            h_srv.shutdown()
            h_srv.server_close()

    def test_first_block_ffprobe_populates_live_media_info_and_metadata_lookup_classifies_movie_vs_show(self):
        import streamcatch

        # Build a real H.264 + stereo AAC MP4 and split into 2 HLS TS segments
        seg_path = self.work / "probe_seg.ts"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=25",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-ac", "2", "-b:a", "128k",
                "-f", "mpegts", str(seg_path),
            ],
            check=True,
        )
        seg_bytes = seg_path.read_bytes()
        playlist = (
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n"
            "#EXTINF:1.0,\n/seg0.ts\n#EXTINF:1.0,\n/seg1.ts\n#EXT-X-ENDLIST\n"
        ).encode("utf-8")

        class ProbeSegHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path == "/sample.m3u8":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(playlist)))
                    self.end_headers()
                    self.wfile.write(playlist)
                    return
                if self.path in ("/seg0.ts", "/seg1.ts"):
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Content-Length", str(len(seg_bytes)))
                    self.end_headers()
                    self.wfile.write(seg_bytes)
                    return
                self.send_error(404)

        p_srv = ThreadedHTTPServer(("127.0.0.1", 0), ProbeSegHandler)
        threading.Thread(target=p_srv.serve_forever, daemon=True).start()
        p_url = f"http://127.0.0.1:{p_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        try:
            # 1) POST /probe with probeSample=True returns real ffprobe codecs, resolution & channels from first segment
            st_p, probed = api_request(base, "POST", "/probe", body={
                "url": f"{p_url}/sample.m3u8",
                "probeSample": True,
            })
            self.assertEqual(st_p, 200)
            mi = probed.get("mediaInfo")
            self.assertIsInstance(mi, dict, "probeSample=True must populate mediaInfo via ffprobe")
            self.assertEqual(mi.get("vcodec"), "h264")
            self.assertEqual(mi.get("acodec"), "aac")
            self.assertEqual(mi.get("width"), 320)
            self.assertEqual(mi.get("height"), 240)
            self.assertEqual(mi.get("channels"), "2.0")

            # 2) Downloading populates live job.mediaInfo from the first arrived block AND sets MKV stream names
            st_j, r_j = api_request(base, "POST", "/jobs", body={
                "container": "mkv",
                "filename": "Probed Stream",
                "connections": 2,
                "video": {"url": f"{p_url}/sample.m3u8", "type": "hls"},
                "videoLanguage": "deu",
                "videoAudioLanguage": "deu",
                "videoAudioTitle": "Ein Traum wird wahr",
                "metadata": {"stripExisting": True, "title": "Dexter - S04E01", "videoTitle": "Dexter - S04E01"},
            })
            self.assertEqual(st_j, 201)
            job_id = r_j["job"]["id"]
            deadline = time.time() + 15
            done_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] in ("done", "failed", "cancelled"):
                    done_job = j
                    break
                time.sleep(0.1)
            self.assertEqual(done_job["state"], "done", f"job failed: {done_job.get('error')}")
            self.assertIsInstance(done_job.get("mediaInfo"), dict)
            self.assertEqual(done_job["mediaInfo"].get("vcodec"), "h264")
            self.assertEqual(done_job["mediaInfo"].get("acodec"), "aac")
            self.assertEqual(done_job["mediaInfo"].get("channels"), "2.0")

            # Verify MKV muxed audio stream title was written!
            out_probe = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_streams", "-of", "json", done_job["outputPath"],
            ], text=True))
            a_stream = next(s for s in out_probe["streams"] if s["codec_type"] == "audio")
            a_tags = {k.lower(): v for k, v in (a_stream.get("tags") or {}).items()}
            self.assertEqual(a_tags.get("language"), "deu")
            self.assertEqual(a_tags.get("title"), "Ein Traum wird wahr")

            # 3) POST /metadata/lookup offline/local parsing classifies show vs movie cleanly even with online=False
            st_m1, m_show = api_request(base, "POST", "/metadata/lookup", body={
                "title": "Dexter S04E01 - Living the Dream (1080p)",
                "online": False,
            })
            self.assertEqual(st_m1, 200)
            self.assertTrue(m_show["ok"])
            self.assertEqual(m_show["kind"], "show")
            self.assertEqual(m_show["showname"], "Dexter")
            self.assertEqual(m_show["season"], 4)
            self.assertEqual(m_show["episode"], 1)

            st_m2, m_movie = api_request(base, "POST", "/metadata/lookup", body={
                "title": "Die Hard (1988) 1080p BluRay x265",
                "online": False,
            })
            self.assertEqual(st_m2, 200)
            self.assertTrue(m_movie["ok"])
            self.assertEqual(m_movie["kind"], "movie")
            self.assertEqual(m_movie["name"], "Die Hard")
            self.assertEqual(m_movie["year"], 1988)
        finally:
            srv.shutdown()
            srv.server_close()
            p_srv.shutdown()
            p_srv.server_close()

    def test_detect_browsers_and_selective_native_host_install(self):
        import streamcatch

        fake_home = self.work / "fake_home_browsers"
        (fake_home / ".config" / "vivaldi").mkdir(parents=True)
        (fake_home / ".mozilla" / "firefox").mkdir(parents=True)

        detected = streamcatch.detect_installed_browsers(home_dir=fake_home, force_platform="linux")
        by_id = {b["id"]: b for b in detected}
        self.assertTrue(by_id["vivaldi"]["detected"])
        self.assertTrue(by_id["firefox"]["detected"])
        self.assertFalse(by_id["brave"]["detected"])

        res = streamcatch.install_native_host(
            home_dir=fake_home,
            force_platform="linux",
            browsers=["vivaldi", "firefox"],
        )
        self.assertEqual(sorted(res["browsers"]), ["firefox", "vivaldi"])
        self.assertTrue((fake_home / ".config" / "vivaldi" / "NativeMessagingHosts" / "io.github.hawkynt.streamcatch.json").exists())
        self.assertTrue((fake_home / ".mozilla" / "native-messaging-hosts" / "io.github.hawkynt.streamcatch.json").exists())
        self.assertFalse((fake_home / ".config" / "google-chrome" / "NativeMessagingHosts" / "io.github.hawkynt.streamcatch.json").exists())

    def test_strict_concurrency_never_exceeds_effective_active_chunks(self):
        import streamcatch

        seg_data = b"S" * 8192
        num_segs = 24
        lock = threading.Lock()
        in_flight = 0
        max_in_flight = 0
        early_indices: list[int] = []

        class SlowHlsHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                nonlocal in_flight, max_in_flight
                if self.path == "/media.m3u8":
                    lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:2", "#EXT-X-MEDIA-SEQUENCE:0"]
                    for i in range(num_segs):
                        lines.append("#EXTINF:2.0,")
                        lines.append(f"/seg_{i:02d}.ts")
                    lines.append("#EXT-X-ENDLIST")
                    body = ("\n".join(lines) + "\n").encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path.startswith("/seg_") and self.path.endswith(".ts"):
                    idx = int(self.path[5:7])
                    with lock:
                        in_flight += 1
                        if in_flight > max_in_flight:
                            max_in_flight = in_flight
                        if len(early_indices) < 4:
                            early_indices.append(idx)
                    try:
                        time.sleep(0.06)
                        self.send_response(200)
                        self.send_header("Content-Type", "video/mp2t")
                        self.send_header("Content-Length", str(len(seg_data)))
                        self.end_headers()
                        self.wfile.write(seg_data)
                    finally:
                        with lock:
                            in_flight -= 1
                    return
                self.send_error(404)

        m_srv = ThreadedHTTPServer(("127.0.0.1", 0), SlowHlsHandler)
        threading.Thread(target=m_srv.serve_forever, daemon=True).start()
        m_url = f"http://127.0.0.1:{m_srv.server_address[1]}"

        max_active_slots = 0

        def on_segs(states):
            nonlocal max_active_slots
            active_now = sum(1 for s in states if s.get("state") == "active")
            if active_now > max_active_slots:
                max_active_slots = active_now

        try:
            dl = streamcatch.MultiHostDownloader(max_connections_per_job="auto", max_connections_per_host=16)
            ctrl = streamcatch.AdaptiveConcurrencyController(requested="auto", hard_max=32)
            ctrl.apply_external_cap(4, "Auto-limited to 4 concurrent segments")
            segs = [{"url": f"{m_url}/seg_{i:02d}.ts", "sequence": i} for i in range(num_segs)]
            dest = self.work / "strict_out.ts"
            dl.download_segments(segs, dest, connections="auto", on_segments=on_segs, job_ctrl=ctrl)
            self.assertLessEqual(max_in_flight, 4, f"HTTP concurrency exceeded limit 4: {max_in_flight}")
            self.assertLessEqual(max_active_slots, 4, f"Progress bar active chunks exceeded limit 4: {max_active_slots}")
            self.assertTrue(any(i == 0 for i in early_indices), f"Expected start chunk in first wave: {early_indices}")
            self.assertTrue(any(i >= num_segs // 2 for i in early_indices), f"Expected middle chunk in first wave: {early_indices}")
        finally:
            m_srv.shutdown()
            m_srv.server_close()

    def test_running_job_exposes_retrieved_meta_and_live_metadata_edit_before_mux(self):
        import streamcatch

        v_src = self.work / "live_edit_v.mp4"
        a_src = self.work / "live_edit_a.m4a"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=1.5:size=160x120:rate=15",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(v_src),
            ],
            check=True,
        )
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5",
                "-c:a", "aac", "-movflags", "+faststart", str(a_src),
            ],
            check=True,
        )
        v_bytes = v_src.read_bytes()
        a_bytes = a_src.read_bytes()
        sub_bytes = b"WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello world\n"
        gate_release = threading.Event()
        entered_download = threading.Event()

        class GatedHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_HEAD(self):
                if self.path == "/v.mp4":
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(v_bytes)))
                    self.end_headers()
                    return
                self.send_error(404)

            def do_GET(self):
                if self.path == "/v.mp4":
                    entered_download.set()
                    gate_release.wait(timeout=8)
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp4")
                    self.send_header("Content-Length", str(len(v_bytes)))
                    self.end_headers()
                    self.wfile.write(v_bytes)
                    return
                if self.path == "/a.m4a":
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/mp4")
                    self.send_header("Content-Length", str(len(a_bytes)))
                    self.end_headers()
                    self.wfile.write(a_bytes)
                    return
                if self.path == "/s.vtt":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/vtt")
                    self.send_header("Content-Length", str(len(sub_bytes)))
                    self.end_headers()
                    self.wfile.write(sub_bytes)
                    return
                self.send_error(404)

        m_srv = ThreadedHTTPServer(("127.0.0.1", 0), GatedHandler)
        threading.Thread(target=m_srv.serve_forever, daemon=True).start()
        m_url = f"http://127.0.0.1:{m_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"

        try:
            st, created = api_request(base, "POST", "/jobs", body={
                "container": "mkv",
                "filename": "Initial Name",
                "connections": 1,
                "video": {"url": f"{m_url}/v.mp4", "type": "progressive"},
                "audio": [{"url": f"{m_url}/a.m4a", "type": "progressive", "language": "eng", "title": "Old Audio"}],
                "subtitles": [{"url": f"{m_url}/s.vtt", "format": "vtt", "language": "eng", "title": "Old Sub"}],
                "videoLanguage": "eng",
                "metadata": {
                    "stripExisting": True,
                    "title": "Initial Title",
                    "videoTitle": "Old Video",
                    "sourceUrl": "https://site.example/ep1",
                    "embedSourceUrl": True,
                },
                "resolvedMeta": {
                    "kind": "show",
                    "showname": "Dexter",
                    "season": 4,
                    "episode": 1,
                    "episodename": "Living the Dream",
                    "titles": {"eng": "Dexter", "ger": "Dexter"},
                    "episodeTitles": {"eng": "Living the Dream", "ger": "Ein Traum wird wahr"},
                    "source": "tvmaze",
                },
            })
            self.assertEqual(st, 201)
            job_id = created["job"]["id"]
            self.assertTrue(entered_download.wait(timeout=5), "download did not start")

            # Verify running job exposes retrieved metadata and stream metadata
            _, listing = api_request(base, "GET", "/jobs")
            running = next(x for x in listing["jobs"] if x["id"] == job_id)
            self.assertTrue(running.get("metadataEditable"))
            self.assertEqual(running["resolvedMeta"]["showname"], "Dexter")
            self.assertEqual(running["metadata"]["title"], "Initial Title")
            self.assertEqual(running["audioTracks"][0]["title"], "Old Audio")

            # Edit metadata live while downloading!
            st_edit, edited = api_request(base, "POST", f"/jobs/{job_id}/metadata", body={
                "filename": "Dexter - S04E01 Edited",
                "videoLanguage": "deu",
                "metadata": {
                    "title": "Dexter - S04E01 - Ein Traum wird wahr",
                    "videoTitle": "Dexter 1080p",
                    "comment": "Live edited note",
                },
                "audioTracks": [{"index": 0, "language": "deu", "title": "Ein Traum wird wahr"}],
                "subtitleTracks": [{"index": 0, "language": "deu", "title": "Deutsch SDH"}],
            })
            self.assertEqual(st_edit, 200)
            self.assertEqual(edited["job"]["filename"], "Dexter - S04E01 Edited")
            self.assertEqual(edited["job"]["audioTracks"][0]["title"], "Ein Traum wird wahr")

            gate_release.set()
            deadline = time.time() + 15
            done_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] in ("done", "failed", "cancelled"):
                    done_job = j
                    break
                time.sleep(0.1)
            self.assertEqual(done_job["state"], "done", f"job failed: {done_job.get('error')}")
            self.assertIn("Dexter - S04E01 Edited.mkv", done_job["outputPath"])
            self.assertFalse(done_job.get("metadataEditable"))

            probe = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", done_job["outputPath"],
            ], text=True))
            fmt_tags = {k.lower(): v for k, v in (probe.get("format", {}).get("tags") or {}).items()}
            self.assertEqual(fmt_tags.get("title"), "Dexter - S04E01 - Ein Traum wird wahr")
            v_tags = {k.lower(): v for k, v in next(s for s in probe["streams"] if s["codec_type"] == "video").get("tags", {}).items()}
            a_tags = {k.lower(): v for k, v in next(s for s in probe["streams"] if s["codec_type"] == "audio").get("tags", {}).items()}
            s_tags = {k.lower(): v for k, v in next(s for s in probe["streams"] if s["codec_type"] == "subtitle").get("tags", {}).items()}
            self.assertEqual(v_tags.get("language"), "deu")
            self.assertEqual(v_tags.get("title"), "Dexter 1080p")
            self.assertEqual(a_tags.get("language"), "deu")
            self.assertEqual(a_tags.get("title"), "Ein Traum wird wahr")
            self.assertEqual(s_tags.get("language"), "deu")
            self.assertEqual(s_tags.get("title"), "Deutsch SDH")

            # Editing after completion is rejected with 409
            st_late, _ = api_request(base, "POST", f"/jobs/{job_id}/metadata", body={"filename": "Too Late"})
            self.assertEqual(st_late, 409)
        finally:
            gate_release.set()
            srv.shutdown()
            srv.server_close()
            m_srv.shutdown()
            m_srv.server_close()

    def test_probe_progressive_uses_bounded_range_request_for_internals(self):
        import streamcatch

        src = self.work / "prog_probe.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
                str(src),
            ],
            check=True,
        )
        # Pad file to 2 MiB so a full GET would be visibly larger than a bounded 512 KiB range probe
        raw_mp4 = src.read_bytes()
        padded = raw_mp4 + (b"\x00" * max(0, 2 * 1024 * 1024 - len(raw_mp4)))
        seen_ranges: list[str] = []
        bytes_sent = 0

        class RangeProbeHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                nonlocal bytes_sent
                rng = self.headers.get("Range")
                seen_ranges.append(rng or "FULL")
                if rng and rng.startswith("bytes="):
                    lo_s, hi_s = rng[6:].split("-", 1)
                    lo = int(lo_s)
                    hi = min(len(padded) - 1, int(hi_s) if hi_s else len(padded) - 1)
                    chunk = padded[lo:hi + 1]
                    bytes_sent += len(chunk)
                    self.send_response(206)
                    self.send_header("Content-Type", "video/mp4")
                    self.send_header("Content-Range", f"bytes {lo}-{hi}/{len(padded)}")
                    self.send_header("Content-Length", str(len(chunk)))
                    self.end_headers()
                    self.wfile.write(chunk)
                    return
                bytes_sent += len(padded)
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(padded)))
                self.end_headers()
                self.wfile.write(padded)

        m_srv = ThreadedHTTPServer(("127.0.0.1", 0), RangeProbeHandler)
        threading.Thread(target=m_srv.serve_forever, daemon=True).start()
        m_url = f"http://127.0.0.1:{m_srv.server_address[1]}"
        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        try:
            res = app.probe_url(f"{m_url}/movie.mp4", probe_sample=True)
            self.assertTrue(res.get("ok"))
            self.assertEqual(res.get("sizeBytes"), len(padded))
            self.assertTrue(all(r.startswith("bytes=0-") for r in seen_ranges), f"Expected only bounded Range requests, saw {seen_ranges}")
            self.assertLessEqual(bytes_sent, 524288, f"Probe downloaded too many bytes: {bytes_sent}")
            mi = res.get("mediaInfo") or {}
            self.assertEqual(mi.get("vcodec"), "h264")
            self.assertEqual(mi.get("acodec"), "aac")
            self.assertTrue(mi.get("hasVideo"))
            self.assertGreater(mi.get("durationSeconds", 0), 1.0)
        finally:
            m_srv.shutdown()
            m_srv.server_close()

    def test_clean_lookup_query_strips_site_suffix_so_episode_titles_are_never_polluted(self):
        import streamcatch

        # Tab titles with trailing site suffix like "Dexter Staffel 4 Episode 5 - ExampleStream (E.to)"
        # must NOT treat the website name as the episode title!
        show, year, season, ep, ep_title = streamcatch._clean_lookup_query(
            "Dexter Staffel 4 Episode 5 - ExampleStream (E.to)",
            page_url="https://examplestream.to/serie/dexter/staffel-4/episode-5",
        )
        self.assertEqual(show, "Dexter")
        self.assertEqual(season, 4)
        self.assertEqual(ep, 5)
        self.assertEqual(ep_title, "", f"Website brand leaked into ep_title: {ep_title!r}")

        # Real episode title separated cleanly before site brand is preserved
        show2, _, s2, e2, ep2 = streamcatch._clean_lookup_query(
            "Dexter S04E01 - Living the Dream | ExampleStream",
            page_url="https://examplestream.to/watch/dexter",
        )
        self.assertEqual(show2, "Dexter")
        self.assertEqual((s2, e2), (4, 1))
        self.assertEqual(ep2, "Living the Dream")

    def test_temp_first_download_resolves_meta_and_ffprobe_in_parallel_respects_manual_edits_and_renames_on_done(self):
        import streamcatch

        src = self.work / "temp_first_src.mp4"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=1.5:size=320x240:rate=15",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
                str(src),
            ],
            check=True,
        )
        mp4_bytes = src.read_bytes()
        gate_release = threading.Event()
        entered_download = threading.Event()

        class GatedProgHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_HEAD(self):
                self.send_response(200)
                self.send_header("Content-Length", str(len(mp4_bytes)))
                self.end_headers()

            def do_GET(self):
                entered_download.set()
                gate_release.wait(timeout=8)
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(mp4_bytes)))
                self.end_headers()
                self.wfile.write(mp4_bytes)

        m_srv = ThreadedHTTPServer(("127.0.0.1", 0), GatedProgHandler)
        threading.Thread(target=m_srv.serve_forever, daemon=True).start()
        m_url = f"http://127.0.0.1:{m_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"

        try:
            # Start immediately with temporary placeholder name + metadataQuery (offline local) + templateSpec
            st, created = api_request(base, "POST", "/jobs", body={
                "container": "mkv",
                "filename": "temp-download",
                "connections": 1,
                "video": {"url": f"{m_url}/ep1.mp4", "type": "progressive"},
                "metadataQuery": {
                    "title": "Dexter S04E01 - Living the Dream",
                    "online": False,
                },
                "templateSpec": {
                    "filenameTemplate": "{showname} - S{season:00}E{episode:00} ({vcodec}).{channels}.{ext}",
                    "defaultVideoLanguage": "deu",
                    "defaultAudioLanguages": ["deu"],
                },
                "metadata": {
                    "stripExisting": True,
                    "sourceUrl": "https://site.example/dexter/4/1",
                    "embedSourceUrl": True,
                },
            })
            self.assertEqual(st, 201)
            job_id = created["job"]["id"]
            self.assertTrue(entered_download.wait(timeout=5))

            # Wait briefly for parallel metadataQuery to finish while download is still gated
            deadline_meta = time.time() + 4
            running = None
            while time.time() < deadline_meta:
                _, listing = api_request(base, "GET", "/jobs")
                running = next(x for x in listing["jobs"] if x["id"] == job_id)
                if running.get("metadataStatus") == "ready":
                    break
                time.sleep(0.05)
            self.assertEqual(running.get("metadataStatus"), "ready")
            self.assertTrue(running.get("tempFile", "").startswith(".streamcatch-"))
            # Final file must NOT exist on disk while still downloading!
            self.assertEqual(list(self.out_dir.glob("*.mkv")), [])
            self.assertEqual(running["videoLanguage"], "deu")
            self.assertEqual(running["videoAudioLanguage"], "deu")
            self.assertEqual(running["videoAudioTitle"], "Living the Dream")

            # Manually override videoAudioTitle while downloading — subsequent first-block ffprobe must NOT overwrite it!
            st_e, _ = api_request(base, "POST", f"/jobs/{job_id}/metadata", body={
                "videoAudioTitle": "Custom German Title",
            })
            self.assertEqual(st_e, 200)

            gate_release.set()
            deadline = time.time() + 15
            done_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] in ("done", "failed", "cancelled"):
                    done_job = j
                    break
                time.sleep(0.1)
            self.assertEqual(done_job["state"], "done", f"job failed: {done_job.get('error')}")
            # Filename was re-rendered with first-block ffprobe {vcodec} (h264) & {channels} (1.0) and renamed only after completion!
            out_path = Path(done_job["outputPath"])
            self.assertTrue(out_path.exists())
            self.assertIn("Dexter - S04E01 (h264).1.0.mkv", out_path.name)
            # No leftover .part files
            self.assertEqual(list(self.out_dir.glob(".streamcatch-*.part.*")), [])

            probe = json.loads(subprocess.check_output([
                "ffprobe", "-v", "error", "-show_streams", "-of", "json", str(out_path),
            ], text=True))
            a_tags = {k.lower(): v for k, v in next(s for s in probe["streams"] if s["codec_type"] == "audio").get("tags", {}).items()}
            self.assertEqual(a_tags.get("language"), "deu")
            self.assertEqual(a_tags.get("title"), "Custom German Title")
        finally:
            gate_release.set()
            srv.shutdown()
            srv.server_close()
            m_srv.shutdown()
            m_srv.server_close()

    def test_clean_lookup_query_strips_watch_prefix_and_release_clutter_and_blocks_unrelated_imdb(self):
        import streamcatch

        show, year, season, ep, ep_title = streamcatch._clean_lookup_query(
            "Watch Dexter.S05E01.Auf.Wiedersehen.Rita.Bennett.GERMAN.AC3.720p.BluRay.x264-GRP",
            page_url="https://host.example/xbekc1bffgu2",
        )
        self.assertEqual(show, "Dexter")
        self.assertEqual((season, ep), (5, 1))
        self.assertEqual(ep_title, "Auf Wiedersehen Rita Bennett")

        self.assertFalse(streamcatch._imdb_title_matches("Dexter", "You Better Watch Out"))
        self.assertTrue(streamcatch._imdb_title_matches("Dexter", "Dexter"))
        self.assertTrue(streamcatch._imdb_title_matches("Die Hard", "Die Hard"))

    def test_wikidata_episode_picker_disambiguates_common_title_using_show_and_season_episode(self):
        import streamcatch

        calls: list[str] = []

        def fake_get_json(url: str, timeout: float = 4.0):
            calls.append(url)
            if "list=search" in url and "Beauty" in url and "Dexter" in url:
                return {
                    "query": {
                        "search": [
                            {"title": "Q179673"},
                            {"title": "Q21694016"},
                        ]
                    }
                }
            if "action=wbgetentities" in url:
                return {
                    "entities": {
                        "Q179673": {
                            "labels": {"en": {"value": "Beauty and the Beast"}, "de": {"value": "Die Schöne und das Biest"}},
                            "descriptions": {"en": {"value": "1991 animated film directed by Gary Trousdale"}},
                        },
                        "Q21694016": {
                            "labels": {"en": {"value": "Beauty and the Beast"}, "de": {"value": "Der Mörder und das Biest"}, "it": {"value": "La bella e la bestia"}},
                            "descriptions": {"en": {"value": "episode of Dexter (S5 E4)"}, "de": {"value": "Folge von Dexter"}},
                        },
                    }
                }
            return None

        orig = streamcatch._http_get_json
        streamcatch._http_get_json = fake_get_json
        try:
            loc = streamcatch._lookup_wikidata_episode_labels("Dexter", "Beauty and the Beast", season=5, episode=4)
            self.assertEqual(loc.get("ger"), "Der Mörder und das Biest")
            self.assertEqual(loc.get("deu"), "Der Mörder und das Biest")
            self.assertEqual(loc.get("eng"), "Beauty and the Beast")
            self.assertEqual(loc.get("ita"), "La bella e la bestia")
        finally:
            streamcatch._http_get_json = orig

    def test_recompute_job_metadata_updates_episode_filename_even_without_preset_or_custom_template(self):
        import streamcatch

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        job_id = "ep_fn_test"
        payload = {
            "filename": "Dexter S05E04 Der Moerder und das Biest",
            "container": "mkv",
            "metadata": {"stripExisting": True, "title": "Dexter S05E04 Der Moerder und das Biest"},
            "templateSpec": {
                "domain": "host.example",
                "filenameTemplate": "",
                "defaultVideoLanguage": "deu",
                "defaultAudioLanguages": ["deu"],
            },
            "resolvedMeta": {
                "ok": True,
                "kind": "show",
                "name": "Dexter",
                "showname": "Dexter",
                "season": 5,
                "episode": 4,
                "episodename": "Beauty and the Beast",
                "titles": {"eng": "Dexter", "ger": "Dexter", "deu": "Dexter"},
                "episodeTitles": {"eng": "Beauty and the Beast", "ger": "Der Mörder und das Biest", "deu": "Der Mörder und das Biest"},
            },
        }
        with app._lock:
            app._jobs[job_id] = {"id": job_id, "state": "downloading", "filename": payload["filename"], "container": "mkv", "host": "host.example"}
            app._job_payloads[job_id] = payload
            app._job_user_edited[job_id] = set()
            app._recompute_job_metadata_locked(job_id)
            updated = dict(app._jobs[job_id])

        self.assertEqual(updated["filename"], "Dexter - S05E04")
        self.assertEqual(updated["videoAudioLanguage"], "deu")
        self.assertEqual(updated["videoAudioTitle"], "Der Mörder und das Biest")

        # Global preset branch.filename ({Showname} - S{season:00}E{episode:00}) MUST beat globalFilenameTemplate fallback,
        # while an explicit domainFilenameTemplate still overrides the preset.
        job_id2 = "ep_preset_prec"
        payload2 = {
            "filename": "Dexter S03E05",
            "container": "mkv",
            "metadata": {"stripExisting": True, "title": "Dexter S03E05"},
            "templateSpec": {
                "domain": "host.example",
                "domainFilenameTemplate": "",
                "globalFilenameTemplate": "{show} - S{season}E{episode:00}.{ext}",
                "show": {"filename": "{Showname} - S{season:00}E{episode:00}"},
            },
            "resolvedMeta": {
                "ok": True,
                "kind": "show",
                "name": "Dexter",
                "showname": "Dexter",
                "season": 3,
                "episode": 5,
                "episodename": "Turning Biminese",
            },
        }
        with app._lock:
            app._jobs[job_id2] = {"id": job_id2, "state": "downloading", "filename": payload2["filename"], "container": "mkv", "host": "host.example"}
            app._job_payloads[job_id2] = payload2
            app._job_user_edited[job_id2] = set()
            app._recompute_job_metadata_locked(job_id2)
            updated2 = dict(app._jobs[job_id2])
        self.assertEqual(updated2["filename"], "Dexter - S03E05")

        payload2["templateSpec"]["domainFilenameTemplate"] = "{show} {season:00}x{episode:00}"
        with app._lock:
            app._recompute_job_metadata_locked(job_id2)
            updated3 = dict(app._jobs[job_id2])
        self.assertEqual(updated3["filename"], "Dexter 03x05")

    def test_pause_and_resume_preserves_completed_segments_and_finishes_cleanly(self):
        import streamcatch

        # Build a real 1.5s TS segment so FFmpeg can mux the resumed output cleanly
        ts_path = self.work / "pause_seg.ts"
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc=duration=0.4:size=160x120:rate=15",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-f", "mpegts",
                str(ts_path),
            ],
            check=True,
        )
        seg_bytes = ts_path.read_bytes()
        num_segs = 12
        req_counts: dict[int, int] = {}
        rc_lock = threading.Lock()

        class PausableHlsHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path == "/media.m3u8":
                    lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:1", "#EXT-X-MEDIA-SEQUENCE:0"]
                    for i in range(num_segs):
                        lines.append("#EXTINF:0.4,")
                        lines.append(f"/seg_{i:02d}.ts")
                    lines.append("#EXT-X-ENDLIST")
                    body = ("\n".join(lines) + "\n").encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path.startswith("/seg_") and self.path.endswith(".ts"):
                    idx = int(self.path[5:7])
                    with rc_lock:
                        req_counts[idx] = req_counts.get(idx, 0) + 1
                    time.sleep(0.12)
                    self.send_response(200)
                    self.send_header("Content-Type", "video/mp2t")
                    self.send_header("Content-Length", str(len(seg_bytes)))
                    self.end_headers()
                    try:
                        self.wfile.write(seg_bytes)
                    except OSError:
                        pass
                    return
                self.send_error(404)

        m_srv = ThreadedHTTPServer(("127.0.0.1", 0), PausableHlsHandler)
        threading.Thread(target=m_srv.serve_forever, daemon=True).start()
        m_url = f"http://127.0.0.1:{m_srv.server_address[1]}"

        app = streamcatch.CompanionApp(output_dir=self.out_dir, max_concurrent_jobs=2)
        srv = streamcatch.create_http_server("127.0.0.1", 0, app)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{srv.server_address[1]}"

        try:
            st, created = api_request(base, "POST", "/jobs", body={
                "container": "mkv",
                "filename": "Pausable Episode",
                "connections": 2,
                "video": {"url": f"{m_url}/media.m3u8", "type": "hls"},
            })
            self.assertEqual(st, 201)
            job_id = created["job"]["id"]

            # Wait until at least 2 segments complete, then PAUSE
            deadline_start = time.time() + 6
            while time.time() < deadline_start:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["segmentsDone"] >= 2:
                    break
                time.sleep(0.05)
            st_p, r_p = api_request(base, "POST", f"/jobs/{job_id}/pause", body={})
            self.assertEqual(st_p, 200)
            self.assertEqual(r_p["job"]["state"], "paused")

            time.sleep(0.35)
            _, listing_p1 = api_request(base, "GET", "/jobs")
            paused_done_1 = next(x for x in listing_p1["jobs"] if x["id"] == job_id)["segmentsDone"]
            time.sleep(0.35)
            _, listing_p2 = api_request(base, "GET", "/jobs")
            j_p2 = next(x for x in listing_p2["jobs"] if x["id"] == job_id)
            self.assertEqual(j_p2["state"], "paused")
            self.assertEqual(j_p2["segmentsDone"], paused_done_1, "Paused job must not keep downloading segments")

            # RESUME and wait for completion
            st_r, r_r = api_request(base, "POST", f"/jobs/{job_id}/resume", body={})
            self.assertEqual(st_r, 200)
            self.assertEqual(r_r["job"]["state"], "downloading")

            deadline = time.time() + 20
            done_job = None
            while time.time() < deadline:
                _, listing = api_request(base, "GET", "/jobs")
                j = next(x for x in listing["jobs"] if x["id"] == job_id)
                if j["state"] in ("done", "failed", "cancelled"):
                    done_job = j
                    break
                time.sleep(0.1)
            self.assertEqual(done_job["state"], "done", f"resumed job failed: {done_job.get('error')}")
            self.assertTrue(Path(done_job["outputPath"]).exists())
            # Completed segment 0 must not have been re-downloaded after resume
            self.assertEqual(req_counts.get(0), 1, f"Completed segment 0 was re-downloaded: {req_counts}")
            # Speed history is populated as a bounded list of non-negative ints and includes a 0 dip on pause
            hist = done_job.get("speedHistory")
            self.assertIsInstance(hist, list)
            self.assertGreaterEqual(len(hist), 2)
            self.assertLessEqual(len(hist), 60)
            self.assertTrue(all(isinstance(v, int) and v >= 0 for v in hist))
            self.assertIn(0, hist, "expected 0 throughput sample recorded when paused")
            self.assertTrue(any(v > 0 for v in hist), "expected positive throughput samples during download")
        finally:
            srv.shutdown()
            srv.server_close()
            m_srv.shutdown()
            m_srv.server_close()


if __name__ == "__main__":
    unittest.main()
