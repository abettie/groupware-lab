"""SES の検証。引数 store: 保存内容の確認 / relay: SMTP 中継の確認。"""

import json
import sys
import time
from email.header import Header
from email.mime.text import MIMEText

from common import ENDPOINT, check, client, expect_refused, http, info, item, ses_messages

SUBJECT = "【通知】予定が更新されました"
BODY = "こんにちは。\n予定が更新されました。①髙﨑"
FROM = "noreply@example.com"
TO = "user-a@example.net"
ses, v2 = client("ses"), client("sesv2")


def send_v1(tag, sender=FROM):
    return ses.send_email(Source=sender, Destination={"ToAddresses": [TO]}, Message={"Subject": {"Data": f"{tag}{SUBJECT}", "Charset": "UTF-8"}, "Body": {"Text": {"Data": BODY, "Charset": "UTF-8"}}})


def send_v2(tag, sender=FROM):
    return v2.send_email(FromEmailAddress=sender, Destination={"ToAddresses": [TO]}, Content={"Simple": {"Subject": {"Data": f"{tag}{SUBJECT}", "Charset": "UTF-8"}, "Body": {"Text": {"Data": BODY, "Charset": "UTF-8"}}}})


if sys.argv[1] == "store":
    http(f"{ENDPOINT}/_aws/ses", "DELETE")
    for i in ses.list_identities()["Identities"]:
        ses.delete_identity(Identity=i)
    with item("未検証の送信元"):
        expect_refused("未検証の送信元を拒否(v1)", lambda: send_v1("x", "unverified@example.org"))
        expect_refused("未検証の送信元を拒否(v2)", lambda: send_v2("x", "unverified@example.org"))
    with item("送信"):
        ses.verify_email_identity(EmailAddress=FROM)
        info("送信元の検証状態", ses.get_identity_verification_attributes(Identities=[FROM])["VerificationAttributes"][FROM]["VerificationStatus"])
        send_v1("v1")
        send_v2("v2")
        raw = MIMEText(BODY, "plain", "utf-8")
        raw["Subject"], raw["From"], raw["To"] = Header(f"raw{SUBJECT}", "utf-8"), FROM, TO
        v2.send_email(Content={"Raw": {"Data": raw.as_bytes()}})
        msgs = ses_messages()
        info("GET /_aws/ses の1件目", json.dumps(msgs[0], ensure_ascii=False))
        for m, tag in zip(msgs, ("v1", "v2")):
            body = m.get("Body", {})
            check(f"{tag}の日本語の件名と本文", m.get("Subject") == f"{tag}{SUBJECT}" and body.get("text_part") == BODY, f"subject={m.get('Subject')} body={body}")
        info("raw送信の保存形式", json.dumps(msgs[2], ensure_ascii=False))
    with item("未検証の宛先"):
        info("未検証の宛先への送信(AWSのsandboxでは拒否)", send_v1("sandbox")["MessageId"])
else:
    mail = "http://127.0.0.1:18025/api/v1"
    with item("SMTP relay"):
        ses.verify_email_identity(EmailAddress=FROM)
        send_v1("relay-v1")
        send_v2("relay-v2")
        time.sleep(3)
        got = json.loads(http(f"{mail}/messages")[1])["messages"]
        check("SMTP relayで受信コンテナに届く(v1,v2)", len(got) == 2, [m["Subject"] for m in got])
        d = json.loads(http(f"{mail}/message/{got[0]['ID']}")[1])
        check("relay後の日本語の件名と本文", d["Subject"].endswith(SUBJECT) and d["Text"].replace("\r\n", "\n").strip() == BODY, f"{d['Subject']} / {d['Text']!r}")
