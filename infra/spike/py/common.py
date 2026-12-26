"""検証 script の共通処理。結果は lib.sh の emit と同じ形式で出す。"""

import contextlib
import json
import os
import time
import urllib.request

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

ENDPOINT = os.environ["AWS_ENDPOINT_URL"]
assert ENDPOINT.startswith("http://127.0.0.1:"), "endpoint が 127.0.0.1 ではありません"
RESULT = f"{os.environ['SPIKE_WORK']}/results/{os.environ['CHECK_NAME']}.tsv"
REGION = os.environ["AWS_REGION"]
# 同じ volume で再実行しても、前回の資源と混ざらないようにする。
RUN = str(int(time.time()))


def emit(level, name, value=""):
    line = f"{level}\t{name}\t{' '.join(str(value).split())[:600]}"
    print(line, flush=True)
    with open(RESULT, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def info(name, value):
    emit("INFO", name, value)


def check(name, ok, value=""):
    emit("PASS" if ok else "FAIL", name, value)


@contextlib.contextmanager
def item(name):
    """途中で例外が出ても次の項目へ進む。"""
    try:
        yield
    except Exception as e:  # noqa: BLE001
        emit("FAIL", name, f"{type(e).__name__}: {e}")


def client(service, **kw):
    kw.setdefault("config", Config(retries={"max_attempts": 1}))
    return boto3.client(service, endpoint_url=ENDPOINT, **kw)


def refused(fn):
    """(拒否されたか, 内容) を返す。"""
    try:
        r = fn()
    except ClientError as e:
        return True, f"{e.response['Error']['Code']}: {e.response['Error']['Message']}"
    return False, f"成功した: {str(r)[:200]}"


def expect_refused(name, fn):
    ok, detail = refused(fn)
    check(name, ok, detail)


def wait_until(fn, timeout=60, interval=1.0):
    """fn が真を返すまで待つ。(値, 経過秒) を返す。"""
    start = time.time()
    last = None
    while time.time() - start < timeout:
        try:
            v = fn()
            if v:
                return v, round(time.time() - start, 1)
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(interval)
    raise TimeoutError(f"{timeout}s 以内に条件を満たしません: {last}")


def http(url, method="GET", data=None, headers=None, timeout=10, context=None):
    """(status, body, headers)。4xx/5xx も例外にしない。"""
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=context) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def ses_messages():
    return json.loads(http(f"{ENDPOINT}/_aws/ses")[1])["messages"]
