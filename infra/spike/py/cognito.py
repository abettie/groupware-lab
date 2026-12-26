"""Cognito の検証。"""

import json
import re

import jwt
from pycognito.aws_srp import AWSSRP

from common import ENDPOINT, check, client, expect_refused, http, info, item, ses_messages, wait_until
import os

PW = os.environ["USER_PW"]
PW2 = PW + "x9"
c = client("cognito-idp")

pool = c.create_user_pool(
    PoolName="spike",
    Policies={"PasswordPolicy": {"MinimumLength": 12, "RequireUppercase": True, "RequireLowercase": True, "RequireNumbers": True, "RequireSymbols": True}},
    Schema=[{"Name": "tenant_id", "AttributeDataType": "String", "Mutable": False}],
    AutoVerifiedAttributes=["email"],
    AccountRecoverySetting={"RecoveryMechanisms": [{"Priority": 1, "Name": "verified_email"}]},
)["UserPool"]["Id"]
cid = c.create_user_pool_client(
    UserPoolId=pool,
    ClientName="app",
    ExplicitAuthFlows=["ALLOW_USER_PASSWORD_AUTH", "ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    EnableTokenRevocation=True,
    PreventUserExistenceErrors="ENABLED",
)["UserPoolClient"]["ClientId"]


def create(name, password=PW):
    c.admin_create_user(UserPoolId=pool, Username=name, MessageAction="SUPPRESS", UserAttributes=[{"Name": "email", "Value": f"{name}@example.com"}, {"Name": "email_verified", "Value": "true"}, {"Name": "custom:tenant_id", "Value": "tenant-a"}])
    c.admin_set_user_password(UserPoolId=pool, Username=name, Password=password, Permanent=True)


def login(name, password=PW):
    return c.initiate_auth(ClientId=cid, AuthFlow="USER_PASSWORD_AUTH", AuthParameters={"USERNAME": name, "PASSWORD": password})["AuthenticationResult"]


def srp(name, password=PW, send_session=True):
    """AWS の流れどおりに SRP を実行する。send_session は応答に Session を含めるかどうか。"""
    a = AWSSRP(username=name, password=password, pool_id=pool, client_id=cid, client=c)
    r = c.initiate_auth(ClientId=cid, AuthFlow="USER_SRP_AUTH", AuthParameters=a.get_auth_params())
    answer = a.process_challenge(r["ChallengeParameters"], a.get_auth_params())
    kw = {"Session": r["Session"]} if send_session and "Session" in r else {}
    return c.respond_to_auth_challenge(ClientId=cid, ChallengeName=r["ChallengeName"], ChallengeResponses=answer, **kw)["AuthenticationResult"]


def refresh(token):
    return c.initiate_auth(ClientId=cid, AuthFlow="REFRESH_TOKEN_AUTH", AuthParameters={"REFRESH_TOKEN": token})["AuthenticationResult"]


with item("ユーザーとログイン"):
    create("alice")
    u = c.admin_get_user(UserPoolId=pool, Username="alice")
    check("admin-create-userと恒久password", u["UserStatus"] == "CONFIRMED", u["UserStatus"])
    check("USER_PASSWORD_AUTH", "IdToken" in login("alice"), "tokenを取得")
with item("USER_SRP_AUTH"):
    check("USER_SRP_AUTH(Sessionを返送)", "IdToken" in srp("alice"), "tokenを取得")
with item("USER_SRP_AUTH(Sessionなし。pycognito の既定の流れ)"):
    check("USER_SRP_AUTH(Sessionなし。pycognito の既定の流れ)", "IdToken" in srp("alice", send_session=False), "tokenを取得")
with item("password"):
    expect_refused("誤ったpasswordの拒否(PASSWORD)", lambda: login("alice", PW2))
    expect_refused("誤ったpasswordの拒否(SRP)", lambda: srp("alice", PW2))
    expect_refused("存在しないuserのerror(PreventUserExistenceErrors)", lambda: login("nobody"))
    for bad in ("short1!A", "nouppercase-123!", "NOLOWERCASE-123!", "NoNumber-here!!", "NoSymbol12345678"):
        expect_refused(f"password方針違反の拒否({bad})", lambda: c.admin_set_user_password(UserPoolId=pool, Username="alice", Password=bad, Permanent=True))

with item("JWT"):
    c.create_group(UserPoolId=pool, GroupName="tenant-admin")
    c.admin_add_user_to_group(UserPoolId=pool, Username="alice", GroupName="tenant-admin")
    t = login("alice")
    jwks = json.loads(http(f"{ENDPOINT}/{pool}/.well-known/jwks.json")[1])
    keys = {k["kid"]: jwt.PyJWK(k).key for k in jwks["keys"]}
    idt = jwt.decode(t["IdToken"], keys[jwt.get_unverified_header(t["IdToken"])["kid"]], algorithms=["RS256"], audience=cid)
    act = jwt.decode(t["AccessToken"], keys[jwt.get_unverified_header(t["AccessToken"])["kid"]], algorithms=["RS256"])
    check("JWTの署名をJWKSで検証(ID/access)", act["client_id"] == cid and act["token_use"] == "access" and idt["token_use"] == "id", f"iss={idt['iss']} alg=RS256 kid={list(keys)[0]}")
    check("IDtokenのcustom属性", idt.get("custom:tenant_id") == "tenant-a", idt.get("custom:tenant_id"))
    check("tokenのgroup", idt.get("cognito:groups") == ["tenant-admin"] and act.get("cognito:groups") == ["tenant-admin"], f"id={idt.get('cognito:groups')} access={act.get('cognito:groups')}")
    info("accessTokenのclaim", sorted(act))
    head, body, sig = t["AccessToken"].split(".")
    forged = f"{head}.{body}.{sig[:-6]}{'AAAAAA' if sig[-6:] != 'AAAAAA' else 'BBBBBB'}"
    expect_refused("署名を改ざんしたaccessTokenをGetUserが拒否", lambda: c.get_user(AccessToken=forged))
    mutable = [a for a in c.describe_user_pool(UserPoolId=pool)["UserPool"]["SchemaAttributes"] if a["Name"].endswith("tenant_id")]
    info("tenant_idのschema", mutable)

    def tenant():
        return next(a["Value"] for a in c.admin_get_user(UserPoolId=pool, Username="alice")["UserAttributes"] if a["Name"] == "custom:tenant_id")

    expect_refused("immutableなcustom属性の変更拒否", lambda: c.admin_update_user_attributes(UserPoolId=pool, Username="alice", UserAttributes=[{"Name": "custom:tenant_id", "Value": "tenant-b"}]))
    info("admin更新後のtenant_id", tenant())
    expect_refused("利用者自身によるtenant_id変更の拒否", lambda: c.update_user_attributes(AccessToken=t["AccessToken"], UserAttributes=[{"Name": "custom:tenant_id", "Value": "tenant-c"}]))
    info("利用者の更新後のtenant_id", tenant())

with item("WriteAttributes"):
    ro = c.create_user_pool_client(UserPoolId=pool, ClientName="ro", ExplicitAuthFlows=["ALLOW_USER_PASSWORD_AUTH"], WriteAttributes=["email"])["UserPoolClient"]["ClientId"]
    create("gina")
    tk = c.initiate_auth(ClientId=ro, AuthFlow="USER_PASSWORD_AUTH", AuthParameters={"USERNAME": "gina", "PASSWORD": PW})["AuthenticationResult"]["AccessToken"]
    expect_refused("clientのWriteAttributesで属性変更を拒否", lambda: c.update_user_attributes(AccessToken=tk, UserAttributes=[{"Name": "custom:tenant_id", "Value": "tenant-z"}]))

with item("token の失効"):
    create("bob")
    t = login("bob")
    check("refresh token", "AccessToken" in refresh(t["RefreshToken"]), "再発行できた")
    c.global_sign_out(AccessToken=t["AccessToken"])
    expect_refused("global sign out後のrefresh拒否", lambda: refresh(t["RefreshToken"]))
    expect_refused("global sign out後のGetUser拒否", lambda: c.get_user(AccessToken=t["AccessToken"]))
    t = login("bob")
    c.revoke_token(Token=t["RefreshToken"], ClientId=cid)
    expect_refused("revoke後のrefresh拒否", lambda: refresh(t["RefreshToken"]))
    expect_refused("revoke後のGetUser拒否", lambda: c.get_user(AccessToken=t["AccessToken"]))

with item("無効化"):
    create("carol")
    t = login("carol")
    c.admin_disable_user(UserPoolId=pool, Username="carol")
    expect_refused("無効化userのログイン拒否(PASSWORD)", lambda: login("carol"))
    expect_refused("無効化userのログイン拒否(SRP)", lambda: srp("carol"))
    expect_refused("無効化userのrefresh拒否", lambda: refresh(t["RefreshToken"]))
    expect_refused("無効化userの発行済みaccessTokenでGetUser拒否", lambda: c.get_user(AccessToken=t["AccessToken"]))
    c.admin_user_global_sign_out(UserPoolId=pool, Username="carol")
    expect_refused("対策: admin-user-global-sign-out後のrefresh拒否", lambda: refresh(t["RefreshToken"]))
    expect_refused("対策: admin-user-global-sign-out後のGetUser拒否", lambda: c.get_user(AccessToken=t["AccessToken"]))
    c.admin_enable_user(UserPoolId=pool, Username="carol")
    check("再有効化後のログイン", "IdToken" in login("carol"), "ok")

with item("forgot password"):
    create("dave")
    http(f"{ENDPOINT}/_aws/ses", "DELETE")
    r = c.forgot_password(ClientId=cid, Username="dave")
    msgs, _ = wait_until(ses_messages, 15)
    info("forgot-passwordの配送先と保存されたmail", f"{r.get('CodeDeliveryDetails')} {json.dumps(msgs[-1], ensure_ascii=False)}")
    code = re.search(r"\b\d{6}\b", json.dumps(msgs[-1]["Body"])).group(0)
    expect_refused("誤った確認コードの拒否", lambda: c.confirm_forgot_password(ClientId=cid, Username="dave", ConfirmationCode="000000" if code != "000000" else "111111", Password=PW2))
    c.confirm_forgot_password(ClientId=cid, Username="dave", ConfirmationCode=code, Password=PW2)
    check("確認コードを/_aws/sesから取得して再設定", "IdToken" in login("dave", PW2), "新passwordでログイン")
    expect_refused("再設定後の旧password拒否", lambda: login("dave"))
    expect_refused("確認コードの再利用拒否", lambda: c.confirm_forgot_password(ClientId=cid, Username="dave", ConfirmationCode=code, Password=PW))

with item("招待mail"):
    http(f"{ENDPOINT}/_aws/ses", "DELETE")
    c.admin_create_user(UserPoolId=pool, Username="erin", DesiredDeliveryMediums=["EMAIL"], UserAttributes=[{"Name": "email", "Value": "erin@example.com"}])
    info("招待mail(SUPPRESSしない場合)", json.dumps(ses_messages()[-1:], ensure_ascii=False))

with item("連続失敗"):
    create("frank")
    codes = []
    for _ in range(20):
        try:
            login("frank", PW2)
        except Exception as e:  # noqa: BLE001
            codes.append(f"{e.response['Error']['Code']}:{e.response['Error']['Message']}")
    summary = {x: codes.count(x) for x in codes}
    try:
        login("frank")
        after = "正しいpasswordは直後に成功"
    except Exception as e:  # noqa: BLE001
        after = f"正しいpasswordも拒否: {e}"
    info("20回連続失敗後のlock", f"{summary} / {after}")
