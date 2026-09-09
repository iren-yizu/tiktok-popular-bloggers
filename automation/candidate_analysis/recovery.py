RETRY_STATUS = "待重试（下载/转写/模型/写回失败）"


class RetryVerificationError(RuntimeError):
    pass


def set_retry_verified(base, record_id, reason):
    fields = {"分析状态": RETRY_STATUS, "分析说明": reason}
    last_error = RuntimeError("retry verification unavailable")
    for _attempt in range(2):
        try:
            base.require_allowed(record_id)
            base.update_fields(record_id, fields)
            base.verify_fields(record_id, fields)
            return
        except BaseException as error:
            last_error = error
    raise RetryVerificationError(
        f"恢复记录 {record_id} 验证失败：{type(last_error).__name__}"
    ) from None


def safe_recovery_failure(record_id, error):
    if isinstance(error, RetryVerificationError):
        return str(error)
    return f"{record_id} ({type(error).__name__})"
