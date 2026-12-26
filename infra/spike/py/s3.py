"""S3 の検証。引数は項目名に付ける label(署名検証の有無)。"""

import hashlib
import sys
import time

from botocore.config import Config

from common import ENDPOINT, RUN, check, client, expect_refused, http, info, item

LABEL = sys.argv[1]
cfg = Config(signature_version="s3v4", s3={"addressing_style": "path"}, retries={"max_attempts": 1})
s3 = client("s3", config=cfg)
B = f"spike-s3-{LABEL}-{RUN}"
s3.create_bucket(Bucket=B, CreateBucketConfiguration={"LocationConstraint": "ap-northeast-1"})


def n(name):
    return f"[{LABEL}] {name}"


def url(op, key, expires=60, **params):
    return s3.generate_presigned_url(op, Params={"Bucket": B, "Key": key, **params}, ExpiresIn=expires)


with item(n("署名付きURL")):
    st, _, _ = http(url("put_object", "a.txt"), "PUT", b"hello")
    check(n("署名付きURLのPUT"), st == 200, st)
    st, body, _ = http(url("get_object", "a.txt"))
    check(n("署名付きURLのGET"), st == 200 and body == b"hello", f"{st} {body[:50]}")
    g, p = url("get_object", "a.txt", 1), url("put_object", "exp.txt", 1)
    time.sleep(3)
    st = http(g)[0]
    check(n("期限切れURLのGET拒否"), st == 403, st)
    st = http(p, "PUT", b"x")[0]
    check(n("期限切れURLのPUT拒否"), st == 403, st)
    good = url("get_object", "a.txt")
    head, sig = good.split("X-Amz-Signature=")
    bad = head + "X-Amz-Signature=" + ("0" if sig[0] != "0" else "1") + sig[1:]
    st = http(bad)[0]
    check(n("署名を改ざんしたGET拒否"), st == 403, st)
    s3.put_object(Bucket=B, Key="secret.txt", Body=b"other")
    st = http(good.replace("/a.txt?", "/secret.txt?"))[0]
    check(n("keyを差し替えたGET拒否"), st == 403, st)
    st = http(url("put_object", "a2.txt").replace("/a2.txt?", "/a3.txt?"), "PUT", b"x")[0]
    check(n("keyを差し替えたPUT拒否"), st == 403, st)
    st = http(good.replace("X-Amz-Expires=60", "X-Amz-Expires=6000"))[0]
    check(n("期限を書き換えたGET拒否"), st == 403, st)
    wrong = client("s3", config=cfg, aws_access_key_id="test", aws_secret_access_key="wrong-secret")
    st = http(wrong.generate_presigned_url("get_object", Params={"Bucket": B, "Key": "a.txt"}))[0]
    check(n("誤ったsecretで署名したGET拒否"), st == 403, st)
    st = http(f"{ENDPOINT}/{B}/a.txt")[0]
    check(n("署名なし(匿名)GETの拒否"), st == 403, st)
    st = http(f"{ENDPOINT}/{B}/anon.txt", "PUT", b"x")[0]
    check(n("署名なし(匿名)PUTの拒否"), st == 403, st)

def bucket_policy():
    with item(n("bucket policy")):
        s3.put_bucket_policy(Bucket=B, Policy='{"Version":"2012-10-17","Statement":[{"Effect":"Deny","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::%s/*"}]}' % B)
        expect_refused(n("bucket policyのDeny(testの認証情報)"), lambda: s3.get_object(Bucket=B, Key="a.txt"))
        st = http(url("get_object", "a.txt"))[0]
        check(n("bucket policyのDeny(署名付きURL)"), st == 403, st)
        s3.delete_bucket_policy(Bucket=B)


if LABEL != "default":
    if LABEL == "enforce":
        bucket_policy()
    sys.exit(0)

PART = 5 * 1024 * 1024
parts_data = [b"a" * PART, b"b" * PART, b"c" * 1024]
whole = hashlib.sha256(b"".join(parts_data)).hexdigest()


def multipart(key, upload_part):
    up = s3.create_multipart_upload(Bucket=B, Key=key)["UploadId"]
    parts = [{"PartNumber": i, "ETag": upload_part(key, up, i, d)} for i, d in enumerate(parts_data, 1)]
    r = s3.complete_multipart_upload(Bucket=B, Key=key, UploadId=up, MultipartUpload={"Parts": parts})
    got = s3.get_object(Bucket=B, Key=key)["Body"].read()
    return hashlib.sha256(got).hexdigest() == whole, r["ETag"]


def part_presigned(key, up, i, d):
    u = url("upload_part", key, UploadId=up, PartNumber=i)
    st, body, h = http(u, "PUT", d, timeout=60)
    assert st == 200, body[:200]
    return h["ETag"]


with item(n("multipart")):
    ok, etag = multipart("mp-api", lambda k, u, i, d: s3.upload_part(Bucket=B, Key=k, UploadId=u, PartNumber=i, Body=d)["ETag"])
    check(n("multipart(API, 5MB x2 + 1KB)"), ok and etag.strip('"').endswith("-3"), etag)
    ok, etag = multipart("mp-url", part_presigned)
    check(n("multipart(part を署名付きURLで)"), ok, etag)
    up = s3.create_multipart_upload(Bucket=B, Key="small")["UploadId"]
    ps = [{"PartNumber": i, "ETag": s3.upload_part(Bucket=B, Key="small", UploadId=up, PartNumber=i, Body=b"x")["ETag"]} for i in (1, 2)]
    expect_refused(n("5MB未満の中間partの拒否"), lambda: s3.complete_multipart_upload(Bucket=B, Key="small", UploadId=up, MultipartUpload={"Parts": ps}))

with item(n("SSE")):
    s3.put_object(Bucket=B, Key="sse-s3", Body=b"enc", ServerSideEncryption="AES256")
    r = s3.get_object(Bucket=B, Key="sse-s3")
    check(n("SSE-S3の指定と読み出し"), r["Body"].read() == b"enc" and r.get("ServerSideEncryption") == "AES256", r.get("ServerSideEncryption"))
    kid = client("kms").create_key()["KeyMetadata"]["KeyId"]
    s3.put_object(Bucket=B, Key="sse-kms", Body=b"enc", ServerSideEncryption="aws:kms", SSEKMSKeyId=kid)
    r = s3.get_object(Bucket=B, Key="sse-kms")
    check(n("SSE-KMSの指定と読み出し"), r["Body"].read() == b"enc" and r.get("ServerSideEncryption") == "aws:kms" and kid in r.get("SSEKMSKeyId", ""), f"{r.get('ServerSideEncryption')} {r.get('SSEKMSKeyId')}")
    client("kms").disable_key(KeyId=kid)
    ok = True
    try:
        s3.get_object(Bucket=B, Key="sse-kms")
        ok = False
    except Exception as e:  # noqa: BLE001
        info(n("無効化した鍵のSSE-KMS読み出し"), e)
    if not ok:
        check(n("無効化した鍵のSSE-KMS読み出し拒否"), False, "読み出せた(暗号化は属性の記録だけの可能性)")
    s3.put_bucket_encryption(Bucket=B, ServerSideEncryptionConfiguration={"Rules": [{"ApplyServerSideEncryptionByDefault": {"SSEAlgorithm": "AES256"}}]})
    s3.put_object(Bucket=B, Key="sse-default", Body=b"d")
    v = s3.head_object(Bucket=B, Key="sse-default").get("ServerSideEncryption")
    check(n("bucket既定の暗号化"), v == "AES256", v)
    st = http(url("put_object", "sse-url", ServerSideEncryption="AES256"), "PUT", b"u", {"x-amz-server-side-encryption": "AES256"})[0]
    v = s3.head_object(Bucket=B, Key="sse-url").get("ServerSideEncryption")
    check(n("SSE指定つき署名付きURLのPUT"), st == 200 and v == "AES256", f"{st} {v}")

with item(n("tag")):
    s3.put_object(Bucket=B, Key="tagged", Body=b"t", Tagging="tenant=tenant-a&kind=attach")
    t = {x["Key"]: x["Value"] for x in s3.get_object_tagging(Bucket=B, Key="tagged")["TagSet"]}
    s3.put_object_tagging(Bucket=B, Key="tagged", Tagging={"TagSet": [{"Key": "tenant", "Value": "tenant-b"}]})
    t2 = {x["Key"]: x["Value"] for x in s3.get_object_tagging(Bucket=B, Key="tagged")["TagSet"]}
    check(n("object tag"), t == {"tenant": "tenant-a", "kind": "attach"} and t2 == {"tenant": "tenant-b"}, f"{t} -> {t2}")

with item(n("versioning")):
    s3.put_bucket_versioning(Bucket=B, VersioningConfiguration={"Status": "Enabled"})
    v1 = s3.put_object(Bucket=B, Key="v", Body=b"one")["VersionId"]
    s3.put_object(Bucket=B, Key="v", Body=b"two")
    d = s3.delete_object(Bucket=B, Key="v")
    expect_refused(n("削除marker後のGET"), lambda: s3.get_object(Bucket=B, Key="v"))
    old = s3.get_object(Bucket=B, Key="v", VersionId=v1)["Body"].read()
    check(n("旧版の読み出し"), old == b"one" and d.get("DeleteMarker") is True, old)
    s3.delete_object(Bucket=B, Key="v", VersionId=d["VersionId"])
    now = s3.get_object(Bucket=B, Key="v")["Body"].read()
    check(n("削除markerを消して復元"), now == b"two", now)
    s3.copy_object(Bucket=B, Key="v", CopySource={"Bucket": B, "Key": "v", "VersionId": v1})
    now = s3.get_object(Bucket=B, Key="v")["Body"].read()
    check(n("旧版のcopyで復元"), now == b"one", now)

with item(n("public access block")):
    s3.put_public_access_block(Bucket=B, PublicAccessBlockConfiguration=dict(BlockPublicAcls=True, IgnorePublicAcls=True, BlockPublicPolicy=True, RestrictPublicBuckets=True))
    c = s3.get_public_access_block(Bucket=B)["PublicAccessBlockConfiguration"]
    check(n("public access blockの設定と取得"), all(c.values()), c)
    pol = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::%s/*"}]}' % B
    expect_refused(n("BlockPublicPolicy中の公開policy登録拒否"), lambda: s3.put_bucket_policy(Bucket=B, Policy=pol))

with item(n("lifecycle")):
    s3.put_bucket_lifecycle_configuration(Bucket=B, LifecycleConfiguration={"Rules": [{"ID": "r", "Status": "Enabled", "Filter": {"Prefix": "logs/"}, "Expiration": {"Days": 30}, "Transitions": [{"Days": 10, "StorageClass": "GLACIER"}]}]})
    r = s3.get_bucket_lifecycle_configuration(Bucket=B)["Rules"]
    check(n("lifecycleの設定と取得(実行は未確認)"), r[0]["ID"] == "r", r)

with item(n("CORS")):
    s3.put_bucket_cors(Bucket=B, CORSConfiguration={"CORSRules": [{"AllowedOrigins": ["http://app.example.com"], "AllowedMethods": ["PUT", "GET"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"]}]})

    def preflight(origin):
        return http(f"{ENDPOINT}/{B}/a.txt", "OPTIONS", headers={"Origin": origin, "Access-Control-Request-Method": "PUT"})

    st, _, h = preflight("http://app.example.com")
    check(n("CORS preflight(許可origin)"), st == 200 and h.get("Access-Control-Allow-Origin") == "http://app.example.com", f"{st} {h.get('Access-Control-Allow-Origin')}")
    st, _, h = preflight("http://evil.example.net")
    check(n("CORS preflight(許可外origin)の拒否"), st == 403 and not h.get("Access-Control-Allow-Origin"), f"{st} {h.get('Access-Control-Allow-Origin')}")
    st, _, h = preflight("http://localhost:3000")
    info(n("CORS preflight(http://localhost:3000, 未許可)"), f"{st} {h.get('Access-Control-Allow-Origin')}")

bucket_policy()
