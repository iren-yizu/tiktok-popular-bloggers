import unittest

from automation.candidate_analysis.validation import validate_model_fields


VALID = {
    "标题翻译": "中文标题",
    "口播内容摘要": "中文摘要",
    "字幕翻译": "完整中文内容",
    "建议搜索标签": "#tag_one #tag2 #tag_three",
}


class CandidateValidationTests(unittest.TestCase):
    def test_accepts_exact_string_fields_and_returns_stripped_copy(self):
        source = {name: f"  {value}  " for name, value in VALID.items()}
        before = dict(source)

        self.assertEqual(validate_model_fields(source), VALID)
        self.assertEqual(source, before)

    def test_title_may_be_empty_but_cannot_contain_hashtag(self):
        self.assertEqual(
            validate_model_fields({**VALID, "标题翻译": "  "})["标题翻译"], ""
        )
        with self.assertRaises(ValueError):
            validate_model_fields({**VALID, "标题翻译": "标题 #tag"})

    def test_rejects_non_mapping_wrong_keys_and_non_strings_without_echoing(self):
        secret = "https://private.example/title?token=SECRET"
        invalid_values = [
            [],
            {name: value for name, value in VALID.items() if name != "字幕翻译"},
            {**VALID, secret: "x"},
            {**VALID, "字幕翻译": 123},
        ]
        for value in invalid_values:
            with self.subTest(value_type=type(value).__name__):
                with self.assertRaises(ValueError) as raised:
                    validate_model_fields(value)
                self.assertNotIn(secret, str(raised.exception))
                self.assertNotIn("SECRET", str(raised.exception))
        class StringSubclass(str):
            pass
        with self.assertRaises(ValueError):
            validate_model_fields({**VALID, "字幕翻译": StringSubclass("private")})

    def test_summary_and_transcript_translation_must_be_nonempty(self):
        for field_name in ("口播内容摘要", "字幕翻译"):
            with self.subTest(field_name=field_name):
                with self.assertRaises(ValueError):
                    validate_model_fields({**VALID, field_name: " \t "})

    def test_tags_are_exactly_three_unique_lowercase_english_hashtags(self):
        invalid_lines = [
            "#one #two", "#one #two #three #four", "#one #one #two",
            "#One #two #three", "#中文 #two #three", "#1 #two #three",
            "#_ #two #three", "#one  #two #three", "#one\n#two #three",
            "#one #two #three\n", "#one #two tag", "#one\t#two #three",
        ]
        for tag_line in invalid_lines:
            with self.subTest(tag_line=repr(tag_line)):
                with self.assertRaises(ValueError) as raised:
                    validate_model_fields({**VALID, "建议搜索标签": tag_line})
                self.assertNotIn(tag_line, str(raised.exception))


if __name__ == "__main__":
    unittest.main()
