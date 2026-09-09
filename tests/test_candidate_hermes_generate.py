import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis import hermes_generate


PROJECT_ROOT = Path(__file__).resolve().parents[1]
PYTHON312 = Path(sys.executable).parent.parent / "Python312" / "python.exe"


class CandidateHermesGenerateTests(unittest.TestCase):
    def python312(self, script, *, hermes_home, extra_environment=None):
        environment = dict(os.environ)
        environment["HERMES_HOME"] = str(hermes_home)
        environment["HERMES_KANBAN_TASK"] = "polluted-task"
        environment.update(extra_environment or {})
        return subprocess.run(
            [str(PYTHON312), "-c", script], cwd=PROJECT_ROOT,
            env=environment, text=True, capture_output=True, timeout=30,
        )

    @unittest.skipUnless(PYTHON312.is_file(), "Hermes Python 3.12 is required")
    def test_real_model_tools_stays_empty_under_kanban_pollution(self):
        script = """
import os, json
from automation.candidate_analysis.hermes_generate import without_forced_tools
with without_forced_tools():
    import model_tools
    model_tools._clear_tool_defs_cache()
    names = [item['function']['name'] for item in model_tools.get_tool_definitions([], quiet_mode=True)]
    print('inside=' + json.dumps(names))
print('restored=' + str(os.environ.get('HERMES_KANBAN_TASK')))
"""
        with tempfile.TemporaryDirectory() as folder:
            result = self.python312(script, hermes_home=folder)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("inside=[]", result.stdout)
        self.assertIn("restored=polluted-task", result.stdout)

    @unittest.skipUnless(PYTHON312.is_file(), "Hermes Python 3.12 is required")
    def test_real_aiagent_receives_strict_generation_flags(self):
        script = """
import json
import agent.agent_init, hermes_cli.config, hermes_cli.runtime_provider
from automation.candidate_analysis.hermes_generate import build_agent, without_forced_tools
captured = {}
def capture(agent, **options): captured.update(options)
def runtime(**options):
    captured['runtime_request'] = options
    return {'api_key':'secret','base_url':'https://provider.invalid','provider':'profile-provider','api_mode':'chat_completions'}
agent.agent_init.init_agent = capture
hermes_cli.config.load_config = lambda: {'model': {'default':'profile-model','provider':'profile-provider'}}
hermes_cli.runtime_provider.resolve_runtime_provider = runtime
with without_forced_tools(): agent = build_agent()
keys = ['enabled_toolsets','skip_context_files','skip_memory','load_soul_identity','session_db']
print(json.dumps({'class':type(agent).__module__+'.'+type(agent).__name__, 'flags':{key:captured[key] for key in keys}, 'runtime':captured['runtime_request']}))
"""
        with tempfile.TemporaryDirectory() as folder:
            result = self.python312(script, hermes_home=folder)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(report["class"], "automation.candidate_analysis.hermes_generate.CandidateJsonAgent")
        self.assertEqual(report["flags"], {
            "enabled_toolsets": [], "skip_context_files": True,
            "skip_memory": True, "load_soul_identity": False,
            "session_db": None,
        })
        self.assertEqual(report["runtime"], {
            "requested": "profile-provider", "target_model": "profile-model",
        })

    @unittest.skipUnless(PYTHON312.is_file(), "Hermes Python 3.12 is required")
    def test_real_system_prompt_contains_no_context_or_environment_paths(self):
        script = """
import json, os
from pathlib import Path
import hermes_cli.config, hermes_cli.runtime_provider
from automation.candidate_analysis.hermes_generate import build_agent, without_forced_tools
hermes_cli.config.load_config = lambda: {'model': {'default':'profile-model','provider':'profile-provider'}}
hermes_cli.runtime_provider.resolve_runtime_provider = lambda **options: {'api_key':'secret','base_url':'https://provider.invalid','provider':'profile-provider','api_mode':'chat_completions'}
os.chdir(os.environ['LEAK_CWD'])
with without_forced_tools():
    agent = build_agent()
    prompt = agent._build_system_prompt()
print(json.dumps({'prompt':prompt, 'tools':len(agent.tools)}))
"""
        with tempfile.TemporaryDirectory() as profile, tempfile.TemporaryDirectory() as cwd:
            Path(profile, "SOUL.md").write_text("SOUL_LEAK_MARKER", encoding="utf-8")
            Path(cwd, "AGENTS.md").write_text("AGENTS_LEAK_MARKER", encoding="utf-8")
            result = self.python312(
                script, hermes_home=profile, extra_environment={"LEAK_CWD": cwd},
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(report["tools"], 0)
        for forbidden in (
            str(PROJECT_ROOT), cwd, str(Path.home()),
            "SOUL_LEAK_MARKER", "AGENTS_LEAK_MARKER", "memory",
        ):
            self.assertNotIn(forbidden, report["prompt"])

    def test_generate_removes_pollution_for_build_and_chat_then_restores_it(self):
        observations = []

        class Agent:
            def chat(self, prompt):
                observations.append(("chat", os.environ.get("HERMES_KANBAN_TASK"), prompt))
                return "model text"

        def build():
            observations.append(("build", os.environ.get("HERMES_KANBAN_TASK")))
            return Agent()

        with patch.dict(os.environ, {"HERMES_KANBAN_TASK": "original"}), patch.object(
            hermes_generate, "build_agent", side_effect=build,
        ):
            self.assertEqual(hermes_generate.generate_text("business prompt"), "model text")
            self.assertEqual(os.environ["HERMES_KANBAN_TASK"], "original")
        self.assertEqual(observations, [
            ("build", None), ("chat", None, "business prompt"),
        ])

    def test_main_emits_only_safe_error_type(self):
        stdin = io.StringIO("private prompt and token")
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(
            hermes_generate, "generate_text",
            side_effect=RuntimeError("private prompt and credential"),
        ):
            self.assertEqual(hermes_generate.main(stdin=stdin, stdout=stdout, stderr=stderr), 1)
        self.assertEqual(stdout.getvalue(), "")
        self.assertEqual(json.loads(stderr.getvalue()), {
            "ok": False, "error_type": "RuntimeError",
        })


if __name__ == "__main__":
    unittest.main()
