import argparse
import sys
import tempfile
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from automation.candidate_analysis.media import (
    MAX_TRANSCRIPT_CHARACTERS, transcribe_media,
)
from automation.candidate_analysis.http_download import _download_http_file_streaming


def _work_directory(value):
    try:
        path = Path(value).resolve(strict=True)
        path.relative_to(Path(tempfile.gettempdir()).resolve(strict=True))
    except (OSError, ValueError):
        raise argparse.ArgumentTypeError("work directory 必须位于系统临时目录") from None
    if not path.is_dir():
        raise argparse.ArgumentTypeError("work directory 必须是目录")
    return path


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--work-directory", required=True, type=_work_directory)
    arguments = parser.parse_args(argv)
    media_url = sys.stdin.read(200_001)
    if len(media_url) > 200_000:
        return 2
    try:
        transcript = transcribe_media(
            media_url, download=_download_http_file_streaming,
            temporary_root=arguments.work_directory,
        )
    except Exception:
        return 1
    if len(transcript) > MAX_TRANSCRIPT_CHARACTERS:
        return 2
    sys.stdout.write(transcript)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
