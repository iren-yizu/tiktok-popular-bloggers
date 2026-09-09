import shutil
import tempfile
from pathlib import Path

from automation.candidate_analysis.media import download_http_file, upload_cover_from_url


def upload_cover_to_base(
    base, record_id, cover_url, *, download=None,
):
    project_root = Path(base.project_root).resolve()
    downloader = download_http_file if download is None else download

    def upload_and_verify(jpeg_path):
        previous_tokens = base.attachment_tokens(record_id)
        with tempfile.TemporaryDirectory(
            dir=project_root, prefix=".candidate-cover-",
        ) as staging_directory:
            project_jpeg = Path(staging_directory) / "cover.jpg"
            shutil.copyfile(jpeg_path, project_jpeg)
            relative_path = project_jpeg.relative_to(project_root)
            base.upload_attachment(record_id, "首帧截图", relative_path)
        current_tokens = base.attachment_tokens(record_id)
        # dispatcher 单锁且本批无并发附件写入，因此集合差值只来自本次上传。
        if not current_tokens - previous_tokens:
            raise RuntimeError("封面上传未产生新增附件 token")
        return True

    return upload_cover_from_url(
        cover_url, upload_and_verify, download=downloader,
    )
