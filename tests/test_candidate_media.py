import io
import os
import subprocess
import sys
import tempfile
import traceback
import types
import unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image
from automation.candidate_analysis.http_download import _download_http_file_streaming
from automation.candidate_analysis.media import create_local_whisper_model, download_http_file, extract_audio_with_ffmpeg, normalize_image_as_jpeg, obtain_transcript, transcribe_media, transcribe_media_bounded, upload_cover_from_url
def write_png(path):
    Image.new("RGBA", (2, 2), (20, 40, 60, 128)).save(path, "PNG")
class BytesResponse(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *_): self.close()
class PartialResponse(BytesResponse):
    def read(self, *_):
        if hasattr(self, "started"):
            raise OSError("stream failed")
        self.started = True
        return b"partial"
class ChunkResponse(BytesResponse):
    def read(self, _size=-1):
        return super().read(1)
class CandidateMediaTests(unittest.TestCase):
    def test_normalize_png_creates_real_rgb_jpeg(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "cover.png"
            output = Path(folder) / "cover.jpg"
            write_png(source)
            normalize_image_as_jpeg(source, output)
            self.assertEqual(output.read_bytes()[:2], b"\xff\xd8")
            with Image.open(output) as image:
                self.assertEqual((image.format, image.mode), ("JPEG", "RGB"))

    def test_normalize_damaged_image_reports_source(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "broken.png"
            source.write_bytes(b"not an image")
            with self.assertRaisesRegex(ValueError, "broken.png.*cannot"):
                normalize_image_as_jpeg(source, Path(folder) / "cover.jpg")

    def test_download_http_file_uses_stdlib_without_network(self):
        response = BytesResponse(b"video bytes")
        with tempfile.TemporaryDirectory() as folder, patch("urllib.request.urlopen", return_value=response) as urlopen:
            destination = Path(folder) / "video.mp4"
            result = _download_http_file_streaming("https://media.example/video.mp4", destination, timeout_seconds=7)
            self.assertEqual(destination.read_bytes(), b"video bytes")
        self.assertEqual(result, destination)
        urlopen.assert_called_once_with("https://media.example/video.mp4", timeout=7)

    def test_download_rejects_non_http_and_reports_download_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(ValueError, "http"):
                _download_http_file_streaming("file:///secret", Path(folder) / "file")
            with self.assertRaisesRegex(ValueError, "http"):
                _download_http_file_streaming("https:///missing-host", Path(folder) / "file")
            secret_url = "https://alice:secret@example.test/signed/path-token/video?query-token=1#fragment"
            upstream_error = OSError(f"socket failed for {secret_url}")
            with patch("urllib.request.urlopen", side_effect=upstream_error):
                with self.assertRaises(RuntimeError) as caught:
                    _download_http_file_streaming(secret_url, Path(folder) / "file")
            error = caught.exception
            rendered = str(error) + repr(error) + "".join(traceback.format_exception(error))
            for forbidden in ("alice", "secret", "path-token", "query-token", "fragment"):
                self.assertNotIn(forbidden, rendered)
            for expected in ("example.test", "OSError"):
                self.assertIn(expected, rendered)
            self.assertEqual((error.__cause__, error.__context__), (None, None))

    def test_download_failure_removes_partial_file_without_masking_error(self):
        with tempfile.TemporaryDirectory() as folder:
            destination = Path(folder) / "partial.bin"
            with patch("urllib.request.urlopen", return_value=PartialResponse()), self.assertRaisesRegex(RuntimeError, "OSError"):
                _download_http_file_streaming("https://example.test/file", destination)
            self.assertFalse(destination.exists())
            with patch("urllib.request.urlopen", return_value=PartialResponse()), patch.object(Path, "unlink", side_effect=PermissionError("cleanup-sensitive-detail")) as unlink:
                with self.assertRaisesRegex(RuntimeError, "OSError") as caught:
                    _download_http_file_streaming("https://example.test/file", destination)
            unlink.assert_called_once_with(missing_ok=True)
            self.assertNotIn("cleanup-sensitive-detail", str(caught.exception))

    def test_download_enforces_byte_limit_and_removes_partial_file(self):
        with tempfile.TemporaryDirectory() as folder:
            destination = Path(folder) / "oversized.bin"
            with patch("urllib.request.urlopen", return_value=BytesResponse(b"123456")):
                with self.assertRaisesRegex(RuntimeError, "DOWNLOAD_TOO_LARGE"):
                    _download_http_file_streaming(
                        "https://example.test/file", destination, max_bytes=5,
                    )
            self.assertFalse(destination.exists())

    def test_download_enforces_total_wall_clock_deadline(self):
        ticks = iter([0.0, 0.0, 4.0])
        with tempfile.TemporaryDirectory() as folder:
            destination = Path(folder) / "slow.bin"
            with patch("urllib.request.urlopen", return_value=ChunkResponse(b"12")):
                with self.assertRaisesRegex(RuntimeError, "DOWNLOAD_TIMEOUT"):
                    _download_http_file_streaming(
                        "https://example.test/file", destination,
                        deadline_seconds=3, clock=lambda: next(ticks),
                    )
            self.assertFalse(destination.exists())

    def test_download_worker_has_a_real_hard_timeout_and_hides_url(self):
        secret_url = "https://media.example/private-signed-token"
        def blocked(*_args, **_kwargs):
            raise subprocess.TimeoutExpired("private-command", 120, output=secret_url)
        with tempfile.TemporaryDirectory() as folder:
            destination = Path(folder) / "blocked.bin"
            with self.assertRaisesRegex(RuntimeError, "DOWNLOAD_TIMEOUT") as caught:
                download_http_file(
                    secret_url, destination, run=blocked,
                    python_executable="C:/Python311/python.exe",
                    project_root=Path(__file__).resolve().parents[1],
                )
            self.assertFalse(destination.exists())
        self.assertNotIn("private-signed-token", str(caught.exception))

    def test_download_worker_kills_a_real_blocked_process(self):
        with tempfile.TemporaryDirectory() as folder:
            project = Path(folder) / "project"
            helper = project / "automation/download_candidate_media.py"
            helper.parent.mkdir(parents=True)
            helper.write_text("import time\ntime.sleep(60)\n", encoding="utf-8")
            destination = Path(folder) / "blocked.bin"
            with self.assertRaisesRegex(RuntimeError, "DOWNLOAD_TIMEOUT"):
                download_http_file(
                    "https://example.test/never-read", destination,
                    python_executable=sys.executable, project_root=project,
                    deadline_seconds=0.1,
                )
            self.assertFalse(destination.exists())

    def test_download_worker_never_deletes_a_preexisting_destination(self):
        calls = []
        with tempfile.TemporaryDirectory() as folder:
            destination = Path(folder) / "existing.bin"
            destination.write_bytes(b"owned by caller")
            with self.assertRaisesRegex(ValueError, "destination"):
                download_http_file(
                    "https://example.test/file", destination,
                    run=lambda *args, **kwargs: calls.append((args, kwargs)),
                    project_root=Path(__file__).resolve().parents[1],
                )
            self.assertEqual(destination.read_bytes(), b"owned by caller")
        self.assertEqual(calls, [])

    def test_upload_cover_uses_real_jpeg_and_always_cleans_temp(self):
        temp_folders = []
        def download_png(_url, destination):
            temp_folders.append(Path(destination).parent)
            write_png(destination)
        def upload_jpeg(path):
            self.assertEqual(Path(path).read_bytes()[:2], b"\xff\xd8")
            with Image.open(path) as image:
                self.assertEqual(image.format, "JPEG")
            return "asset-token"
        result = upload_cover_from_url("https://media.example/cover.png", upload_jpeg, download=download_png)
        self.assertEqual(result, "asset-token")
        self.assertFalse(temp_folders[-1].exists())
        def fail_at(stage):
            def downloader(_url, destination):
                temp_folders.append(Path(destination).parent)
                if stage == "download":
                    raise RuntimeError("download failed")
                if stage == "decode":
                    Path(destination).write_bytes(b"broken")
                else:
                    write_png(destination)
            def uploader(_path):
                raise RuntimeError("upload failed")
            with self.assertRaises(Exception):
                upload_cover_from_url("https://media.example/cover", uploader, download=downloader)
            self.assertFalse(temp_folders[-1].exists())
        for stage in ("download", "decode", "upload"):
            with self.subTest(stage=stage):
                fail_at(stage)

    def test_upload_cover_returns_none_when_url_missing(self):
        self.assertIsNone(upload_cover_from_url("  ", lambda _: "unused"))

    def test_extract_audio_uses_whisper_ready_ffmpeg_arguments(self):
        calls = []
        def run(argv, **kwargs):
            calls.append((argv, kwargs))
            Path(argv[-1]).write_bytes(b"audio")
        extract_audio_with_ffmpeg("input.mp4", "speech.wav", run=run)
        argv, kwargs = calls[0]
        expected = [
            "ffmpeg", "-nostdin", "-y", "-i", "input.mp4", "-t", "3600",
            "-vn", "-ac", "1", "-ar", "16000", "speech.wav",
        ]
        self.assertEqual(argv, expected)
        self.assertEqual(kwargs["shell"], False)
        self.assertTrue(kwargs["check"])
        self.assertEqual(kwargs["timeout"], 300)
        self.assertIs(kwargs["stdout"], subprocess.DEVNULL)
        self.assertIs(kwargs["stderr"], subprocess.DEVNULL)

    def test_extract_audio_rejects_oversized_pcm_before_whisper(self):
        with tempfile.TemporaryDirectory() as folder:
            audio = Path(folder) / "speech.wav"

            def create_oversized(_argv, **_options):
                audio.write_bytes(b"123456")

            with self.assertRaisesRegex(RuntimeError, "AUDIO_TOO_LARGE"):
                extract_audio_with_ffmpeg(
                    "input.mp4", audio, run=create_oversized, max_audio_bytes=5,
                )

    def test_extract_audio_timeout_is_bounded_and_sanitized(self):
        secret = "https://signed.example/private-token"
        timeout = subprocess.TimeoutExpired(["ffmpeg", secret], 300)
        with self.assertRaisesRegex(RuntimeError, "FFMPEG_TIMEOUT") as caught:
            extract_audio_with_ffmpeg(
                "input.mp4", "speech.wav",
                run=lambda *_args, **_kwargs: (_ for _ in ()).throw(timeout),
            )
        self.assertNotIn(secret, str(caught.exception))

    def test_extract_audio_reports_ffmpeg_failure(self):
        failure = subprocess.CalledProcessError(1, ["ffmpeg"], stderr="bad codec")
        with self.assertRaisesRegex(RuntimeError, "input.mp4.*CalledProcessError") as caught:
            extract_audio_with_ffmpeg("input.mp4", "speech.wav", run=lambda *_a, **_k: (_ for _ in ()).throw(failure))
        self.assertNotIn("bad codec", str(caught.exception))

    def test_whisper_factory_uses_fixed_local_configuration(self):
        calls = []
        fake_module = types.SimpleNamespace(WhisperModel=lambda *args, **kwargs: calls.append((args, kwargs)) or "model")
        with patch.dict(sys.modules, {"faster_whisper": fake_module}):
            self.assertEqual(create_local_whisper_model(), "model")
        self.assertEqual(calls, [(('small',), {'device': 'cpu', 'compute_type': 'int8'})])
        with patch.dict(sys.modules, {"faster_whisper": None}):
            with self.assertRaisesRegex(RuntimeError, "faster-whisper"):
                create_local_whisper_model()

    def test_transcribe_media_joins_segments_and_cleans_temp(self):
        temp_folders = []

        def download(_url, destination):
            temp_folders.append(Path(destination).parent)
            Path(destination).write_bytes(b"video")
        def extract(_media, audio):
            Path(audio).write_bytes(b"audio")
        segments = [types.SimpleNamespace(text=" first "), types.SimpleNamespace(text="second")]
        model = types.SimpleNamespace(transcribe=lambda _path: (segments, {}))
        result = transcribe_media("https://media.example/video", download=download,
                                  extract_audio_file=extract, whisper_model_factory=lambda: model)
        self.assertEqual(result, "first\nsecond")
        self.assertFalse(temp_folders[0].exists())

    def assert_transcribe_failure_cleans_temp(self, failure_stage):
        folders = []
        def download(_url, destination):
            folders.append(Path(destination).parent)
            if failure_stage == "download":
                raise RuntimeError("download failed")
            Path(destination).write_bytes(b"video")
        def extract(_media, audio):
            if failure_stage == "extract":
                raise RuntimeError("extract failed")
            Path(audio).write_bytes(b"audio")
        model = types.SimpleNamespace(transcribe=lambda _path: (_ for _ in ()).throw(RuntimeError("model failed")))
        with self.assertRaisesRegex(RuntimeError, f"{failure_stage} failed"):
            transcribe_media("https://example.test/v", download=download, extract_audio_file=extract, whisper_model_factory=lambda: model)
        self.assertFalse(folders[-1].exists())

    def test_transcribe_media_empty_and_failure_cleanup(self):
        folders = []
        def download(_url, destination):
            folders.append(Path(destination).parent)
            Path(destination).write_bytes(b"video")
        def extract(_media, audio):
            Path(audio).write_bytes(b"audio")
        empty_model = types.SimpleNamespace(transcribe=lambda _path: ([], {}))
        self.assertEqual(transcribe_media("https://example.test/v", download=download, extract_audio_file=extract, whisper_model_factory=lambda: empty_model), "")
        self.assertFalse(folders[-1].exists())
        for stage in ("download", "extract", "model"):
            with self.subTest(stage=stage):
                self.assert_transcribe_failure_cleans_temp(stage)
        with self.assertRaisesRegex(ValueError, "http"):
            transcribe_media("file:///video", download=download)

    def test_bounded_transcription_uses_stdin_minimal_env_and_deadline(self):
        captured = {}
        completed = types.SimpleNamespace(returncode=0, stdout=" local transcript ", stderr="")

        def run(command, **options):
            captured.update(command=command, options=options)
            return completed

        with patch.dict("os.environ", {"TIKHUB_API_TOKEN": "secret"}, clear=False):
            with tempfile.TemporaryDirectory() as folder:
                result = transcribe_media_bounded(
                    "https://media.example/private-video", run=run,
                    python_executable="C:/Python311/python.exe",
                    project_root=Path(__file__).resolve().parents[1],
                    timeout_seconds=12, temporary_root=folder,
                )
                self.assertEqual(list(Path(folder).iterdir()), [])
        self.assertEqual(result, "local transcript")
        self.assertNotIn("private-video", " ".join(captured["command"]))
        self.assertEqual(captured["options"]["input"], "https://media.example/private-video")
        self.assertEqual(captured["options"]["timeout"], 12)
        self.assertNotIn("TIKHUB_API_TOKEN", captured["options"]["env"])
        self.assertIn("--work-directory", captured["command"])

    @unittest.skipUnless(os.name == "nt", "Windows process-tree cleanup contract")
    def test_real_transcription_timeout_kills_descendant_and_cleans_parent_temp(self):
        with tempfile.TemporaryDirectory() as folder:
            project = Path(folder) / "project"
            helper = project / "automation/transcribe_candidate_media.py"
            helper.parent.mkdir(parents=True)
            marker = Path(folder) / "descendant-finished.txt"
            child_code = (
                "import time,pathlib;time.sleep(2);"
                f"pathlib.Path({str(marker)!r}).write_text('alive')"
            )
            helper.write_text(
                "import subprocess,sys,time\n"
                f"subprocess.Popen([sys.executable,'-c',{child_code!r}])\n"
                "time.sleep(60)\n",
                encoding="utf-8",
            )
            temp_owner = Path(folder) / "owned-temp"
            temp_owner.mkdir()
            with self.assertRaisesRegex(RuntimeError, "TRANSCRIPTION_TIMEOUT"):
                transcribe_media_bounded(
                    "https://example.test/video", python_executable=sys.executable,
                    project_root=project, timeout_seconds=0.2,
                    temporary_root=temp_owner,
                )
            self.assertEqual(list(temp_owner.iterdir()), [])
            import time
            time.sleep(2.2)
            self.assertFalse(marker.exists())

    def test_bounded_transcription_timeout_does_not_leak_url(self):
        secret_url = "https://media.example/private-token"
        def timed_out(*_args, **_kwargs):
            raise subprocess.TimeoutExpired("private command", 1, output=secret_url)
        with self.assertRaisesRegex(RuntimeError, "TRANSCRIPTION_TIMEOUT") as caught:
            transcribe_media_bounded(
                secret_url, run=timed_out,
                python_executable="C:/Python311/python.exe",
                project_root=Path(__file__).resolve().parents[1], timeout_seconds=1,
            )
        self.assertNotIn("private-token", str(caught.exception))

    def test_obtain_transcript_prefers_native_and_marks_fallbacks(self):
        def must_not_run(_url):
            self.fail("native subtitle must bypass transcription")

        self.assertEqual(obtain_transcript(" native ", "https://x/v", must_not_run), ("native", "原生字幕（TikHub同次响应）"))
        self.assertEqual(obtain_transcript("", "https://x/v", lambda _: " local "), ("local", "本机转写（Whisper）"))
        self.assertEqual(obtain_transcript("", "https://x/v", lambda _: "  "), ("", "无可用字幕（待人工）"))
        self.assertEqual(obtain_transcript("", "", must_not_run), ("", "无可用字幕（待人工）"))


if __name__ == "__main__":
    unittest.main()
