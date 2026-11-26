"""Open OnDemand Passenger application. Its Unix uid, not HTTP headers, identifies the account."""
from html import escape
import json
import os
import secrets
import socket
from urllib.parse import parse_qs, urlencode


def call(payload):
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as client:
        client.settimeout(45)
        client.connect(os.getenv("LABCOMPUTE_OOD_SOCKET","/run/labcompute-ood.sock"))
        client.sendall(json.dumps(payload).encode()+b"\n")
        with client.makefile("rb") as source:
            line=source.readline(2*1024*1024+1)
        if len(line)>2*1024*1024:raise ValueError()
        reply=json.loads(line)
        if reply["status"]!=200:raise QueueError(int(reply["status"]),str(reply["result"]))
        return reply["result"]


class QueueError(Exception):
    def __init__(self,code,text):
        self.code=code
        super().__init__(text)


def h(value):return escape(str(value),quote=True)


def page(base,project):
    projects=call({"action":"projects"})
    menu=''.join('<li><a href="'+h(base+'?'+urlencode({"project":p["id"]}))+'">'+h(p["name"])+'</a></li>' for p in projects)
    chosen=next((p for p in projects if p["id"]==project),None)
    if not chosen:return '<h1>LabCompute · 项目队列</h1><ul>'+menu+'</ul>'
    rows=call({"action":"jobs","project":project})
    path=h(base+'?'+urlencode({"project":project}))
    fields='<input type="hidden" name="project" value="'+h(project)+'">'
    form='<form method="post" action="'+path+'">'+fields
    lines=[]
    for row in rows["jobs"]:
        button=''
        if row["state"] in {"PENDING","RUNNING","SUSPENDED","CONFIGURING","UNKNOWN","SUBMITTING"}:
            button=form+'<input type="hidden" name="action" value="cancel"><input type="hidden" name="workload" value="'+h(row["id"])+'"><button>取消</button></form>'
        lines.append('<tr><td>'+h(row["script"])+'</td><td>'+h(row["state"])+'</td><td>'+h(row["cpus"])+'</td><td>'+h(row["gpus"])+'</td><td>'+button+'</td></tr>')
    submit=form+'<input type="hidden" name="action" value="start"><input type="hidden" name="key" value="'+secrets.token_hex(16)+'">'
    submit+='<label>项目内的 Python 文件 <input name="script" required placeholder="train.py"></label>'
    devices=call({"action":"devices","project":project})
    preferred=devices["preferred_device"]
    labels={"cpu":"CPU","auto":"自动分配 GPU",**{u:u for u in devices["choices"]}}
    if preferred in labels:
        first='<option value="project">项目首选 · '+h(labels[preferred])+'</option>'
    else:
        label=("原 GPU 编号 "+str(devices["gpu"])) if preferred=="legacy" else preferred
        first='<option value="" selected disabled>'+h(label)+' · 请明确选择本次设备</option>'
    submit+='<label>计算设备 <select name="device" required>'+first+''.join(
        '<option value="'+h(value)+'">'+h(label)+'</option>' for value,label in labels.items())+'</select></label>'
    for key,label,default,minimum in (("cpus","CPU 核数",1,1),("memory_mb","内存（MiB）",2048,64),("gpu_count","手动选择自动分配时的 GPU 张数",1,1),("time_minutes","时限（分钟）",60,1)):
        submit+='<label>'+label+' <input type="number" name="'+key+'" min="'+str(minimum)+'" value="'+str(default)+'" required></label>'
    return '<a href="'+h(base)+'">项目列表</a><h1>'+h(chosen["name"])+'</h1>'+submit+'<button>提交到 Slurm</button></form><h2>作业</h2>'+(
        '<p>调度状态暂时无法采集</p>' if rows["errors"] else '')+'<table><thead><tr><th>文件</th><th>状态</th><th>CPU</th><th>GPU</th><th>操作</th></tr></thead><tbody>'+''.join(lines)+'</tbody></table>'


def application(env,start):
    headers=[("Cache-Control","no-store"),("Referrer-Policy","same-origin"),("X-Content-Type-Options","nosniff"),
             ("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'self'; base-uri 'none'")]
    status=200
    base=env.get("SCRIPT_NAME","").rstrip("/")+"/"
    try:
        if env["REQUEST_METHOD"]=="GET":
            project=parse_qs(env.get("QUERY_STRING","")).get("project",[""])[0]
            content=page(base,project)
        elif env["REQUEST_METHOD"]=="POST":
            expected=os.environ.get("LABCOMPUTE_OOD_ORIGIN","").rstrip("/")
            if not expected.startswith("https://") or env.get("HTTP_ORIGIN")!=expected:
                raise QueueError(403,"来源校验失败")
            length=int(env.get("CONTENT_LENGTH") or 0)
            if not 0<length<=8192 or env.get("CONTENT_TYPE","").split(";")[0]!="application/x-www-form-urlencoded":
                raise QueueError(400,"表单无效")
            form={k:v[0] for k,v in parse_qs(env["wsgi.input"].read(length).decode("utf-8")).items()}
            project=form["project"]
            if form["action"]=="start":
                job={k:int(form[k]) for k in ("cpus","memory_mb","time_minutes")}
                device=form.get("device")
                if device=="cpu":job["gpus"]=0
                elif device=="auto":job["gpus"]=int(form["gpu_count"])
                elif device and device.startswith("GPU-"):job.update(gpus=1,gpu_uuid=device)
                elif device is None and "gpus" in form:job["gpus"]=int(form["gpus"])
                elif device!="project":raise QueueError(422,"请明确选择本次设备")
                call({"action":"start","project":project,"key":form["key"],"job":dict(job,script=form["script"])})
            elif form["action"]=="cancel":
                call({"action":"cancel","project":project,"workload":form["workload"]})
            else:raise QueueError(400,"未知操作")
            start("303 See Other",headers+[("Location",base+'?'+urlencode({"project":project}))])
            return [b""]
        else:raise QueueError(405,"不支持此请求方式")
    except QueueError as error:
        status=error.code;content='<p>'+h(error)+'</p><a href="'+h(base)+'">项目列表</a>'
    except (KeyError,ValueError,OSError):
        status=503;content='<p>项目队列暂时不可用。</p>'
    from http import HTTPStatus
    start(str(status)+' '+HTTPStatus(status).phrase,headers+[("Content-Type","text/html; charset=utf-8")])
    return [('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LabCompute · 项目队列</title><style>body{font:17px/1.6 system-ui;margin:2em auto;padding:0 1em;max-width:60em}label{display:inline-grid;margin:0 .75em .75em 0}input,button{font:inherit;padding:.3em .6em}td,th{padding:.4em;text-align:left}</style><main>'+content+'</main></html>').encode()]
