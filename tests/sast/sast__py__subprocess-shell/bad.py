import os
import subprocess


def archive(path, user):
    subprocess.run(f"tar czf /tmp/{user}.tgz {path}", shell=True)  # ruleid
    subprocess.call("ls -l " + path, shell=True)  # ruleid
    subprocess.check_output(  # ruleid
        "grep %s /var/log/app.log" % user,
        shell=True,
    )
    os.system("rm -rf " + path)  # ruleid
    os.popen(f"du -sh {path}").read()  # ruleid
    out = subprocess.getoutput("whois " + user)  # ruleid
    return out
