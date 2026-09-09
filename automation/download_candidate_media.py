import argparse
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from automation.candidate_analysis.http_download import (
    MAX_MEDIA_BYTES, _download_http_file_streaming, temporary_destination,
)


def _destination(value):
    try:
        return temporary_destination(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from None


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--destination", required=True, type=_destination)
    parser.add_argument("--socket-timeout", required=True, type=float)
    parser.add_argument("--max-bytes", required=True, type=int)
    parser.add_argument("--deadline", required=True, type=float)
    arguments = parser.parse_args(argv)
    media_url = sys.stdin.read(200_001)
    if len(media_url) > 200_000:
        return 2
    try:
        _download_http_file_streaming(
            media_url, arguments.destination,
            timeout_seconds=arguments.socket_timeout,
            max_bytes=arguments.max_bytes,
            deadline_seconds=arguments.deadline,
        )
    except Exception:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
