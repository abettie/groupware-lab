"""ElastiCache(Valkey)の検証。引数: create / verify ラベル / delete。"""

import os
import ssl
import subprocess
import sys

import redis

from common import check, client, info, item

ec = client("elasticache")
TOKEN = os.environ["CACHE_TOKEN"]
PLAIN, SECURE = "spike-plain", "spike-auth"


def endpoint(rg):
    ep = ec.describe_replication_groups(ReplicationGroupId=rg)["ReplicationGroups"][0]["NodeGroups"][0]["PrimaryEndpoint"]
    return ep["Address"], ep["Port"]


def conn(rg, **kw):
    return redis.Redis("127.0.0.1", endpoint(rg)[1], socket_timeout=5, decode_responses=True, **kw)


def secure(**kw):
    return conn(SECURE, ssl=True, ssl_cert_reqs=ssl.CERT_NONE, **kw)


def refused(name, fn):
    try:
        check(name, False, f"拒否されず成功した: {fn()}")
    except redis.RedisError as e:
        check(name, True, f"{type(e).__name__}: {e}")


def cli(args):
    r = subprocess.run(["docker", "run", "--rm", "--label", "gwspike=1", "--network", "gwspike-net", "valkey/valkey:8", "valkey-cli", *args], capture_output=True, text=True, timeout=30)
    return (r.stdout + r.stderr).strip()


if sys.argv[1] == "create":
    with item("作成"):
        ec.create_replication_group(ReplicationGroupId=PLAIN, ReplicationGroupDescription="spike", Engine="valkey", CacheNodeType="cache.t4g.micro", NumCacheClusters=1)
        ec.get_waiter("replication_group_available").wait(ReplicationGroupId=PLAIN)
        info("endpoint", endpoint(PLAIN))
        r = conn(PLAIN)
        r.set("tenant:a:k", "v1")
        check("valkeyの作成とSET/GET", r.get("tenant:a:k") == "v1", r.info("server").get("valkey_version"))
        check("別のコンテナから接続(Flociのコンテナ名)", cli(["-h", "gwspike-floci", "-p", str(endpoint(PLAIN)[1]), "get", "tenant:a:k"]) == "v1", "gwspike-floci")
        info("persistenceの設定", f"save={r.config_get('save')} appendonly={r.config_get('appendonly')}")
    with item("AUTHとTLS"):
        ec.create_replication_group(ReplicationGroupId=SECURE, ReplicationGroupDescription="spike", Engine="valkey", CacheNodeType="cache.t4g.micro", NumCacheClusters=1, TransitEncryptionEnabled=True, AuthToken=TOKEN)
        ec.get_waiter("replication_group_available").wait(ReplicationGroupId=SECURE)
        r = secure(password=TOKEN)
        r.set("k", "v2")
        check("TLS + AUTH tokenで接続", r.get("k") == "v2", endpoint(SECURE))
        refused("AUTH tokenなしの拒否", lambda: secure().ping())
        refused("誤ったAUTH tokenの拒否", lambda: secure(password=TOKEN + "x").ping())
        refused("TLSなしの平文接続の拒否", lambda: conn(SECURE, password=TOKEN).ping())
    names = subprocess.run(["docker", "ps", "--filter", "label=io.floci.service=elasticache", "--filter", "label=floci_namespace=gwspike", "--format", "{{.Names}}"], capture_output=True, text=True).stdout.split()
    info("メモリー", subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.Name}}={{.MemUsage}}", *names], capture_output=True, text=True).stdout)
elif sys.argv[1] == "verify":
    label = sys.argv[2]
    with item(f"{label}_データ"):
        v = conn(PLAIN).get("tenant:a:k")
        info(f"{label}_再起動後のデータ(平文)", f"{v!r} {'残る' if v == 'v1' else '消える'}")
    with item(f"{label}_AUTH"):
        v = secure(password=TOKEN).get("k")
        info(f"{label}_再起動後のデータ(TLS+AUTH)", f"{v!r} 接続とAUTHは有効")
else:
    for rg in (PLAIN, SECURE):
        with item(f"delete {rg}"):
            ec.delete_replication_group(ReplicationGroupId=rg)
