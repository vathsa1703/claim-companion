"""The model call waits out a per-minute rate limit, and gives up at once on anything else. No network is used."""
import io
import json
import urllib.error
import pytest
from claim_companion import explain


def _error(code, retry_after=None):
    return urllib.error.HTTPError("https://example.invalid", code, "err", {"retry-after": retry_after} if retry_after else {}, io.BytesIO(b""))


@pytest.fixture
def groq(monkeypatch):
    """Replay a list of outcomes; returns (calls, sleeps)."""
    calls, sleeps = [], []

    def install(outcomes):
        def urlopen(req, timeout):
            calls.append(req)
            o = outcomes[min(len(calls), len(outcomes)) - 1]
            if isinstance(o, Exception):
                raise o
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": o}}]}).encode())
        monkeypatch.setenv("GROQ_API_KEY", "test")
        monkeypatch.setattr(explain.urllib.request, "urlopen", urlopen)
        monkeypatch.setattr(explain.time, "sleep", sleeps.append)
        return calls, sleeps
    return install


def test_waits_as_long_as_the_server_asks_then_succeeds(groq):
    calls, sleeps = groq([_error(429, "2"), _error(429, "7"), "hello"])
    assert explain._chat([]) == "hello" and len(calls) == 3 and sleeps == [2.5, 7.5]


@pytest.mark.parametrize("error", [_error(429, "3600"), _error(401), _error(404)])
def test_daily_limit_and_other_errors_fail_at_once(groq, error):
    calls, sleeps = groq([error])
    with pytest.raises(urllib.error.HTTPError):
        explain._chat([])
    assert len(calls) == 1 and not sleeps


def test_gives_up_after_a_few_tries(groq):
    calls, _ = groq([_error(429, "1")])
    with pytest.raises(urllib.error.HTTPError):
        explain._chat([])
    assert len(calls) == explain.RETRIES + 1
