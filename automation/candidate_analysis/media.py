import os
import subprocess
import sys
import tempfile
from pathlib import Path

from automation.candidate_analysis.http_download import (
    MAX_MEDIA_BYTES, download_http_file, is_http_url,
)
from automation.candidate_analysis.process_tree import run_worker_tree

MAX_TRANSCRIPT_CHARACTERS = 200_000
MAX_AUDIO_BYTES = 128 * 1024 * 1024
MAX_AUDIO_SECONDS = 3600
SAFE_ENV_NAMES = {
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA",
    "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC",
}


def normalize_image_as_jpeg(source_path, jpeg_path):
    source = Path(source_path)
    output = Path(jpeg_path)
    try:
        import pillow_heif
        from PIL import Image

        pillow_heif.register_heif_opener()
        with Image.open(source) as image:
            image.convert("RGB").save(output, format="JPEG")
    except Exception as error:
        raise ValueError(f"Image {source} cannot be converted to JPEG: {error}") from error
    return output


def upload_cover_from_url(
    cover_url, upload, *, download=download_http_file, temporary_root=None
):
    if not is_http_url(cover_url):
        return None
    with tempfile.TemporaryDirectory(dir=temporary_root) as folder:
        source = Path(folder) / "cover.source"
        jpeg = Path(folder) / "cover.jpg"
        download(cover_url, source)
        normalize_image_as_jpeg(source, jpeg)
        return upload(jpeg)


def extract_audio_with_ffmpeg(
    media_path, audio_path, *, run=subprocess.run, timeout_seconds=300,
    max_audio_bytes=MAX_AUDIO_BYTES,
):
    media = str(media_path)
    audio = str(audio_path)
    argv = [
        "ffmpeg", "-nostdin", "-y", "-i", media, "-t",
        str(MAX_AUDIO_SECONDS), "-vn", "-ac", "1", "-ar", "16000", audio,
    ]
    try:
        run(
            argv, shell=False, check=True, timeout=timeout_seconds,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("FFMPEG_TIMEOUT") from None
    except (OSError, subprocess.CalledProcessError) as error:
        raise RuntimeError(
            f"FFmpeg failed for {Path(media).name}: {type(error).__name__}"
        ) from None
    try:
        size = Path(audio).stat().st_size
    except OSError:
        raise RuntimeError("FFMPEG_OUTPUT_INVALID") from None
    if type(max_audio_bytes) is not int or not 0 < max_audio_bytes <= MAX_AUDIO_BYTES:
        raise ValueError("audio byte limit 无效")
    if size > max_audio_bytes:
        raise RuntimeError("AUDIO_TOO_LARGE")
    return Path(audio_path)


def create_local_whisper_model():
    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise RuntimeError(
            "faster-whisper dependency is required for local transcription"
        ) from error
    return WhisperModel("small", device="cpu", compute_type="int8")


def transcribe_media(
    media_url,
    *,
    download=download_http_file,
    extract_audio_file=extract_audio_with_ffmpeg,
    whisper_model_factory=create_local_whisper_model,
    temporary_root=None,
):
    if not is_http_url(media_url):
        raise ValueError("Media URL must use http or https")
    with tempfile.TemporaryDirectory(dir=temporary_root) as folder:
        media = Path(folder) / "media.bin"
        audio = Path(folder) / "speech.wav"
        download(media_url, media)
        extract_audio_file(media, audio)
        segments, _ = whisper_model_factory().transcribe(str(audio))
        transcript, characters = [], 0
        for segment in segments:
            text = segment.text.strip()
            if not text:
                continue
            characters += len(text) + bool(transcript)
            if characters > MAX_TRANSCRIPT_CHARACTERS:
                raise RuntimeError("TRANSCRIPT_TOO_LARGE")
            transcript.append(text)
        return "\n".join(transcript)


def _minimal_environment():
    return {
        name: value for name, value in os.environ.items()
        if name.upper() in SAFE_ENV_NAMES
    }


def transcribe_media_bounded(
    media_url, *, run=subprocess.run, python_executable=sys.executable,
    project_root=None, timeout_seconds=1800, temporary_root=None,
):
    if not is_http_url(media_url):
        raise ValueError("Media URL must use http or https")
    project = Path(project_root or Path(__file__).resolve().parents[2]).resolve()
    helper = project / "automation" / "transcribe_candidate_media.py"
    worker = run_worker_tree if run is subprocess.run else run
    try:
        with tempfile.TemporaryDirectory(
            dir=temporary_root, prefix="candidate-transcription-",
        ) as work_directory:
            completed = worker(
                [str(Path(python_executable)), str(helper),
                 "--work-directory", work_directory], cwd=project,
                env=_minimal_environment(), input=media_url, capture_output=True,
                text=True, timeout=timeout_seconds, shell=False,
            )
    except subprocess.TimeoutExpired:
        raise RuntimeError("TRANSCRIPTION_TIMEOUT") from None
    except OSError:
        raise RuntimeError("TRANSCRIPTION_START_FAILED") from None
    if completed.returncode != 0:
        raise RuntimeError("TRANSCRIPTION_FAILED")
    transcript = completed.stdout.strip()
    if len(transcript) > MAX_TRANSCRIPT_CHARACTERS:
        raise RuntimeError("TRANSCRIPT_TOO_LARGE")
    return transcript


def obtain_transcript(native_text, media_url, transcribe):
    native = (native_text or "").strip()
    if native:
        return native, "原生字幕（TikHub同次响应）"
    if not is_http_url(media_url):
        return "", "无可用字幕（待人工）"
    transcript = transcribe(media_url).strip()
    if transcript:
        return transcript, "本机转写（Whisper）"
    return "", "无可用字幕（待人工）"
