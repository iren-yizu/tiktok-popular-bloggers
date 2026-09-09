class FakeBase:
    def __init__(self, allowed, fail_retry=False):
        self.allowed = set(allowed)
        self.fail_retry = fail_retry
        self.statuses = {record_id: "待分析（已入选未处理）" for record_id in allowed}
        self.updates = []
        self.fields = {}

    def require_allowed(self, record_id):
        if record_id not in self.allowed:
            raise ValueError("not allowed")

    def analysis_status(self, record_id):
        self.require_allowed(record_id)
        return self.statuses[record_id]

    def update_fields(self, record_id, fields):
        self.require_allowed(record_id)
        self.updates.append((record_id, dict(fields)))
        if self.fail_retry and fields.get("分析状态", "").startswith("待重试"):
            raise ConnectionError("https://private.example/token=SECRET")
        if "分析状态" in fields:
            self.statuses[record_id] = fields["分析状态"]
        self.fields.update(fields)

    def verify_fields(self, _record_id, expected):
        if any(self.fields.get(name) != value for name, value in expected.items()):
            raise ValueError("readback mismatch")
