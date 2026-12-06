"""Pure helpers for the voice assistant, kept separate so they can be tested on any OS."""
import re

# Only these words approve. "Yes" and "okay" are deliberately not enough: they are too easy to
# say in passing or to mishear.
APPROVE_WORDS = {"approve", "approved", "allow", "allowed"}
DENY_WORDS = {"deny", "denied", "no", "nope", "don't", "dont", "stop", "cancel", "not"}


def parse_decision(text):
    """Returns "approve", "deny", or None when the answer is unclear. Any deny word wins."""
    words = re.findall(r"[a-z']+", (text or "").lower())
    if any(w in DENY_WORDS for w in words):
        return "deny"
    if any(w in APPROVE_WORDS for w in words):
        return "approve"
    return None


def speakable(description, limit=220):
    """Turns an approval card ("Open the app \"Chrome\"") into a short sentence to read aloud."""
    text = re.sub(r":?\s*\n\s*", ": ", str(description or "")).replace('"', "").strip()
    if text:
        text = text[0].lower() + text[1:]
    if len(text) > limit:
        text = text[:limit].rsplit(" ", 1)[0] + ", and more"
    return text


def sentences(text):
    """Splits only where . ! or ? is followed by a space, so "208.76" stays whole."""
    parts = [p.strip() for p in re.split(r"(?<=[.!?])\s+", text or "") if p.strip()]
    out = []
    for p in parts:
        if out and len(out[-1]) < 20:
            out[-1] += " " + p
        else:
            out.append(p)
    return out or [text]
