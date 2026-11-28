#!/usr/bin/env python3
"""Dedicated Zoom S2S source-permission verifier; NOT an ingestion job.

Runtime only (credentials must already be in protected server-side settings):
  python3 verify_zoom_readonly.py                 # same as --auth-only
  python3 verify_zoom_readonly.py --probe-latest  # allowlisted training series
  python3 verify_zoom_readonly.py --probe-latest --series-id ALLOWLISTED_SERIES
  python3 verify_zoom_readonly.py --auth-only --output aggregate.json
  python3 verify_zoom_readonly.py --self-test     # synthetic; no env/network/DB

Only ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET are read at live runtime.
Exactly two granted scopes are required. OAuth scope verification uses the token
response's explicit space-delimited `scope` field, not a decoded JWT or a guess.
Missing/unexpected/unverifiable scopes prevent ALL source requests. The OAuth
request uses Basic auth and an account_credentials form body, never query creds.

A probe performs one past-instance GET for ONE allowlisted series, then at most
three page_size=100 participant-report GETs for its latest ended occurrence whose
provider start_time is in [UTC now - 28 days, UTC now]. No schedules are inferred.
There are no automatic retries, alternate endpoints, refreshes, other services,
matching, scoring, raw-report files, or credential/token logs. HTTPS and verified
TLS only; redirects and environment proxy discovery are disabled. Provider api_url
and pagination URLs are never used. Pagination tokens stay in memory.

Limits: 15-second socket timeout, 30-second checked body-read deadline (an active
socket read can add up to 15 seconds), 64 KiB OAuth / 1 MiB API response cap,
16 KiB form cap, 1000 instance cap, 4096-character pagination-token cap. HTTP error
bodies are closed WITHOUT reading. Unexpected failures expose fixed categories
and HTTP status only. Secrets/raw bodies exist transiently in process memory;
Python cannot guarantee forensic memory erasure. Do not enable external HTTP
tracing, process dumps, or monkey-patched debug logging when using this utility.

Complete report coverage requires valid stable total_records, explicit terminal
next_page_token, and a matching accumulated row count. Complete means complete
for that ONE returned report, not all four series or all calls in the window.
Email counts use only documented user_email, conservatively requiring a nonblank
local@domain string (one @, nonempty parts, <=254 chars, no whitespace/control).
This is NOT deliverability verification. Rows may include hosts, waiting-room
entries or rejoins; no unique-person or attendance count is claimed. Missing
instances, reports, rows or reportable emails mean insufficient/unknown, never
low attendance. Authentication alone does not verify host/account report access.

--output creates a NEW owner-only aggregate JSON file, refuses existing paths
and symlinks, and does not create directories. stdout is also aggregate JSON.
Exit codes: 0 verification passed; 2 auth/input/transport failure; 3 source data
insufficient/unknown; 4 output failure; 1 synthetic check failure.

Reference: saved official Zoom Meetings API sections List past meeting instances
and Get meeting participant reports, and the owner's reporting setup draft.
"""

import base64
import datetime as dt
import io
import json
import os
import re
import socket
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request

SCOPES = (
    "meeting:read:list_past_instances:admin",
    "report:read:list_meeting_participants:admin",
)
SERIES_ALLOWLIST = frozenset(("83553279771", "84934891254", "89641808881", "88248129017"))
DEFAULT_SERIES = "83553279771"
OAUTH_URL = "https://zoom.us/oauth/token"
API_HOST = "https://api.zoom.us"
SOCKET_TIMEOUT = 15
BODY_DEADLINE = 30
AUTH_BODY_CAP = 64 * 1024
API_BODY_CAP = 1024 * 1024
FORM_CAP = 16 * 1024
INSTANCE_CAP = 1000
PAGE_SIZE = 100
PAGE_CAP = 3
UTC = dt.timezone.utc
STAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})\Z")
UUID_PATTERN = re.compile(r"[A-Za-z0-9+/_=-]{1,256}\Z")
BEARER_PATTERN = re.compile(r"[A-Za-z0-9._~+/-]+=*\Z")


class SafeFailure(Exception):
    """Internal categories are constants; never carry provider text."""
    def __init__(self, category, status=None):
        super().__init__()
        self.category = category
        self.status = status


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def status_category(status):
    if 300 <= status < 400:
        return "redirect_blocked"
    return {400: "request_rejected", 401: "unauthorized", 403: "forbidden",
            404: "source_unavailable", 429: "rate_limited"}.get(
                status, "provider_error" if 500 <= status < 600 else "http_error")


def no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise SafeFailure("invalid_json")
        result[key] = value
    return result


def read_bounded_json(response, cap):
    """Read successful bodies only. Never include their contents in errors."""
    try:
        content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            raise SafeFailure("unexpected_content_type", 200)
        if response.headers.get("Content-Encoding", "identity").lower() not in ("", "identity"):
            raise SafeFailure("compressed_response_rejected", 200)
        length = response.headers.get("Content-Length")
        if length is not None:
            if not re.fullmatch(r"[0-9]{1,12}", length):
                raise SafeFailure("invalid_response_headers", 200)
            if int(length) > cap:
                raise SafeFailure("response_too_large", 200)
        chunks, size = [], 0
        deadline = time.monotonic() + BODY_DEADLINE
        reader = getattr(response, "read1", response.read)
        while True:
            if time.monotonic() >= deadline:
                raise SafeFailure("timeout", 200)
            chunk = reader(min(16384, cap + 1 - size))
            if not chunk:
                break
            size += len(chunk)
            if size > cap:
                raise SafeFailure("response_too_large", 200)
            chunks.append(chunk)
        body = json.loads(b"".join(chunks).decode("utf-8"),
                          object_pairs_hook=no_duplicate_keys,
                          parse_constant=lambda unused: (_ for _ in ()).throw(SafeFailure("invalid_json")))
        if not isinstance(body, dict):
            raise SafeFailure("invalid_response_shape", 200)
        return body
    except SafeFailure as exc:
        raise SafeFailure(exc.category, 200) from None
    except (TimeoutError, socket.timeout):
        raise SafeFailure("timeout", 200) from None
    except Exception:
        raise SafeFailure("invalid_json", 200) from None


class ZoomHTTP:
    """No redirect/proxy discovery, no retry policy, no arbitrary request hosts."""
    def __init__(self, opener=None):
        self._opener = opener if opener is not None else urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=ssl.create_default_context()),
            NoRedirect(),
        )

    def request_json(self, method, url, headers, body=None):
        parsed = urllib.parse.urlsplit(url)
        is_auth = url == OAUTH_URL and method == "POST"
        is_api = (parsed.scheme == "https" and parsed.netloc == "api.zoom.us"
                  and not parsed.fragment and method == "GET" and body is None
                  and re.fullmatch(r"/v2/(?:past_meetings/[0-9]{11}/instances|report/meetings/[A-Za-z0-9%+_=-]+/participants)", parsed.path))
        if not (is_auth or is_api):
            raise SafeFailure("request_target_rejected")
        if body is not None and len(body) > FORM_CAP:
            raise SafeFailure("request_too_large")
        response = None
        try:
            request = urllib.request.Request(url, data=body, headers=headers, method=method)
            response = self._opener.open(request, timeout=SOCKET_TIMEOUT)
            status = response.getcode()
            if type(status) is not int or not 100 <= status <= 599:
                raise SafeFailure("invalid_http_status")
            if status != 200:
                raise SafeFailure(status_category(status), status)
            return 200, read_bounded_json(response, AUTH_BODY_CAP if is_auth else API_BODY_CAP)
        except urllib.error.HTTPError as exc:
            status = exc.code if type(exc.code) is int and 100 <= exc.code <= 599 else None
            exc.close()  # do NOT read body, reason, Location or other provider headers
            raise SafeFailure(status_category(status) if status else "http_error", status) from None
        except SafeFailure:
            raise
        except (TimeoutError, socket.timeout):
            raise SafeFailure("timeout") from None
        except urllib.error.URLError:
            raise SafeFailure("transport_error") from None
        except Exception:
            raise SafeFailure("unexpected_error") from None
        finally:
            if response is not None:
                try:
                    response.close()
                except Exception:
                    pass


def runtime_credentials(getter=None):
    """No environment inspection at import or self-test; injectable fake getter."""
    if getter is None:
        getter = os.environ.get
    values = tuple(getter(name) for name in
                   ("ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"))
    if any(not isinstance(value, str) or not value or value != value.strip()
           or len(value.encode("utf-8")) > 4096
           or any(ord(char) < 32 or ord(char) == 127 for char in value)
           for value in values):
        raise SafeFailure("credentials_missing_or_invalid")
    if ":" in values[1]:
        raise SafeFailure("credentials_missing_or_invalid")
    return values


def aggregate(mode):
    return {
        "mode": mode,
        "category": "not_started",
        "auth": {"http_status": None, "category": "not_started",
                 "requested_scopes": list(SCOPES), "granted_allowed_scopes": None,
                 "missing_required_scopes": None,
                 "unexpected_scope_present": None, "scope_verification": "unverifiable"},
        "instances": {"http_status": None, "category": "not_requested",
                      "coverage": "unknown", "returned_instance_rows": 0,
                      "held_instance_rows_in_window": 0},
        "report": {"http_statuses": [], "category": "not_requested",
                   "coverage": "unknown", "pages_attempted": 0, "pages_accepted": 0,
                   "participant_rows": 0, "rows_with_reportable_email": 0,
                   "rows_without_reportable_email": 0, "email_coverage": "unknown"},
        "trailing_window_days": 28,
        "source_sufficiency": "not_assessed",
        "attendance_assessment": "not_performed",
    }


def authenticate(http, credentials, auth):
    account, client, secret = credentials
    basic = base64.b64encode((client + ":" + secret).encode("utf-8")).decode("ascii")
    body = urllib.parse.urlencode({"grant_type": "account_credentials", "account_id": account}).encode("ascii")
    status, payload = http.request_json("POST", OAUTH_URL, {
        "Authorization": "Basic " + basic,
        "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json",
    }, body)
    auth["http_status"] = status
    scope = payload.get("scope")
    if not isinstance(scope, str) or not scope or len(scope) > 8192:
        raise SafeFailure("scopes_unverifiable", status)
    # OAuth scope syntax: printable ASCII except double quote and backslash;
    # only ordinary spaces separate tokens, not arbitrary whitespace.
    if not re.fullmatch(r"[\x21\x23-\x5b\x5d-\x7e]+(?: +[\x21\x23-\x5b\x5d-\x7e]+)*", scope):
        raise SafeFailure("scopes_unverifiable", status)
    tokens = scope.split()
    if len(tokens) > 32 or len(tokens) != len(set(tokens)):
        raise SafeFailure("scopes_unverifiable", status)
    granted = set(tokens)
    auth["granted_allowed_scopes"] = [s for s in SCOPES if s in granted]
    auth["missing_required_scopes"] = [s for s in SCOPES if s not in granted]
    auth["unexpected_scope_present"] = bool(granted - set(SCOPES))
    if granted != set(SCOPES):
        auth["scope_verification"] = "rejected"
        raise SafeFailure("scope_mismatch", status)
    token = payload.get("access_token")
    token_type, expires = payload.get("token_type"), payload.get("expires_in")
    if (not isinstance(token, str) or not 1 <= len(token) <= 8192
            or not BEARER_PATTERN.fullmatch(token)
            or not isinstance(token_type, str) or token_type.lower() != "bearer"
            or type(expires) is not int or expires <= 0):
        raise SafeFailure("token_response_unverifiable", status)
    auth["scope_verification"] = "exact"
    auth["category"] = "verified"
    # Ignore all other fields, including provider api_url. No token cache.
    return token


def parse_stamp(value):
    if not isinstance(value, str) or not STAMP.fullmatch(value):
        raise SafeFailure("instance_timestamp_unverifiable", 200)
    try:
        return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)
    except Exception:
        raise SafeFailure("instance_timestamp_unverifiable", 200) from None


def occurrence_path(uuid):
    if (not isinstance(uuid, str) or not UUID_PATTERN.fullmatch(uuid)
            or uuid.isdigit()):
        raise SafeFailure("instance_uuid_unverifiable", 200)
    encoded = urllib.parse.quote(uuid, safe="")
    if uuid.startswith("/") or "//" in uuid:
        encoded = urllib.parse.quote(encoded, safe="")
    return "/v2/report/meetings/" + encoded + "/participants"


def latest_instance(http, token, series, now, result):
    if series not in SERIES_ALLOWLIST:
        raise SafeFailure("series_not_allowlisted")
    cutoff = now - dt.timedelta(days=28)
    query = urllib.parse.urlencode({"from": cutoff.date().isoformat(), "to": now.date().isoformat()})
    status, payload = http.request_json("GET", API_HOST + "/v2/past_meetings/" + series + "/instances?" + query,
                                       {"Authorization": "Bearer " + token, "Accept": "application/json"})
    result["http_status"] = status
    meetings = payload.get("meetings")
    if not isinstance(meetings, list):
        raise SafeFailure("instances_unverifiable", status)
    if len(meetings) > INSTANCE_CAP:
        raise SafeFailure("instance_cap_exceeded", status)
    result["returned_instance_rows"] = len(meetings)
    if payload.get("next_page_token") not in (None, ""):
        result["coverage"] = "partial"
        raise SafeFailure("instance_coverage_unverifiable", status)
    if "total_records" in payload and (type(payload["total_records"]) is not int
                                       or payload["total_records"] != len(meetings)):
        result["coverage"] = "partial"
        raise SafeFailure("instance_coverage_unverifiable", status)
    candidates = []
    for meeting in meetings:
        if not isinstance(meeting, dict):
            raise SafeFailure("instances_unverifiable", status)
        started = parse_stamp(meeting.get("start_time"))
        if cutoff <= started <= now:
            candidates.append((started, meeting.get("uuid")))
    result["held_instance_rows_in_window"] = len(candidates)
    result["coverage"] = "complete"
    if not candidates:
        result["category"] = "no_held_instance_in_window"
        return None
    newest = max(started for started, unused in candidates)
    newest_uuids = [uuid for started, uuid in candidates if started == newest]
    paths = {occurrence_path(uuid) for uuid in newest_uuids}
    if len(paths) != 1:
        result["coverage"] = "unknown"
        raise SafeFailure("latest_instance_ambiguous", status)
    result["category"] = "latest_held_instance_selected"
    return paths.pop()


def reportable_email(value):
    if not isinstance(value, str) or not 3 <= len(value) <= 254 or value.count("@") != 1:
        return False
    if any(char.isspace() or ord(char) < 33 or ord(char) == 127 for char in value):
        return False
    local, domain = value.split("@")
    return bool(local and domain) and not any(char in value for char in "<>\"\\")


def check_report(http, token, path, result):
    page_token, seen_tokens, expected_total = "", set(), None
    for unused in range(PAGE_CAP):
        query_args = {"page_size": PAGE_SIZE}
        if page_token:
            query_args["next_page_token"] = page_token
        result["pages_attempted"] += 1
        try:
            status, payload = http.request_json("GET", API_HOST + path + "?" + urllib.parse.urlencode(query_args),
                                               {"Authorization": "Bearer " + token, "Accept": "application/json"})
            result["http_statuses"].append(status)
            rows, total, next_token = payload.get("participants"), payload.get("total_records"), payload.get("next_page_token")
            if (not isinstance(rows, list) or len(rows) > PAGE_SIZE
                    or any(not isinstance(row, dict) for row in rows)
                    or type(total) is not int or not 0 <= total <= 10000000
                    or not isinstance(next_token, str) or len(next_token) > 4096
                    or (next_token and not re.fullmatch(r"[\x21-\x7e]+", next_token))
                    or ("page_size" in payload and (type(payload["page_size"]) is not int
                                                   or not 1 <= payload["page_size"] <= PAGE_SIZE))):
                raise SafeFailure("report_response_unverifiable", status)
            if expected_total is not None and total != expected_total:
                raise SafeFailure("report_total_changed", status)
            expected_total = total
            email_rows = sum(reportable_email(row.get("user_email")) for row in rows)
            result["pages_accepted"] += 1
            result["participant_rows"] += len(rows)
            result["rows_with_reportable_email"] += email_rows
            result["rows_without_reportable_email"] += len(rows) - email_rows
            if result["participant_rows"] > total:
                raise SafeFailure("report_count_inconsistent", status)
            if not next_token:
                if result["participant_rows"] != total:
                    raise SafeFailure("report_count_inconsistent", status)
                result["coverage"] = "complete"
                result["category"] = "report_checked" if total else "empty_report"
                break
            if not rows or next_token in seen_tokens:
                raise SafeFailure("pagination_unverifiable", status)
            seen_tokens.add(next_token)
            page_token = next_token
            result["coverage"] = "partial"
            result["category"] = "page_cap_reached"
        except SafeFailure as exc:
            # Status already recorded for successful HTTP with invalid schema.
            if len(result["http_statuses"]) < result["pages_attempted"]:
                result["http_statuses"].append(exc.status)
            result["category"] = exc.category
            result["coverage"] = "partial" if result["pages_accepted"] else "unknown"
            break
        except Exception:
            if len(result["http_statuses"]) < result["pages_attempted"]:
                result["http_statuses"].append(None)
            result["category"] = "unexpected_error"
            result["coverage"] = "partial" if result["pages_accepted"] else "unknown"
            break
    rows = result["participant_rows"]
    if rows:
        result["email_coverage"] = ("complete" if result["coverage"] == "complete"
                                    and not result["rows_without_reportable_email"] else "partial")


def verify(http, credentials, probe=False, series=DEFAULT_SERIES, now=None):
    """Pure orchestrator apart from the explicitly injected HTTPS transport."""
    result = aggregate("probe-latest" if probe else "auth-only")
    if series not in SERIES_ALLOWLIST:
        result["category"] = "series_not_allowlisted"
        return result, 2
    try:
        token = authenticate(http, credentials, result["auth"])
    except SafeFailure as exc:
        result["auth"]["http_status"] = exc.status
        result["auth"]["category"] = result["category"] = exc.category
        return result, 2
    except Exception:
        result["auth"]["category"] = result["category"] = "unexpected_error"
        return result, 2
    if not probe:
        result["category"] = "auth_scopes_verified"
        return result, 0
    result["source_sufficiency"] = "insufficient_or_unknown"
    try:
        current = now if now is not None else dt.datetime.now(UTC)
        if not isinstance(current, dt.datetime) or current.tzinfo is None:
            raise SafeFailure("clock_unverifiable")
        path = latest_instance(http, token, series, current.astimezone(UTC), result["instances"])
    except SafeFailure as exc:
        result["instances"]["http_status"] = exc.status
        result["instances"]["category"] = result["category"] = exc.category
        return result, 3
    except Exception:
        result["instances"]["category"] = result["category"] = "unexpected_error"
        return result, 3
    if path is None:
        result["category"] = "no_held_instance_in_window"
        return result, 3
    check_report(http, token, path, result["report"])
    report = result["report"]
    if (report["coverage"] == "complete" and report["participant_rows"] > 0
            and report["email_coverage"] == "complete"):
        result["category"] = "bounded_source_check_passed"
        result["source_sufficiency"] = "sufficient_for_bounded_source_check"
        return result, 0
    result["category"] = "source_data_insufficient_or_unknown"
    return result, 3


def parse_options(argv):
    # Strict small parser avoids argparse/gettext/terminal environment lookup
    # and never echoes untrusted arguments, IDs, secrets, or output paths.
    options = {"mode": "auth-only", "series": None, "output": None, "help": False}
    seen = set()
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg in ("-h", "--help"):
            options["help"] = True
        elif arg in ("--auth-only", "--probe-latest", "--self-test"):
            if "mode" in seen:
                raise SafeFailure("invalid_arguments")
            seen.add("mode")
            options["mode"] = arg[2:]
        elif arg in ("--series-id", "--output"):
            key = "series" if arg == "--series-id" else "output"
            if key in seen or index + 1 >= len(argv):
                raise SafeFailure("invalid_arguments")
            seen.add(key)
            index += 1
            value = argv[index]
            if not value or value.startswith("--"):
                raise SafeFailure("invalid_arguments")
            options[key] = value
        else:
            raise SafeFailure("invalid_arguments")
        index += 1
    return options


def save_aggregate(path, text):
    fd = None
    created = False
    try:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(path, flags, 0o600)
        created = True
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            fd = None
            stream.write(text + "\n")
    except Exception:
        if fd is not None:
            try:
                os.close(fd)
            except Exception:
                pass
        if created:
            try:
                os.unlink(path)  # remove only this call's incomplete new file
            except Exception:
                pass
        raise SafeFailure("aggregate_output_failed") from None


def main(argv=None):
    result, code, output_path = aggregate("auth-only"), 2, None
    try:
        if argv is None:
            import sys
            argv = sys.argv[1:]
        args = parse_options(argv)
        if args["help"]:
            print("Read-only Zoom S2S source verification; aggregate-only output.\n"
                  "  --auth-only       Exact granted scopes only (default).\n"
                  "  --probe-latest    Explicit latest-held occurrence probe.\n"
                  "  --series-id ALLOWLISTED_SERIES  Requires probe; default training.\n"
                  "  --output NEW_AGGREGATE_JSON     Create new owner-only JSON.\n"
                  "  --self-test       Synthetic only; no real env/network/files.\n"
                  "Modes are mutually exclusive. See module documentation for limits.")
            return 0
        if args["mode"] == "self-test":
            if args["series"] is not None or args["output"] is not None:
                raise SafeFailure("invalid_arguments")
            return run_self_tests()
        output_path = args["output"]
        probe = args["mode"] == "probe-latest"
        if args["series"] is not None and not probe:
            raise SafeFailure("series_requires_explicit_probe")
        series = args["series"] if args["series"] is not None else DEFAULT_SERIES
        if series not in SERIES_ALLOWLIST:
            raise SafeFailure("series_not_allowlisted")
        result = aggregate("probe-latest" if probe else "auth-only")
        credentials = runtime_credentials()  # ONLY live runtime reaches env
        result, code = verify(ZoomHTTP(), credentials, probe, series)
    except SafeFailure as exc:
        result["category"] = exc.category
    except KeyboardInterrupt:
        result["category"] = "interrupted"
    except Exception:
        result["category"] = "unexpected_error"
    try:
        text = json.dumps(result, sort_keys=True, indent=2, allow_nan=False)
        if output_path is not None:
            try:
                save_aggregate(output_path, text)
            except SafeFailure:
                result["category"] = "aggregate_output_failed"
                code = 4
                text = json.dumps(result, sort_keys=True, indent=2, allow_nan=False)
        print(text)
    except Exception:
        return 4
    return code


def run_self_tests():
    """Synthetic only: injected fake credentials/responses, blocked real access.

    Custom unittest collection deliberately never prints tracebacks, assertion
    messages, request objects, raw fake responses, or exception text. No output
    file is created. The guard replaces os.environ without inspecting it.
    """
    import unittest
    from unittest.mock import patch

    fake_credentials = ("FAKE_ACCOUNT", "FAKE_CLIENT", "FAKE_SECRET")
    fixed_now = dt.datetime(2026, 11, 16, 12, 0, tzinfo=UTC)

    def auth_payload(**changes):
        payload = {"scope": " ".join(SCOPES), "access_token": "FAKE_TOKEN",
                   "token_type": "bearer", "expires_in": 3600,
                   "api_url": "https://untrusted.invalid"}
        payload.update(changes)
        return payload

    def instance_payload(rows=None):
        return {"meetings": rows if rows is not None else [
            {"start_time": "2026-11-15T12:00:00Z", "uuid": "FAKE_OCCURRENCE=="}]}

    def page(rows=None, total=None, next_token=""):
        rows = rows if rows is not None else [{"user_email": "fake@example.invalid", "name": "FAKE_NAME"}]
        return {"participants": rows, "total_records": len(rows) if total is None else total,
                "next_page_token": next_token, "page_size": 100}

    class FakeHTTP:
        def __init__(self, responses):
            self.responses, self.calls = list(responses), []

        def request_json(self, method, url, headers, body=None):
            self.calls.append((method, url, headers, body))
            if not self.responses:
                raise SafeFailure("unexpected_error")
            response = self.responses.pop(0)
            if isinstance(response, Exception):
                raise response
            return 200, response

    class FakeResponse(io.BytesIO):
        def __init__(self, body, headers=None, status=200):
            super().__init__(body)
            self.headers = headers if headers is not None else {"Content-Type": "application/json"}
            self.status = status

        def getcode(self):
            return self.status

    class FakeOpener:
        def __init__(self, response):
            self.response, self.calls = response, []

        def open(self, request, timeout):
            self.calls.append((request, timeout))
            if isinstance(self.response, Exception):
                raise self.response
            return self.response

    class ForbiddenEnvironment:
        def get(self, *unused, **kwargs):
            raise AssertionError("environment access forbidden in synthetic checks")

        def __iter__(self):
            raise AssertionError("environment access forbidden in synthetic checks")

        def __getitem__(self, unused):
            raise AssertionError("environment access forbidden in synthetic checks")

    class Checks(unittest.TestCase):
        def exercise(self, responses, probe=True, series=DEFAULT_SERIES):
            fake = FakeHTTP(responses)
            result, code = verify(fake, fake_credentials, probe, series, fixed_now)
            # Assert no sensitive sentinels, meeting IDs or UUIDs in aggregate.
            text = json.dumps(result)
            for sentinel in ("FAKE_ACCOUNT", "FAKE_CLIENT", "FAKE_SECRET", "FAKE_TOKEN",
                             "FAKE_NAME", "FAKE_OCCURRENCE", "fake@example.invalid",
                             "UNEXPECTED_PRIVATE_SCOPE", "RAW_PRIVATE_ERROR", *SERIES_ALLOWLIST):
                self.assertNotIn(sentinel, text)
            self.assertEqual(result["attendance_assessment"], "not_performed")
            return fake, result, code

        def assert_scope_diagnostics(self, result, allowed=None, missing=None, unexpected=None):
            auth = result["auth"]
            self.assertEqual([auth["granted_allowed_scopes"], auth["missing_required_scopes"],
                              auth["unexpected_scope_present"]], [allowed, missing, unexpected])

        def test_default_auth_only_and_basic_form(self):
            fake, result, code = self.exercise([auth_payload()], probe=False)
            self.assertEqual(code, 0)
            self.assertEqual(len(fake.calls), 1)
            method, url, headers, body = fake.calls[0]
            self.assertEqual((method, url), ("POST", OAUTH_URL))
            self.assertEqual(urllib.parse.urlsplit(url).query, "")
            self.assertEqual(headers["Authorization"], "Basic " + base64.b64encode(b"FAKE_CLIENT:FAKE_SECRET").decode())
            self.assertEqual(urllib.parse.parse_qs(body.decode()), {"grant_type": ["account_credentials"], "account_id": ["FAKE_ACCOUNT"]})
            self.assertEqual(result["source_sufficiency"], "not_assessed")
            self.assert_scope_diagnostics(result, list(SCOPES), [], False)
            self.assertEqual(result["auth"]["category"], "verified")

        def test_exact_scope_order_independent(self):
            for scope in (" ".join(reversed(SCOPES)), "  ".join(SCOPES)):
                fake, result, code = self.exercise([auth_payload(scope=scope)], probe=False)
                self.assertEqual((code, len(fake.calls)), (0, 1))
                self.assert_scope_diagnostics(result, list(SCOPES), [], False)
                self.assertEqual(result["auth"]["scope_verification"], "exact")
                self.assertEqual(result["auth"]["category"], "verified")

        def test_missing_unexpected_duplicate_unverifiable_scopes(self):
            missing_scope = auth_payload()
            del missing_scope["scope"]
            invalid_scopes = (None, False, 1, [], {}, "", "X" * 8193,
                              " ".join("FAKE_SCOPE_" + str(index) for index in range(33)),
                              " ".join(SCOPES) + " " + SCOPES[0], "\t".join(SCOPES),
                              " " + " ".join(SCOPES), " ".join(SCOPES) + " ",
                              "bad\"scope", "bad\\scope", "bad\nscope", "bad\rscope",
                              "bad\x00scope", "bad\x7fscope", "bad\u00e9scope")
            for payload in [missing_scope] + [auth_payload(scope=scope) for scope in invalid_scopes]:
                with self.subTest():
                    fake, result, code = self.exercise([payload])
                    self.assertEqual((code, len(fake.calls)), (2, 1))
                    self.assertFalse(any(call[0] == "GET" for call in fake.calls))
                    self.assert_scope_diagnostics(result)
                    self.assertEqual(result["category"], "scopes_unverifiable")
                    self.assertEqual(result["auth"]["category"], "scopes_unverifiable")
                    self.assertEqual(result["auth"]["http_status"], 200)
                    self.assertEqual(result["auth"]["scope_verification"], "unverifiable")

        def test_valid_scope_mismatch_has_known_diagnostics(self):
            cases = ((SCOPES[0], [SCOPES[0]], [SCOPES[1]], False),
                     (SCOPES[1], [SCOPES[1]], [SCOPES[0]], False),
                     (" ".join(SCOPES) + " UNEXPECTED_PRIVATE_SCOPE", list(SCOPES), [], True),
                     (SCOPES[0] + " UNEXPECTED_PRIVATE_SCOPE", [SCOPES[0]], [SCOPES[1]], True),
                     ("UNEXPECTED_PRIVATE_SCOPE", [], list(SCOPES), True))
            for scope, allowed, missing, unexpected in cases:
                with self.subTest():
                    fake, result, code = self.exercise([auth_payload(scope=scope)])
                    self.assertEqual((code, len(fake.calls)), (2, 1))
                    self.assertFalse(any(call[0] == "GET" for call in fake.calls))
                    self.assert_scope_diagnostics(result, allowed, missing, unexpected)
                    self.assertEqual(result["category"], "scope_mismatch")
                    self.assertEqual(result["auth"]["category"], "scope_mismatch")
                    self.assertEqual(result["auth"]["scope_verification"], "rejected")

        def test_auth_failures_leave_scope_diagnostics_unknown(self):
            for category, status in (("unauthorized", 401), ("forbidden", 403),
                                     ("redirect_blocked", 302), ("timeout", None),
                                     ("transport_error", None), ("invalid_json", 200),
                                     ("response_too_large", 200)):
                fake, result, code = self.exercise([SafeFailure(category, status)])
                self.assertEqual((code, len(fake.calls)), (2, 1))
                self.assertFalse(any(call[0] == "GET" for call in fake.calls))
                self.assert_scope_diagnostics(result)
                self.assertEqual(result["category"], category)
                self.assertEqual(result["auth"]["category"], category)
                self.assertEqual(result["auth"]["http_status"], status)
                self.assertEqual(result["auth"]["scope_verification"], "unverifiable")

        def test_unverifiable_token_stops_before_source(self):
            for change in ({"access_token": "bad\nheader"}, {"access_token": None}, {"token_type": "other"}, {"expires_in": 0}, {"expires_in": True}):
                fake, result, code = self.exercise([auth_payload(**change)])
                self.assertEqual((code, len(fake.calls)), (2, 1))
                self.assertEqual(result["category"], "token_response_unverifiable")
                self.assert_scope_diagnostics(result, list(SCOPES), [], False)

        def test_invalid_allowlist_stops_before_auth(self):
            fake, result, code = self.exercise([], series="not-authorized")
            self.assertEqual((code, len(fake.calls)), (2, 0))
            self.assertEqual(result["category"], "series_not_allowlisted")
            self.assert_scope_diagnostics(result)
            self.assertEqual(result["auth"]["category"], "not_started")

        def test_all_four_series_allowed_individually(self):
            for series in SERIES_ALLOWLIST:
                fake, unused, code = self.exercise([auth_payload(), instance_payload(), page()], series=series)
                self.assertEqual((code, len(fake.calls)), (0, 3))
                self.assertIn("/" + series + "/instances?", fake.calls[1][1])

        def test_latest_provider_timestamp_and_fixed_host(self):
            rows = [{"start_time": "2026-11-13T12:00:00Z", "uuid": "OLDER=="},
                    {"start_time": "2026-11-17T12:00:00Z", "uuid": "FUTURE=="},
                    {"start_time": "2026-11-15T07:00:00-05:00", "uuid": "FAKE_OCCURRENCE=="},
                    {"start_time": "2026-10-01T12:00:00Z", "uuid": "OUTSIDE=="}]
            fake, result, code = self.exercise([auth_payload(), instance_payload(rows), page()])
            self.assertEqual(code, 0)
            self.assertIn("FAKE_OCCURRENCE%3D%3D/participants?page_size=100", fake.calls[2][1])
            self.assertEqual(result["instances"]["held_instance_rows_in_window"], 2)
            self.assertTrue(all(call[1].startswith(API_HOST + "/") for call in fake.calls[1:]))
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(fake.calls[1][1]).query)
            self.assertEqual(query, {"from": ["2026-10-19"], "to": ["2026-11-16"]})

        def test_double_encoded_uuid(self):
            for uuid in ("/FAKE//VALUE==", "FAKE//VALUE=="):
                rows = [{"start_time": "2026-11-15T12:00:00Z", "uuid": uuid}]
                fake, unused, code = self.exercise([auth_payload(), instance_payload(rows), page()])
                self.assertEqual(code, 0)
                self.assertIn("%252F", fake.calls[2][1])
                self.assertNotIn("//VALUE", fake.calls[2][1])

        def test_trailing_window_boundary(self):
            for stamp, expected in (("2026-10-19T12:00:00Z", 0), ("2026-10-19T11:59:59Z", 3), ("2026-11-16T12:00:00Z", 0)):
                responses = [auth_payload(), instance_payload([{"start_time": stamp, "uuid": "BOUNDARY=="}])]
                if expected == 0:
                    responses.append(page())
                fake, unused, code = self.exercise(responses)
                self.assertEqual(code, expected)
                self.assertEqual(len(fake.calls), 3 if expected == 0 else 2)

        def test_empty_and_outside_instances_unknown_not_attendance(self):
            for rows in ([], [{"start_time": "2026-10-01T12:00:00Z", "uuid": "OLD=="}]):
                fake, result, code = self.exercise([auth_payload(), instance_payload(rows)])
                self.assertEqual((code, len(fake.calls)), (3, 2))
                self.assertEqual(result["source_sufficiency"], "insufficient_or_unknown")
                self.assertEqual(result["report"]["coverage"], "unknown")

        def test_invalid_timestamps_uuids_and_ambiguous_latest(self):
            invalid_rows = [
                [{"start_time": "not-a-timestamp", "uuid": "VALUE=="}],
                [{"start_time": "2026-11-15T12:00:00", "uuid": "VALUE=="}],
                [{"start_time": "2026-11-15T12:00:00Z"}],
                [{"start_time": "2026-11-15T12:00:00Z", "uuid": "123456"}],
                [{"start_time": "2026-11-15T12:00:00Z", "uuid": "https://evil.invalid"}],
                [{"start_time": "2026-11-15T12:00:00Z", "uuid": "A=="}, {"start_time": "2026-11-15T12:00:00Z", "uuid": "B=="}],
            ]
            for rows in invalid_rows:
                fake, unused, code = self.exercise([auth_payload(), instance_payload(rows)])
                self.assertEqual((code, len(fake.calls)), (3, 2))

        def test_instance_response_caps_and_incomplete_list(self):
            for payload in ({"meetings": "bad"}, instance_payload([{}] * (INSTANCE_CAP + 1)),
                            dict(instance_payload(), next_page_token="MORE"), dict(instance_payload(), total_records=2)):
                fake, unused, code = self.exercise([auth_payload(), payload])
                self.assertEqual((code, len(fake.calls)), (3, 2))

        def test_complete_three_page_counts_no_deduplication(self):
            row = {"user_email": "fake@example.invalid", "name": "FAKE_NAME"}
            fake, result, code = self.exercise([auth_payload(), instance_payload(),
                                               page([row] * 100, 201, "NEXT1"),
                                               page([row] * 100, 201, "NEXT2"), page([row], 201)])
            self.assertEqual((code, len(fake.calls)), (0, 5))
            self.assertEqual(result["report"]["participant_rows"], 201)
            self.assertEqual(result["report"]["rows_with_reportable_email"], 201)
            self.assertEqual(result["report"]["coverage"], "complete")
            self.assertTrue(all(urllib.parse.parse_qs(urllib.parse.urlsplit(call[1]).query)["page_size"] == ["100"] for call in fake.calls[2:]))

        def test_page_cap_partial_no_fourth_read(self):
            row = {"user_email": "fake@example.invalid"}
            fake, result, code = self.exercise([auth_payload(), instance_payload(),
                                               page([row] * 100, 400, "NEXT1"),
                                               page([row] * 100, 400, "NEXT2"),
                                               page([row] * 100, 400, "NEXT3")])
            self.assertEqual((code, len(fake.calls)), (3, 5))
            self.assertEqual(result["report"]["coverage"], "partial")
            self.assertEqual(result["report"]["category"], "page_cap_reached")
            self.assertEqual(result["report"]["rows_with_reportable_email"], 300)

        def test_missing_empty_malformed_emails_unknown(self):
            rows = [{}, {"email": "ignored@example.invalid"}, {"user_email": ""},
                    {"user_email": "   "}, {"user_email": "bad"}, {"user_email": "x@@y"},
                    {"user_email": "x @y"}, {"user_email": None}, {"user_email": "fake@example.invalid"}]
            unused, result, code = self.exercise([auth_payload(), instance_payload(), page(rows)])
            self.assertEqual(code, 3)
            self.assertEqual(result["report"]["rows_with_reportable_email"], 1)
            self.assertEqual(result["report"]["rows_without_reportable_email"], 8)
            self.assertEqual(result["report"]["email_coverage"], "partial")
            unused, empty, code = self.exercise([auth_payload(), instance_payload(), page([])])
            self.assertEqual(code, 3)
            self.assertEqual(empty["report"]["email_coverage"], "unknown")

        def test_report_unavailable_rate_limit_no_retry(self):
            for status in (400, 401, 403, 404, 429, 500):
                fake, result, code = self.exercise([auth_payload(), instance_payload(), SafeFailure(status_category(status), status)])
                self.assertEqual((code, len(fake.calls)), (3, 3))
                self.assertEqual(result["report"]["http_statuses"], [status])
                self.assertEqual(result["report"]["coverage"], "unknown")

        def test_second_page_error_preserves_partial_aggregates(self):
            fake, result, code = self.exercise([auth_payload(), instance_payload(), page(total=2, next_token="NEXT"), SafeFailure("rate_limited", 429)])
            self.assertEqual((code, len(fake.calls)), (3, 4))
            self.assertEqual(result["report"]["participant_rows"], 1)
            self.assertEqual(result["report"]["coverage"], "partial")
            self.assertEqual(result["report"]["http_statuses"], [200, 429])

        def test_malformed_pagination_and_totals_fail_closed(self):
            bad_pages = [dict(page(), total_records=True), dict(page(), total_records=2),
                         dict(page(), next_page_token=None), dict(page(), next_page_token="X" * 4097),
                         dict(page(), next_page_token="bad\nvalue"), dict(page(), participants=[None]),
                         dict(page(), participants=[{}] * 101), dict(page(), page_size=101)]
            for bad in bad_pages:
                fake, result, code = self.exercise([auth_payload(), instance_payload(), bad])
                self.assertEqual((code, len(fake.calls)), (3, 3))
                self.assertNotEqual(result["report"]["coverage"], "complete")
            for final in (page(total=3), page(total=2, next_token="REPEAT")):
                fake, result, code = self.exercise([auth_payload(), instance_payload(), page(total=2, next_token="REPEAT"), final])
                self.assertEqual((code, len(fake.calls)), (3, 4))
                self.assertEqual(result["report"]["coverage"], "partial")

        def test_sensitive_unexpected_errors_are_fixed_categories(self):
            for responses, expected in (([RuntimeError("RAW_PRIVATE_ERROR FAKE_TOKEN")], 2),
                                        ([auth_payload(), RuntimeError("RAW_PRIVATE_ERROR")], 3),
                                        ([auth_payload(), instance_payload(), RuntimeError("RAW_PRIVATE_ERROR")], 3)):
                unused, result, code = self.exercise(responses)
                self.assertEqual(code, expected)
                self.assertIn("unexpected_error", json.dumps(result))
                if expected == 2:
                    self.assert_scope_diagnostics(result)

        def test_transport_body_caps_json_and_header_validation(self):
            cases = [(b"x" * (AUTH_BODY_CAP + 1), None, "response_too_large"),
                     (b"{}", {"Content-Type": "application/json", "Content-Length": str(AUTH_BODY_CAP + 1)}, "response_too_large"),
                     (b"{}", {"Content-Type": "text/html"}, "unexpected_content_type"),
                     (b"{}", {"Content-Type": "application/json", "Content-Encoding": "gzip"}, "compressed_response_rejected"),
                     (b'{"x":1,"x":2}', None, "invalid_json"), (b"[]", None, "invalid_response_shape"),
                     (b'{"x":NaN}', None, "invalid_json"), (b"RAW_PRIVATE_ERROR", None, "invalid_json")]
            for body, headers, expected in cases:
                fake = FakeOpener(FakeResponse(body, headers))
                with self.assertRaises(SafeFailure) as caught:
                    ZoomHTTP(fake).request_json("POST", OAUTH_URL, {}, b"safe")
                self.assertEqual(caught.exception.category, expected)
                self.assertEqual(fake.calls[0][1], SOCKET_TIMEOUT)

        def test_http_error_body_not_read_and_redirects_blocked(self):
            class UnreadableBody:
                def __init__(self):
                    self.closed = False
                def read(self, *unused):
                    raise AssertionError("error body must not be read")
                def close(self):
                    self.closed = True
            for status in (301, 302, 303, 307, 308, 401, 429, 500):
                body = UnreadableBody()
                error = urllib.error.HTTPError(OAUTH_URL, status, "RAW_PRIVATE_ERROR", {}, body)
                fake = FakeOpener(error)
                with self.assertRaises(SafeFailure) as caught:
                    ZoomHTTP(fake).request_json("POST", OAUTH_URL, {}, b"safe")
                self.assertEqual(caught.exception.category, status_category(status))
                self.assertEqual(len(fake.calls), 1)
                self.assertTrue(body.closed)
            self.assertIsNone(NoRedirect().redirect_request(None, None, 302, "private", {}, "https://untrusted.invalid"))
            # Synthetic context has no trust-store/env loading and makes no calls.
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                                urllib.request.HTTPSHandler(context=context), NoRedirect())
            self.assertTrue(any(isinstance(handler, NoRedirect) for handler in opener.handlers))
            self.assertFalse(any(type(handler) is urllib.request.HTTPRedirectHandler for handler in opener.handlers))

        def test_host_method_form_caps_and_transport_errors(self):
            fake = FakeOpener(FakeResponse(b"{}"))
            http = ZoomHTTP(fake)
            for method, url, body in (("GET", "http://api.zoom.us/v2/past_meetings/83553279771/instances", None),
                                      ("GET", "https://api.zoom.us.evil.invalid/v2/past_meetings/83553279771/instances", None),
                                      ("POST", OAUTH_URL + "?secret=private", b"x"),
                                      ("DELETE", API_HOST + "/v2/past_meetings/83553279771/instances", None),
                                      ("POST", OAUTH_URL, b"x" * (FORM_CAP + 1))):
                with self.assertRaises(SafeFailure):
                    http.request_json(method, url, {}, body)
            self.assertEqual(len(fake.calls), 0)
            for error, category in ((TimeoutError("RAW_PRIVATE_ERROR"), "timeout"),
                                    (urllib.error.URLError("RAW_PRIVATE_ERROR"), "transport_error"),
                                    (RuntimeError("RAW_PRIVATE_ERROR"), "unexpected_error")):
                with self.assertRaises(SafeFailure) as caught:
                    ZoomHTTP(FakeOpener(error)).request_json("POST", OAUTH_URL, {}, b"safe")
                self.assertEqual(caught.exception.category, category)

        def test_credential_validation_uses_only_fake_getter(self):
            mapping = dict(zip(("ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET"), fake_credentials))
            self.assertEqual(runtime_credentials(mapping.get), fake_credentials)
            for change in ({"ZOOM_CLIENT_SECRET": None}, {"ZOOM_CLIENT_ID": "bad:client"},
                           {"ZOOM_CLIENT_SECRET": "bad\nsecret"}, {"ZOOM_ACCOUNT_ID": " x "},
                           {"ZOOM_CLIENT_SECRET": "x" * 4097}):
                with self.assertRaises(SafeFailure):
                    runtime_credentials(dict(mapping, **change).get)

        def test_cli_default_and_safe_invalid_arguments(self):
            captured = io.StringIO()
            fake = FakeHTTP([auth_payload()])
            with patch(__name__ + ".runtime_credentials", return_value=fake_credentials), patch(__name__ + ".ZoomHTTP", return_value=fake), patch("sys.stdout", captured):
                self.assertEqual(main([]), 0)
            self.assertEqual(json.loads(captured.getvalue())["mode"], "auth-only")
            self.assertEqual(len(fake.calls), 1)
            for argv in (["--series-id", "PRIVATE_ID"], ["--probe-latest", "--series-id", "PRIVATE_ID"], ["--bad", "PRIVATE_ID"], ["--auth-only", "--probe-latest"]):
                captured = io.StringIO()
                with patch("sys.stdout", captured):
                    self.assertEqual(main(argv), 2)
                self.assertNotIn("PRIVATE_ID", captured.getvalue())
                result = json.loads(captured.getvalue())
                self.assert_scope_diagnostics(result)
                self.assertEqual(result["auth"]["category"], "not_started")

        def test_optional_output_mock_only_owner_permissions_no_overwrite(self):
            with patch("os.open", return_value=123) as opened, patch("os.fdopen", return_value=io.StringIO()) as stream:
                save_aggregate("FAKE_PATH", '{"aggregate":true}')
                self.assertEqual(opened.call_args.args[2], 0o600)
                self.assertTrue(opened.call_args.args[1] & os.O_EXCL)
                self.assertTrue(opened.call_args.args[1] & os.O_NOFOLLOW)
                self.assertTrue(stream.return_value.closed)
            with patch("os.open", side_effect=FileExistsError("PRIVATE_PATH")), patch("os.unlink") as unlink:
                with self.assertRaises(SafeFailure) as caught:
                    save_aggregate("FAKE_PATH", "{}")
                self.assertEqual(caught.exception.category, "aggregate_output_failed")
                unlink.assert_not_called()

    class QuietResult(unittest.TestResult):
        def __init__(self):
            super().__init__()
            self.failed_checks = []
        def addFailure(self, test, err):
            self.failed_checks.append(test._testMethodName)
        def addError(self, test, err):
            self.failed_checks.append(test._testMethodName)
        def addSubTest(self, test, subtest, err):
            if err is not None:
                self.failed_checks.append(test._testMethodName)

    suite = unittest.defaultTestLoader.loadTestsFromTestCase(Checks)
    names = [test._testMethodName for test in suite]
    result = QuietResult()
    # No env values are copied/read. No network, DB or output-file calls occur.
    with patch.object(os, "environ", ForbiddenEnvironment()), \
         patch("os.getenv", side_effect=AssertionError("real env forbidden")), \
         patch("urllib.request.OpenerDirector.open", side_effect=AssertionError("real network forbidden")), \
         patch("socket.create_connection", side_effect=AssertionError("real network forbidden")), \
         patch("socket.socket", side_effect=AssertionError("real sockets forbidden")), \
         patch("os.open", side_effect=AssertionError("real file creation forbidden")), \
         patch("os.unlink", side_effect=AssertionError("real file deletion forbidden")):
        suite.run(result)
    summary = {"mode": "self-test", "category": "synthetic_checks_failed" if result.failed_checks else "synthetic_checks_passed",
               "checks_run": result.testsRun, "failed_checks": sorted(set(result.failed_checks)),
               "synthetic_check_names": names, "live_environment_access": False,
               "live_network_access": False, "database_access": False, "output_files_created": False}
    print(json.dumps(summary, sort_keys=True, indent=2))
    return 1 if result.failed_checks else 0


if __name__ == "__main__":
    raise SystemExit(main())
