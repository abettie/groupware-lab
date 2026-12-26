"""CloudFront の検証。setup: 資源の作成 / test: host からの確認 / cleanup: 削除。"""

import base64
import datetime
import json
import os
import sys
import time

from botocore.signers import CloudFrontSigner
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from common import ENDPOINT, RUN, check, client, http, info, item

cf, s3, elb, ec2 = client("cloudfront"), client("s3"), client("elbv2"), client("ec2")
WORK = os.environ["SPIKE_WORK"]
STATE, KEY = f"{WORK}/cloudfront.json", f"{WORK}/cloudfront-key.pem"
PORT = ENDPOINT.rsplit(":", 1)[1]


def behavior(origin, **extra):
    b = {"TargetOriginId": origin, "ViewerProtocolPolicy": "allow-all", "MinTTL": 0, "DefaultTTL": 3600, "MaxTTL": 3600,
         "ForwardedValues": {"QueryString": origin == "alb", "Cookies": {"Forward": "none"}},
         "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}}
    b.update(extra)
    return b


def setup():
    bucket = f"spike-cf-{RUN}"
    s3.create_bucket(Bucket=bucket, CreateBucketConfiguration={"LocationConstraint": "ap-northeast-1"})
    for k, v in {"index.html": "s3-index-v1", "private/a.txt": "private-a", "fn/x.txt": "x"}.items():
        s3.put_object(Bucket=bucket, Key=k, Body=v.encode(), ContentType="text/plain", CacheControl="max-age=3600")
    vpc = ec2.describe_vpcs(Filters=[{"Name": "is-default", "Values": ["true"]}])["Vpcs"][0]["VpcId"]
    subnets = [s["SubnetId"] for s in ec2.describe_subnets(Filters=[{"Name": "vpc-id", "Values": [vpc]}])["Subnets"]][:2]
    lb = elb.create_load_balancer(Name=f"cf{RUN}", Subnets=subnets)["LoadBalancers"][0]
    elb.create_listener(LoadBalancerArn=lb["LoadBalancerArn"], Protocol="HTTP", Port=8080, DefaultActions=[{"Type": "fixed-response", "FixedResponseConfig": {"StatusCode": "200", "ContentType": "text/plain", "MessageBody": "from-alb"}}])

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    with open(os.open(KEY, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    pub = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    pk = cf.create_public_key(PublicKeyConfig={"CallerReference": RUN, "Name": f"pk{RUN}", "EncodedKey": pub})["PublicKey"]["Id"]
    kg = cf.create_key_group(KeyGroupConfig={"Name": f"kg{RUN}", "Items": [pk]})["KeyGroup"]["Id"]

    code = b"function handler(event){var r=event.request; if(r.uri==='/fn/hello'){return {statusCode:200,statusDescription:'OK',headers:{'x-fn':{value:'yes'}},body:'from-function'};} if(r.uri==='/fn/rewrite'){r.uri='/fn/x.txt';} return r;}"
    fn = cf.create_function(Name=f"fn{RUN}", FunctionConfig={"Comment": "spike", "Runtime": "cloudfront-js-2.0"}, FunctionCode=code)
    pubd = cf.publish_function(Name=f"fn{RUN}", IfMatch=fn["ETag"])["FunctionSummary"]["FunctionMetadata"]["FunctionARN"]
    oac = cf.create_origin_access_control(OriginAccessControlConfig={"Name": f"oac{RUN}", "SigningProtocol": "sigv4", "SigningBehavior": "always", "OriginAccessControlOriginType": "s3"})["OriginAccessControl"]["Id"]
    origins = [
        {"Id": "s3", "DomainName": f"{bucket}.s3.ap-northeast-1.amazonaws.com", "S3OriginConfig": {"OriginAccessIdentity": ""}, "OriginAccessControlId": oac},
        {"Id": "alb", "DomainName": lb["DNSName"], "CustomOriginConfig": {"HTTPPort": 8080, "HTTPSPort": 8443, "OriginProtocolPolicy": "http-only"}},
    ]
    paths = [
        behavior("alb", PathPattern="/api/*"),
        behavior("s3", PathPattern="/private/*", TrustedKeyGroups={"Enabled": True, "Quantity": 1, "Items": [kg]}),
        behavior("s3", PathPattern="/fn/*", FunctionAssociations={"Quantity": 1, "Items": [{"EventType": "viewer-request", "FunctionARN": pubd}]}),
    ]
    d = cf.create_distribution(DistributionConfig={"CallerReference": RUN, "Comment": "spike", "Enabled": True, "DefaultRootObject": "index.html",
                                                   "Origins": {"Quantity": 2, "Items": origins}, "DefaultCacheBehavior": behavior("s3"),
                                                   "CacheBehaviors": {"Quantity": 3, "Items": paths}})["Distribution"]
    s3.put_bucket_policy(Bucket=bucket, Policy=json.dumps({"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Service": "cloudfront.amazonaws.com"}, "Action": "s3:GetObject", "Resource": f"arn:aws:s3:::{bucket}/*", "Condition": {"StringEquals": {"AWS:SourceArn": d["ARN"]}}}]}))
    json.dump({"bucket": bucket, "id": d["Id"], "domain": d["DomainName"], "alb": lb["DNSName"], "lbArn": lb["LoadBalancerArn"], "pk": pk}, open(STATE, "w"))


def test(label):
    s = json.load(open(STATE))
    local = f"{s['id'].lower()}.cloudfront.localhost"

    def get(path, host=local, headers=None):
        st, body, h = http(f"{ENDPOINT}{path}", headers={"Host": f"{host}:{PORT}", **(headers or {})}, timeout=15)
        return st, body.decode(errors="replace"), h

    def n(x):
        return f"[{label}] {x}"

    with item(n("host名")):
        for host in (local, f"{local}.floci.io", s["domain"]):
            st, body, _ = get("/", host)
            check(n(f"Host={host} で到達"), st == 200 and body == "s3-index-v1", f"{st} {body[:80]}")
    with item(n("behavior")):
        st, body, _ = get("/api/x")
        check(n("ALB originのbehavior(/api/*)"), st == 200 and body == "from-alb", f"{st} {body[:200]}")
        st = http(f"{ENDPOINT}/{s['bucket']}/index.html")[0]
        check(n("S3への直接(匿名)アクセスの拒否"), st == 403, st)
    if label != "allowlist":
        return

    with item("署名付きURL/cookie"):
        key = serialization.load_pem_private_key(open(KEY, "rb").read(), None)
        signer = CloudFrontSigner(s["pk"], lambda m: key.sign(m, padding.PKCS1v15(), hashes.SHA1()))  # noqa: S303
        base = f"http://{local}:{PORT}/private/a.txt"
        now = datetime.datetime.now(datetime.timezone.utc)

        def fetch(u, headers=None):
            return get(u[u.index("/private"):], headers=headers)[:2]

        st = get("/private/a.txt")[0]
        check("署名なしの/private/*の拒否", st == 403, st)
        good = signer.generate_presigned_url(base, date_less_than=now + datetime.timedelta(minutes=5))
        r = fetch(good)
        check("署名付きURLで取得", r == (200, "private-a"), r)
        st = fetch(signer.generate_presigned_url(base, date_less_than=now - datetime.timedelta(minutes=5)))[0]
        check("期限切れの署名付きURLの拒否", st == 403, st)
        head, sig = good.split("Signature=")
        st = fetch(head + "Signature=" + ("A" if sig[0] != "A" else "B") + sig[1:])[0]
        check("改ざんした署名付きURLの拒否", st == 403, st)
        policy = signer.build_policy(f"http://{local}:{PORT}/private/*", now + datetime.timedelta(minutes=5)).replace(" ", "").encode()
        enc = lambda b: base64.b64encode(b).decode().translate(str.maketrans("+=/", "-_~"))  # noqa: E731
        cookie = f"CloudFront-Policy={enc(policy)}; CloudFront-Signature={enc(key.sign(policy, padding.PKCS1v15(), hashes.SHA1()))}; CloudFront-Key-Pair-Id={s['pk']}"  # noqa: S303
        r = get("/private/a.txt", headers={"Cookie": cookie})[:2]
        check("署名付きcookieで取得", r == (200, "private-a"), r)

    with item("キャッシュ"):
        _, _, h = get("/")
        info("応答header", {k: v for k, v in h.items() if k.lower() in ("x-cache", "age", "cache-control", "via", "x-amz-cf-id", "x-amz-cf-pop", "etag")})
        s3.put_object(Bucket=s["bucket"], Key="index.html", Body=b"s3-index-v2", ContentType="text/plain", CacheControl="max-age=3600")
        body = get("/")[1]
        info("originを更新した直後(TTL 3600)の内容", f"{body} -> {'キャッシュなし' if body == 's3-index-v2' else 'キャッシュあり'}")
        inv = cf.create_invalidation(DistributionId=s["id"], InvalidationBatch={"CallerReference": str(time.time()), "Paths": {"Quantity": 1, "Items": ["/*"]}})["Invalidation"]
        check("invalidationの作成", inv["Status"] == "Completed", inv["Status"])
        s3.put_object(Bucket=s["bucket"], Key="index.html", Body=b"s3-index-v1", ContentType="text/plain", CacheControl="max-age=3600")

    with item("Functions"):
        st, body, h = get("/fn/hello")
        check("viewer-requestのFunctionが応答を生成", st == 200 and body == "from-function", f"{st} {body[:200]} x-fn={h.get('x-fn')}")
        r = get("/fn/rewrite")[:2]
        check("viewer-requestのFunctionがURIを書き換え", r == (200, "x"), r)


def cleanup():
    s = json.load(open(STATE))
    etag = cf.get_distribution_config(Id=s["id"])
    conf = etag["DistributionConfig"]
    conf["Enabled"] = False
    r = cf.update_distribution(Id=s["id"], IfMatch=etag["ETag"], DistributionConfig=conf)
    cf.delete_distribution(Id=s["id"], IfMatch=r["ETag"])
    elb.delete_load_balancer(LoadBalancerArn=s["lbArn"])
    check("distributionの無効化と削除", True, s["id"])


if sys.argv[1] == "setup":
    with item("setup"):
        setup()
elif sys.argv[1] == "cleanup":
    with item("cleanup"):
        cleanup()
else:
    test(sys.argv[2])
