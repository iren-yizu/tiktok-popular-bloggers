import argparse
import json
import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from automation.candidate_analysis.base_client import CandidateBaseClient
from automation.candidate_analysis.batch_files import (
    claim_model_result, ensure_result_directory, load_job, load_prepared,
    validate_batch_id, validate_profile_root, validate_record_id,
    write_prepared,
)
from automation.candidate_analysis.media import transcribe_media_bounded
from automation.candidate_analysis.prepared_files import (
    load_prepared_for_record, prepared_record_path,
)
from automation.candidate_analysis.recovery import safe_recovery_failure, set_retry_verified
from automation.candidate_analysis.runner import complete_candidate, prepare_batch
from automation.candidate_analysis.trusted_operations import (
    run_analysis_status as _run_analysis_status,
    run_prepare_record as _run_prepare_record,
    run_recover_batch as _run_recover_batch,
    run_set_retry as _run_set_retry,
)
from automation.candidate_analysis.validation import (
    ANALYZING_STATUS, RETRY_STATUS, raise_complete_failure,
)


class _SafeArgumentParser(argparse.ArgumentParser):
    def error(self, _message):
        self.print_usage(sys.stderr)
        self.exit(2, f"{self.prog}: error: 参数无效\n")

def _profile_root_argument(value):
    try:
        return validate_profile_root(value)
    except ValueError:
        raise argparse.ArgumentTypeError("必须是绝对存在的 profile 目录") from None

def _batch_id_argument(value):
    try:
        return validate_batch_id(value)
    except ValueError:
        raise argparse.ArgumentTypeError("必须是规范 lowercase UUID") from None

def _record_id_argument(value):
    try:
        return validate_record_id(value)
    except ValueError:
        raise argparse.ArgumentTypeError("必须匹配 rec 后跟英文字母或数字") from None

def build_parser():
    parser = _SafeArgumentParser(prog="run_candidate_analysis.py")
    commands = parser.add_subparsers(dest="command", required=True)
    prepare = commands.add_parser("prepare")
    prepare.add_argument("--profile-root", required=True, type=_profile_root_argument)
    prepare.add_argument("--batch-id", required=True, type=_batch_id_argument)
    complete = commands.add_parser("complete")
    complete.add_argument("--profile-root", required=True, type=_profile_root_argument)
    complete.add_argument("--batch-id", required=True, type=_batch_id_argument)
    complete.add_argument("--record-id", required=True, type=_record_id_argument)
    return parser


def _build_base(job, allowed_record_ids, base_factory):
    return base_factory(
        job["baseToken"], job["tableId"], allowed_record_ids,
        project_root=PROJECT_ROOT,
    )

def _require_dispatcher_binding(profile_root, batch_id):
    try:
        hermes_home = Path(os.environ["HERMES_HOME"]).resolve(strict=True)
        matching = (
            hermes_home == profile_root
            and os.environ["CANDIDATE_ANALYSIS_BATCH_ID"] == batch_id
            and os.environ["CANDIDATE_ANALYSIS_SKILL"] == "tiktok-feishu-monitor"
        )
    except (KeyError, OSError, TypeError):
        matching = False
    if not matching:
        raise RuntimeError("dispatcher 能力绑定无效")

def _raise_prepared_write_failure(base, allowed_record_ids, error):
    reason = f"prepared落盘失败：{type(error).__name__}"
    recovery_failures = []
    for record_id in sorted(allowed_record_ids):
        try:
            if base.analysis_status(record_id) != ANALYZING_STATUS:
                continue
            set_retry_verified(base, record_id, reason)
        except BaseException as recovery_error:
            recovery_failures.append(safe_recovery_failure(record_id, recovery_error))
    if recovery_failures:
        raise RuntimeError(
            f"prepared落盘恢复失败：{', '.join(recovery_failures)}"
        ) from None
    raise RuntimeError(reason) from None

def run_prepare(
    profile_root, batch_id, *, base_factory=None, transcribe=None,
    prepare_operation=None,
):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    _require_dispatcher_binding(root, batch_id)
    job, allowed_record_ids = load_job(root, batch_id)
    ensure_result_directory(root, batch_id)
    base_factory = CandidateBaseClient if base_factory is None else base_factory
    transcribe = transcribe_media_bounded if transcribe is None else transcribe
    prepare_operation = prepare_batch if prepare_operation is None else prepare_operation
    base = _build_base(job, allowed_record_ids, base_factory)
    prepared_batch = prepare_operation(
        {"records": job["records"]}, base, transcribe=transcribe,
    )
    try:
        write_prepared(root, batch_id, prepared_batch)
    except BaseException as error:
        _raise_prepared_write_failure(base, allowed_record_ids, error)
    return prepared_batch


def run_prepare_record(profile_root, batch_id, record_id, **options):
    return _run_prepare_record(profile_root, batch_id, record_id,
                               project_root=PROJECT_ROOT,
                               require_binding=_require_dispatcher_binding, **options)


def run_analysis_status(profile_root, batch_id, record_id, **options):
    return _run_analysis_status(profile_root, batch_id, record_id,
                                project_root=PROJECT_ROOT, **options)


def run_set_retry(profile_root, batch_id, record_id, reason, **options):
    return _run_set_retry(profile_root, batch_id, record_id, reason,
                          project_root=PROJECT_ROOT, **options)


def run_recover_batch(profile_root, batch_id, reason, **options):
    return _run_recover_batch(profile_root, batch_id, reason,
                              project_root=PROJECT_ROOT, **options)

def run_complete(
    profile_root, batch_id, record_id, *, base_factory=None,
    complete_operation=None,
):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    validate_record_id(record_id)
    _require_dispatcher_binding(root, batch_id)
    job, allowed_record_ids = load_job(root, batch_id)
    base_factory = CandidateBaseClient if base_factory is None else base_factory
    complete_operation = complete_candidate if complete_operation is None else complete_operation
    base = _build_base(job, allowed_record_ids, base_factory)
    try:
        if prepared_record_path(root, batch_id, record_id).exists():
            prepared_batch = load_prepared_for_record(root, batch_id, record_id)
        else:
            prepared_batch = load_prepared(root, batch_id)
    except BaseException as error:
        raise_complete_failure(base, record_id, error)
    result_claim = claim_model_result(root, batch_id, record_id)
    try:
        model_fields = result_claim.__enter__()
    except BaseException as error:
        raise_complete_failure(base, record_id, error)
    try:
        result = complete_operation(prepared_batch, model_fields, base, record_id)
    except BaseException:
        result_claim.__exit__(*sys.exc_info())
        raise
    try:
        result_claim.__exit__(None, None, None)
    except BaseException as error:
        raise_complete_failure(base, record_id, error)
    return result

def main(argv=None):
    arguments = build_parser().parse_args(argv)
    try:
        if arguments.command == "prepare":
            result = run_prepare(arguments.profile_root, arguments.batch_id)
        else:
            result = run_complete(
                arguments.profile_root, arguments.batch_id, arguments.record_id,
            )
    except BaseException as error:
        safe_error = {"ok": False, "error_type": type(error).__name__}
        print(json.dumps(safe_error, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
