"""Secrets Manager、SSM、KMS の検証。"""

import base64

from common import RUN, check, client, expect_refused, info, item

sm, ssm, kms = client("secretsmanager"), client("ssm"), client("kms")

with item("Secrets Manager"):
    name = f"spike/{RUN}/db"
    v1 = sm.create_secret(Name=name, SecretString='{"v":1}')["VersionId"]
    v2 = sm.put_secret_value(SecretId=name, SecretString='{"v":2}')["VersionId"]
    cur = sm.get_secret_value(SecretId=name)
    prev = sm.get_secret_value(SecretId=name, VersionStage="AWSPREVIOUS")
    check("Secretsの作成、更新、version", cur["SecretString"] == '{"v":2}' and cur["VersionId"] == v2 and prev["VersionId"] == v1, f"current={cur['SecretString']} previous={prev['SecretString']}")
    with item("rotation"):
        try:
            sm.rotate_secret(SecretId=name, RotationLambdaARN="arn:aws:lambda:ap-northeast-1:000000000000:function:none", RotationRules={"AutomaticallyAfterDays": 30}, RotateImmediately=False)
            d = sm.describe_secret(SecretId=name)
            info("rotationの設定(実行は未検証)", f"enabled={d.get('RotationEnabled')} rules={d.get('RotationRules')}")
        except Exception as e:  # noqa: BLE001
            info("rotationの設定", e)
    sm.delete_secret(SecretId=name, RecoveryWindowInDays=7)
    expect_refused("削除予定のsecretの取得拒否", lambda: sm.get_secret_value(SecretId=name))

with item("SSM"):
    p = f"/spike/{RUN}"
    ssm.put_parameter(Name=f"{p}/a", Value="plain", Type="String")
    ssm.put_parameter(Name=f"{p}/sub/b", Value="s3cr3t-value", Type="SecureString")
    r = ssm.get_parameters_by_path(Path=p, Recursive=True, WithDecryption=True)["Parameters"]
    check("SSMのString/SecureStringとpath取得", sorted(x["Value"] for x in r) == ["plain", "s3cr3t-value"], [(x["Name"], x["Type"]) for x in r])
    enc = ssm.get_parameter(Name=f"{p}/sub/b", WithDecryption=False)["Parameter"]["Value"]
    check("SecureStringを復号なしで取得すると平文でない", enc != "s3cr3t-value", enc[:80])

with item("KMS"):
    k = kms.create_key()["KeyMetadata"]["KeyId"]
    ct = kms.encrypt(KeyId=k, Plaintext=b"hello", EncryptionContext={"tenant": "a"})["CiphertextBlob"]
    pt = kms.decrypt(CiphertextBlob=ct, EncryptionContext={"tenant": "a"})["Plaintext"]
    check("KMSのencrypt/decrypt", pt == b"hello", f"暗号文{len(ct)}bytes")
    info("暗号文に平文(base64を含む)が現れるか", b"hello" in ct or base64.b64encode(b"hello") in ct)
    expect_refused("異なるencryption contextの復号拒否", lambda: kms.decrypt(CiphertextBlob=ct, EncryptionContext={"tenant": "b"}))
    d = kms.generate_data_key(KeyId=k, KeySpec="AES_256")
    check("GenerateDataKey", len(d["Plaintext"]) == 32 and kms.decrypt(CiphertextBlob=d["CiphertextBlob"])["Plaintext"] == d["Plaintext"], "32bytes")
    kms.disable_key(KeyId=k)
    expect_refused("無効化した鍵のencrypt拒否", lambda: kms.encrypt(KeyId=k, Plaintext=b"x"))
    expect_refused("無効化した鍵のdecrypt拒否", lambda: kms.decrypt(CiphertextBlob=ct, EncryptionContext={"tenant": "a"}))
    expect_refused("無効化した鍵のGenerateDataKey拒否", lambda: kms.generate_data_key(KeyId=k, KeySpec="AES_256"))
    kms.enable_key(KeyId=k)
    check("再有効化後の復号", kms.decrypt(CiphertextBlob=ct, EncryptionContext={"tenant": "a"})["Plaintext"] == b"hello", "ok")
