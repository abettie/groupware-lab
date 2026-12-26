"""SQS の検証。"""

import json
import threading
import time

from common import RUN, check, client, info, item, wait_until

sqs = client("sqs")


def queue(name, **attrs):
    name = name.replace(".fifo", f"-{RUN}.fifo") if name.endswith(".fifo") else f"{name}-{RUN}"
    return sqs.create_queue(QueueName=name, Attributes=attrs)["QueueUrl"]


def arn(u):
    return sqs.get_queue_attributes(QueueUrl=u, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]


def recv(u, **kw):
    kw.setdefault("MessageSystemAttributeNames", ["All"])
    return sqs.receive_message(QueueUrl=u, MaxNumberOfMessages=10, **kw).get("Messages", [])


with item("standard"):
    u = queue("spike-std")
    info("QueueUrl", u)
    sqs.send_message(QueueUrl=u, MessageBody="日本語")
    m = recv(u, WaitTimeSeconds=2)
    check("standardの送受信と削除", [x["Body"] for x in m] == ["日本語"], [x["Body"] for x in m])
    sqs.delete_message(QueueUrl=u, ReceiptHandle=m[0]["ReceiptHandle"])

with item("FIFO"):
    u = queue("spike.fifo", FifoQueue="true")
    for body, dedup in (("1", "a"), ("2", "b"), ("2-dup", "b"), ("3", "c")):
        sqs.send_message(QueueUrl=u, MessageBody=body, MessageGroupId="g", MessageDeduplicationId=dedup)
    got = [x["Body"] for x in recv(u, WaitTimeSeconds=2)]
    check("FIFOの順序と重複排除", got == ["1", "2", "3"], got)

with item("visibility"):
    u = queue("spike-vis", VisibilityTimeout="3")
    sqs.send_message(QueueUrl=u, MessageBody="v")
    first, hidden = recv(u), recv(u)
    time.sleep(4)
    again = recv(u)
    check("可視性timeout(3s)", len(first) == 1 and not hidden and len(again) == 1, f"1回目={len(first)} 直後={len(hidden)} 4s後={len(again)} count={again and again[0]['Attributes']['ApproximateReceiveCount']}")

with item("DLQ"):
    dlq = queue("spike-dlq")
    u = queue("spike-src", VisibilityTimeout="1", RedrivePolicy=json.dumps({"deadLetterTargetArn": arn(dlq), "maxReceiveCount": "2"}))
    sqs.send_message(QueueUrl=u, MessageBody="poison")
    counts = []

    def depth():
        return sqs.get_queue_attributes(QueueUrl=dlq, AttributeNames=["ApproximateNumberOfMessages"])["Attributes"]["ApproximateNumberOfMessages"]

    def poll():
        counts.append(len(recv(u)))
        return depth() == "1"

    wait_until(poll, 30, 2)
    check("maxReceiveCount=2でDLQへ移動", sum(counts) == 2 and depth() == "1", f"受信={counts} dlq={depth()}")
    task = sqs.start_message_move_task(SourceArn=arn(dlq), DestinationArn=arn(u))
    got = [x["Body"] for x in recv(u, WaitTimeSeconds=10)]
    status = sqs.list_message_move_tasks(SourceArn=arn(dlq))["Results"][0]["Status"]
    check("redrive(DLQから元queueへ)", got == ["poison"], f"{got} task={status} handle={bool(task.get('TaskHandle'))}")

with item("long polling"):
    u = queue("spike-long")
    s = time.time()
    m = recv(u, WaitTimeSeconds=5)
    d = time.time() - s
    check("long polling(空queueで5s待つ)", not m and 4.5 <= d <= 7, f"{d:.1f}s")
    threading.Timer(2, lambda: client("sqs").send_message(QueueUrl=u, MessageBody="late")).start()
    s = time.time()
    m = recv(u, WaitTimeSeconds=10)
    d = time.time() - s
    check("long polling(2s後の送信で早く戻る)", len(m) == 1 and d < 6, f"{d:.1f}s")
