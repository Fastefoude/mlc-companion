#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import syslog

if len(sys.argv) != 1:
    print(json.dumps({"ok": False, "error": {"code": "REBOOT_ARGUMENT_FORBIDDEN", "message": "Aucun argument n'est autorisé"}}))
    sys.exit(2)
if os.geteuid() != 0:
    print(json.dumps({"ok": False, "error": {"code": "REBOOT_ROOT_REQUIRED", "message": "Le helper doit être exécuté par root"}}))
    sys.exit(1)

syslog.openlog("mlc-rebootctl", syslog.LOG_PID, syslog.LOG_AUTHPRIV)
syslog.syslog(syslog.LOG_NOTICE, "reboot demandé par servercom")
result = subprocess.run(["/usr/bin/systemctl", "reboot", "--no-block"], capture_output=True, text=True, check=False)
if result.returncode != 0:
    print(json.dumps({"ok": False, "error": {"code": "REBOOT_SYSTEMCTL_FAILED", "message": result.stderr.strip() or "systemctl reboot a échoué"}}))
    sys.exit(result.returncode)
print(json.dumps({"ok": True, "accepted": True}))
