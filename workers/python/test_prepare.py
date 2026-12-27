"""Preparation contract: no job before readinss; single-use executor."""
import json
import os
import select
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))

def frame(value):
    data = json.dumps(value).encode()
    return str(len(data)).encode() + b"\n" + data

def job(memory=268435456):
    return {"v": 1, "source": "def main(p,s):\n return 7", "entrypoint": "main", "parameters": {}, "secrets": {}, "limits": {"memoryBytes": memory, "threads": 1, "cpuSeconds": 2, "outputBytes": 4096, "fileBytes": 1048576}}

class Prepare(unittest.TestCase):
    def start(self, script="worker.py"):
        p = subprocess.Popen([sys.executable,"-I","-B",os.path.join(HERE,script)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        self.addCleanup(lambda: (p.kill() if p.poll() is None else None, p.communicate()))
        p.stdin.write(frame({"v":1,"prepare":{"protocol":"datacube.prepare.v1","memoryBytes":268435456,"threads":1}})); p.stdin.flush()
        self.assertTrue(select.select([p.stderr],[],[],10)[0], "readiness ausente")
        ready=p.stderr.readline();self.assertTrue(ready.startswith(b"DATACUBE_READY "),ready)
        return p

    def test_single_use_and_exact_profile(self):
        p=self.start();out,_=p.communicate(frame(job()),timeout=10)
        self.assertEqual(p.returncode,0);self.assertEqual(json.loads(out)["result"],7)
        p=self.start();p.communicate(frame(job(134217728)),timeout=10);self.assertEqual(p.returncode,12)

    def test_internal_cpu_and_second_prepare_refused(self):
        value=job();value["limits"]["_cpuBase"]=100000
        p=subprocess.run([sys.executable,"-I","-B",os.path.join(HERE,"worker.py")],input=frame(value),capture_output=True,timeout=10)
        self.assertEqual(p.returncode,12)
        p=self.start();p.communicate(frame({"v":1,"prepare":{}}),timeout=10);self.assertEqual(p.returncode,12)

    @unittest.skipUnless(os.path.isdir('/opt/datacube-libs/duckdb'),'biblioteca DuckDB ausente')
    def test_duckdb_initialized_before_query(self):
        p=self.start('duckdb_worker.py');value=job();value['source']='SELECT 7 AS value'
        out,_=p.communicate(frame(value),timeout=10)
        self.assertEqual(p.returncode,0);self.assertEqual(json.loads(out)['result']['rows'],[['7']])

if __name__=='__main__': unittest.main()
