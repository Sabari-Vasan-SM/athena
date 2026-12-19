import os
import shlex
import subprocess


def archive(path, user):
    subprocess.run(["tar", "czf", f"/tmp/{user}.tgz", path])
    subprocess.run("ls -l /var/log", shell=True)
    subprocess.call(["ls", "-l", path], shell=False)
    subprocess.run(f"tar czf /tmp/x.tgz {shlex.quote(path)}", shell=True)
    os.system("uptime")
    # os.system("rm -rf " + path) would be bad
    note = "subprocess.run(cmd + x, shell=True)"
    return note
