"""ECR への push と pull。引数は URI の形式の label。"""

import base64
import os
import subprocess
import sys

from common import RUN, check, client, info, item
from ecs_common import run_once, setup

LABEL = sys.argv[1]
ecr = client("ecr")


def docker(*args, **kw):
    r = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=120, **kw)
    return r.returncode == 0, (r.stdout + r.stderr).strip()[-400:]


def run_in_ecs(uri):
    """push した image だけにある file を、ECS の task で読めるかを確認する。"""
    with item(f"[{LABEL}] ECRのimageをECS taskで実行"):
        image = f"{uri}:marker"
        dockerfile = f"FROM {os.environ['NGINX_IMAGE']}\nLABEL gwspike=1\nRUN echo from-ecr-{RUN} > /marker.txt\n"
        for args, kw in ((("build", "-q", "-t", image, "-"), {"input": dockerfile}), (("push", image), {}), (("rmi", image), {})):
            ok, out = docker(*args, **kw)
            assert ok, out
        check(f"[{LABEL}] 実行前にlocalのimageがない", not docker("image", "inspect", image)[0], image)
        task, lines = run_once(setup("ecr"), "marker", image, "cat /marker.txt")
        check(f"[{LABEL}] ECRのimageをECS taskで実行", f"from-ecr-{RUN}" in lines, f"{lines} exit={task['containers'][0].get('exitCode')} {task.get('stoppedReason')}")
        docker("rmi", image)


with item(f"[{LABEL}] ECR"):
    uri = ecr.create_repository(repositoryName=f"spike-{LABEL}-{RUN}")["repository"]["repositoryUri"]
    info(f"[{LABEL}] repositoryUri", uri)
    auth = ecr.get_authorization_token()["authorizationData"][0]
    user, pw = base64.b64decode(auth["authorizationToken"]).decode().split(":", 1)
    host = uri.split("/")[0]
    ok, out = docker("login", "-u", user, "--password-stdin", host, input=pw)
    check(f"[{LABEL}] docker login", ok, out)
    docker("tag", os.environ["NGINX_IMAGE"], f"{uri}:1")
    ok, out = docker("push", f"{uri}:1")
    check(f"[{LABEL}] docker push", ok, out)
    if ok:
        docker("rmi", f"{uri}:1")
        ok, out = docker("pull", f"{uri}:1")
        check(f"[{LABEL}] docker pull", ok, out)
    docker("rmi", f"{uri}:1")
    if ok and LABEL == "path":
        run_in_ecs(uri)
    docker("logout", host)
