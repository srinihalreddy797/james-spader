import unittest

from decide import parse_decision, sentences, speakable


class DecisionTest(unittest.TestCase):
    def test_approve_words(self):
        self.assertEqual(parse_decision("Approve."), "approve")
        self.assertEqual(parse_decision("allow it"), "approve")

    def test_deny_wins_over_approve(self):
        self.assertEqual(parse_decision("don't approve that"), "deny")
        self.assertEqual(parse_decision("no"), "deny")
        self.assertEqual(parse_decision("do not allow"), "deny")

    def test_unclear_answers_are_not_approval(self):
        self.assertIsNone(parse_decision("yes"))
        self.assertIsNone(parse_decision("okay sure"))
        self.assertIsNone(parse_decision(""))
        self.assertIsNone(parse_decision(None))


class SpeakableTest(unittest.TestCase):
    def test_card_becomes_a_sentence(self):
        self.assertEqual(speakable('Open the app "Chrome"'), "open the app Chrome")
        self.assertEqual(speakable("Run this PowerShell command:\nGet-PSDrive C"),
                         "run this PowerShell command: Get-PSDrive C")

    def test_long_text_is_cut(self):
        out = speakable("Type this: " + "word " * 100, limit=50)
        self.assertTrue(out.endswith(", and more"))
        self.assertLess(len(out), 70)


class SentencesTest(unittest.TestCase):
    def test_decimals_stay_whole(self):
        self.assertEqual(sentences("Done. The disk has 208.76 GB free."),
                         ["Done. The disk has 208.76 GB free."])
        self.assertEqual(sentences("I opened Chrome for you. The disk has 208.76 GB free."),
                         ["I opened Chrome for you.", "The disk has 208.76 GB free."])


if __name__ == "__main__":
    unittest.main()
