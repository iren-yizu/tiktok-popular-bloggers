import re


_BASE_TOKEN = re.compile(r"[A-Za-z0-9]{4,128}", re.ASCII)
_READABLE_FIELDS = frozenset({
    "分析状态", "标题翻译", "口播内容摘要", "字幕翻译", "建议搜索标签",
    "视频标签", "字幕来源", "分析说明", "首帧截图",
})


def validate_base_token(base_token):
    if type(base_token) is not str or not _BASE_TOKEN.fullmatch(base_token):
        raise ValueError("base_token 必须是 4-128 位 ASCII 字母或数字")
    return base_token


def validate_field_ids(field_ids):
    if isinstance(field_ids, (str, bytes)):
        raise ValueError("field_ids 必须是受支持的非空字段序列")
    try:
        requested_fields = list(field_ids)
    except TypeError:
        raise ValueError("field_ids 必须是受支持的非空字段序列") from None
    if not requested_fields or any(
        type(field) is not str or field not in _READABLE_FIELDS
        for field in requested_fields
    ):
        raise ValueError("field_ids 必须是受支持的非空字段序列")
    return requested_fields
