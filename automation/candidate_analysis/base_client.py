import json
import platform
import re
import shutil
import subprocess
from collections.abc import Mapping
from pathlib import Path
from automation.candidate_analysis.base_arguments import validate_base_token, validate_field_ids
from automation.candidate_analysis.base_subprocess import COMMAND_TIMEOUT_SECONDS, resolve_lark_executable, run_system_base_command
from automation.candidate_analysis.safe_attachment import locked_staged_copy, open_verified_jpeg_source
from automation.candidate_analysis.safe_payload import locked_json_payload

TABLE_ID = re.compile(r"^tbl[A-Za-z0-9]+$")
RECORD_ID = re.compile(r"^rec[A-Za-z0-9]+$")
FORMULA_FIELD = "播放量显示"
ATTACHMENT_FIELD = "首帧截图"
class CandidateBaseClient:
    def __init__(self, base_token, table_id, allowed_record_ids, run_command=None,
                 project_root=None, lark_executable=None):
        base_token = validate_base_token(base_token)
        if not isinstance(table_id, str) or not TABLE_ID.fullmatch(table_id):
            raise ValueError(f"table_id {table_id!r} 必须匹配 tbl 后跟英文字母或数字")
        if isinstance(allowed_record_ids, (str, bytes)):
            raise ValueError("allowed_record_ids 必须是非空记录 ID 集合")
        try:
            record_ids = frozenset(allowed_record_ids)
        except TypeError as error:
            raise ValueError("allowed_record_ids 必须是非空记录 ID 集合") from error
        if not record_ids:
            raise ValueError("allowed_record_ids 必须是非空记录 ID 集合")
        invalid_record_ids = [record_id for record_id in record_ids if not isinstance(record_id, str) or not RECORD_ID.fullmatch(record_id)]
        if invalid_record_ids:
            raise ValueError(f"allowed_record_ids 包含无效记录 ID：{invalid_record_ids[0]!r}")
        system_runner = run_command is None or run_command is subprocess.run
        run_command = subprocess.run if run_command is None else run_command
        if not callable(run_command):
            raise ValueError("run_command 必须可调用")
        lark_executable = resolve_lark_executable(
            lark_executable, system_runner, platform.system(), shutil.which,
        )
        self.base_token = base_token
        self.table_id = table_id
        self.allowed_record_ids = record_ids
        self.run_command = run_command
        self.system_runner = system_runner
        self.lark_executable = lark_executable
        self.project_root = Path(project_root or Path.cwd()).resolve()
    def __repr__(self):
        return (f"CandidateBaseClient(table_id={self.table_id!r}, "
                f"allowed_record_count={len(self.allowed_record_ids)})")
    def require_allowed(self, record_id):
        if record_id not in self.allowed_record_ids:
            raise ValueError(f"记录 {record_id!r} 不在本批 allowlist")
    def update_fields(self, record_id, fields):
        self.require_allowed(record_id)
        field_values = self._validated_mapping(fields, "fields")
        if FORMULA_FIELD in field_values:
            raise ValueError(f"公式字段 {FORMULA_FIELD!r} 不可写")
        if ATTACHMENT_FIELD in field_values:
            raise ValueError(f"附件字段 {ATTACHMENT_FIELD!r} 必须使用 upload_attachment")
        payload = {"update_records": {record_id: field_values}}
        with locked_json_payload(self.project_root, payload) as payload_path:
            result = self._run([
                self.lark_executable, "base", "+record-batch-update", "--as", "user",
                "--base-token", self.base_token, "--table-id", self.table_id,
                "--json", f"@{payload_path}",
            ], "更新记录")
        self._reject_ignored_fields(result, "更新记录")
    def upload_attachment(self, record_id, field_name, relative_path):
        self.require_allowed(record_id)
        if field_name != ATTACHMENT_FIELD:
            raise ValueError(f"附件上传只允许字段 {ATTACHMENT_FIELD!r}，实际为 {field_name!r}")
        with open_verified_jpeg_source(
            self.project_root, relative_path
        ) as source_file:
            with locked_staged_copy(self.project_root, source_file) as command_path:
                result = self._run([
                    self.lark_executable, "base", "+record-upload-attachment", "--as", "user",
                    "--base-token", self.base_token, "--table-id", self.table_id,
                    "--record-id", record_id, "--field-id", field_name,
                    "--file", str(command_path),
                ], "上传附件")
                self._reject_ignored_fields(result, "上传附件")
    def get_record(self, record_id, field_ids):
        self.require_allowed(record_id)
        requested_fields = validate_field_ids(field_ids)
        argv = [
            self.lark_executable, "base", "+record-get", "--as", "user",
            "--base-token", self.base_token, "--table-id", self.table_id,
            "--record-id", record_id,
        ]
        for field_id in requested_fields:
            argv.extend(["--field-id", field_id])
        argv.extend(["--format", "json"])
        result = self._run(argv, "读取记录")
        response_data = result.get("data")
        if not isinstance(response_data, Mapping):
            raise RuntimeError("读取记录失败：响应 data 不是对象")
        rows = response_data.get("data")
        record_ids = response_data.get("record_id_list")
        if not isinstance(record_ids, list) or len(record_ids) != 1:
            raise RuntimeError("读取记录失败：record_id_list 必须恰好包含 1 条记录")
        if record_ids[0] != record_id:
            raise RuntimeError(f"读取记录失败：期望记录 {record_id!r}，实际为 {record_ids[0]!r}")
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], list):
            raise RuntimeError("读取记录失败：data 必须恰好包含 1 行")
        if len(rows[0]) != len(requested_fields):
            raise RuntimeError(f"读取记录失败：回读列数 {len(rows[0])} 与请求字段数 {len(requested_fields)} 不一致")
        return dict(zip(requested_fields, rows[0]))
    def analysis_status(self, record_id):
        self.require_allowed(record_id)
        value = self.get_record(record_id, ["分析状态"])["分析状态"]
        status = self._select_text(value)
        if status is None:
            raise ValueError(f"记录 {record_id!r} 的分析状态形状无效：{self._redact(repr(value))}")
        return status
    def attachment_tokens(self, record_id):
        attachments = self.get_record(record_id, [ATTACHMENT_FIELD])[ATTACHMENT_FIELD]
        if not isinstance(attachments, list) or any(
            not isinstance(item, Mapping)
            or type(item.get("file_token")) is not str
            or not item["file_token"].strip()
            for item in attachments
        ):
            raise ValueError(f"记录 {record_id!r} 的附件形状无效")
        return frozenset(item["file_token"].strip() for item in attachments)
    def verify_fields(self, record_id, expected):
        self.require_allowed(record_id)
        expected_fields = self._validated_mapping(expected, "expected")
        if ATTACHMENT_FIELD in expected_fields and expected_fields[ATTACHMENT_FIELD] is not True:
            actual = self._redact(repr(expected_fields[ATTACHMENT_FIELD]))
            raise ValueError(f"字段 {ATTACHMENT_FIELD!r} 的期望值必须是 True，实际为 {actual}")
        actual_fields = self.get_record(record_id, list(expected_fields))
        for field_name, expected_value in expected_fields.items():
            actual_value = actual_fields[field_name]
            if field_name == ATTACHMENT_FIELD:
                matches = isinstance(actual_value, list) and bool(actual_value) and all(
                    isinstance(item, Mapping) and isinstance(item.get("file_token"), str)
                    and item["file_token"].strip() for item in actual_value)
            elif isinstance(expected_value, str):
                matches = self._select_text(actual_value) == expected_value
            else:
                matches = actual_value == expected_value
            if not matches:
                detail = self._redact(f"期望 {expected_value!r}，实际 {actual_value!r}")
                raise ValueError(f"记录 {record_id!r} 字段 {field_name!r} 回读不一致：{detail}")
    def _run(self, argv, operation):
        try:
            if self.system_runner:
                completed = run_system_base_command(
                    self.run_command,
                    self.lark_executable,
                    argv,
                    self.project_root,
                )
            else:
                completed = self.run_command(
                    argv, cwd=self.project_root, capture_output=True,
                    text=True, shell=False, check=False,
                )
        except subprocess.TimeoutExpired:
            raise RuntimeError(
                f"{operation}失败：超过 {COMMAND_TIMEOUT_SECONDS} 秒后超时"
            ) from None
        if completed.returncode != 0:
            detail = self._redact((completed.stderr or completed.stdout or "无错误详情").strip())
            raise RuntimeError(f"{operation}失败：退出码 {completed.returncode}；{detail}")
        try:
            result = json.loads(completed.stdout)
        except (json.JSONDecodeError, TypeError) as error:
            raise RuntimeError(f"{operation}失败：stdout 不是有效 JSON") from error
        if not isinstance(result, Mapping) or result.get("ok") is not True:
            raise RuntimeError(f"{operation}失败：响应 ok 不是 true")
        return result
    def _validated_mapping(self, value, name):
        if not isinstance(value, Mapping) or not value:
            raise ValueError(f"{name} 必须是非空 mapping")
        copied = dict(value)
        if any(not isinstance(field, str) or not field.strip() for field in copied):
            raise ValueError(f"{name} 的字段名必须是非空字符串")
        return copied
    def _reject_ignored_fields(self, result, operation):
        response_data = result.get("data")
        ignored_fields = response_data.get("ignored_fields") if isinstance(response_data, Mapping) else None
        if ignored_fields:
            raise RuntimeError(f"{operation}失败：ignored_fields 非空：{self._redact(repr(ignored_fields))}")
    def _select_text(self, value):
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, Mapping):
            for key in ("value", "text", "name"):
                if isinstance(value.get(key), str) and value[key].strip():
                    return value[key].strip()
        if isinstance(value, list) and len(value) == 1:
            return self._select_text(value[0])
        return None
    def _redact(self, text):
        return str(text).replace(self.base_token, "<base_token 已隐藏>")
