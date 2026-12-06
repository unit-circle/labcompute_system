import secrets
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from labcompute.assets import init_assets
from labcompute.core import Core, CoreError
from labcompute.intelligence import AnalysisRequest, analyse, safe_definition, PYRIGHT_ROOT
from labcompute.type_index import index_binding
from labcompute.type_index_export import export


class ProjectIntelligenceTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.store = Core(Path(directory.name))
        init_assets(self.store)
        self.store.bootstrap_owner("owner", secrets.token_urlsafe(18))
        temporary_password = secrets.token_urlsafe(18)
        self.store.create_account("owner","peer","Peer",temporary_password)
        self.store.change_password("peer",temporary_password,secrets.token_urlsafe(18))
        self.project = self.store.create_project("owner",name="Project")["id"]

    def request(self, method, text, line, character):
        return AnalysisRequest(method=method,path="train.py",text=text,line=line,character=character)

    def test_permissions_are_checked_before_worker_availability(self):
        req=self.request("completion","",0,0)
        with patch("labcompute.intelligence.shutil.which",return_value=None):
            self.assertFalse(analyse(self.store,"owner",self.project,req)["available"])
            with self.assertRaises(CoreError) as err:
                analyse(self.store,"peer",self.project,req)
            self.assertEqual(err.exception.status_code,404)
        self.assertIsNone(safe_definition(self.store.db_path.as_uri(),self.store.homes))

    def test_published_index_binding_and_static_sources(self):
        image=self.store.private/"site.sif"
        image.write_bytes(b"fixture1")
        runtime={"id":"py312-cuda","fingerprint":"a"*64,"image":str(image)}
        _,first=index_binding(runtime)
        image.write_bytes(b"longer fixture2")
        self.assertNotEqual(first,index_binding(runtime)[1])
        self.assertNotEqual(index_binding(runtime)[1],index_binding(dict(runtime,fingerprint="b"*64))[1])
        src=self.store.private/"site-packages"
        out=self.store.private/"index"
        src.mkdir()
        out.mkdir()
        (src/"mytool.py").write_text('raise RuntimeError("never import a library during export")')
        (src/"mytool.pyi").write_text("def fit() -> int: ...")
        (src/"binary.dat").write_bytes(b"data")
        with patch("labcompute.type_index_export.sysconfig.get_path",return_value=str(src)):
            report=export(out)
        self.assertEqual(report["files"],2)
        self.assertEqual(sorted(p.name for p in out.iterdir()),["mytool.py","mytool.pyi"])

    @unittest.skipUnless(shutil.which("node") and (PYRIGHT_ROOT/"langserver.index.js").is_file(),
                         "Install pinned server IDE libraries for real Pyright tests")
    def test_real_cross_file_types_unsaved_edits_and_private_scope(self):
        self.store.write_file("owner",self.project,"helper.py","def fit_steps(epochs: int) -> int:\n    return epochs\n",None)
        self.store.write_file("owner",self.project,"train.py","print('disk revision')\n",None)
        self.store.write_file("owner",self.project,"pyrightconfig.json",'{"exclude":["**"]}',None)
        for method,text,line,col,check in [
            ("completion","import helper\nhelper.",1,7,lambda x:any(i["label"]=="fit_steps" for i in x["items"])),
            ("definition","from helper import fit_steps\nfit_steps(2)",1,4,
             lambda x:any(i["uri"]=="project:///helper.py" for i in x)),
            ("signature","from helper import fit_steps\nfit_steps(",1,10,
             lambda x:"epochs" in x["signatures"][0]["label"]),
            ("diagnostics",'n: int = "bad"\n',0,0,lambda x:any(i["severity"]==1 for i in x["items"])),
        ]:
            with self.subTest(method=method):
                response=analyse(self.store,"owner",self.project,self.request(method,text,line,col))
                self.assertTrue(response["available"],response)
                self.assertTrue(check(response["result"]),response["result"])
        self.assertEqual(self.store.read_file("owner",self.project,"train.py")["content"],"print('disk revision')\n")

    @unittest.skipUnless(shutil.which("node") and (PYRIGHT_ROOT/"langserver.index.js").is_file(),
                         "Install pinned server IDE libraries for real Pyright tests")
    def test_completions_follow_selected_interpreter(self):
        runtime=self.store.project("owner",self.project)
        source="import labdemo\nlabdemo."
        req=self.request("completion",source,1,8)
        for label in ("modern_api","old_api"):
            modules=self.store.private / label / "site-packages"
            modules.mkdir(parents=True)
            (modules/"labdemo.pyi").write_text(f"def {label}() -> None: ...", encoding="utf-8")
            with patch("labcompute.intelligence.assets.project_runtime",return_value={
                     "id":runtime["runtime_id"], "image":"", "python":"3.11"}), \
                 patch("labcompute.intelligence._base_packages",return_value={"analysis_roots":[str(modules)]}):
                result=analyse(self.store,"owner",self.project,req)
            self.assertTrue(result["available"],result)
            labels={item["label"] for item in result["result"]["items"]}
            self.assertIn(label,labels)
            self.assertNotIn("old_api" if label=="modern_api" else "modern_api",labels)
