"""Contrat pur Python du rendu Wi-Fi privilégié."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

HELPER = Path(__file__).parents[1] / "privileged" / "mlc-networkctl.py"


def load_helper():
    spec = importlib.util.spec_from_file_location("mlc_networkctl_under_test", HELPER)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PAYLOAD = {
    "ssid": "MLC test",
    "hidden": False,
    "passphrase": "test-passphrase-never-log",
    "channel": 6,
    "country": "FR",
    "apAddress": "192.168.44.1/24",
    "dhcp": {"start": "192.168.44.10", "end": "192.168.44.100", "lease": "12h"},
    "clientDns": ["1.1.1.1"],
}


class RenderWifiFilesTest(unittest.TestCase):
    def setUp(self):
        self.module = load_helper()
        self.sandbox = tempfile.TemporaryDirectory()
        root = Path(self.sandbox.name)
        self.unmanaged = root / "etc/NetworkManager/conf.d/10-unmanaged-wlan0.conf"
        self.active = root / "etc/systemd/network/40-wifi.network"
        self.disabled = root / "etc/systemd/network/40-wifi.network.disabled"
        self.module.UNMANAGED_FILE = self.unmanaged
        self.module.ACTIVE_NETWORK = self.active
        self.module.DISABLED_NETWORK = self.disabled
        self.module.HOSTAPD_FILE = root / "etc/hostapd/hostapd.conf"
        self.module.DNSMASQ_FILE = root / "etc/dnsmasq.conf"

    def tearDown(self):
        self.sandbox.cleanup()

    def test_render_targets_pending_network_file_with_safe_modes(self):
        self.disabled.parent.mkdir(parents=True)
        self.disabled.write_text("# neutral pending file\n", encoding="utf-8")

        files = self.module.render_wifi_files(self.module.validate_wifi_payload(PAYLOAD))

        unmanaged_target, unmanaged_content, unmanaged_mode = files["unmanaged"]
        network_target, network_content, network_mode = files["networkd"]
        self.assertEqual(unmanaged_target, self.unmanaged)
        self.assertEqual(unmanaged_content, "[keyfile]\nunmanaged-devices=interface-name:wlan0\n")
        self.assertEqual(unmanaged_mode, 0o644)
        self.assertEqual(network_target, self.disabled)
        self.assertEqual(network_mode, 0o644)
        self.assertIn("[Match]\nName=wlan0\n", network_content)

    def test_dry_run_lists_files_without_writing_or_logging_passphrase(self):
        payload = json.dumps(PAYLOAD)
        original_stdin = sys.stdin
        captured = io.StringIO()
        try:
            sys.stdin = io.StringIO(payload)
            with contextlib.redirect_stdout(captured):
                result = self.module.main(["mlc-networkctl.py", "wifi-config", "--dry-run"])
        finally:
            sys.stdin = original_stdin

        response = captured.getvalue()
        self.assertEqual(result, 0)
        self.assertNotIn(PAYLOAD["passphrase"], response)
        self.assertNotIn("wpa_passphrase=", response)
        self.assertIn('"unmanaged"', response)
        self.assertIn('"networkd"', response)
        self.assertFalse(self.unmanaged.exists())
        self.assertFalse(self.active.exists())
        self.assertFalse(self.disabled.exists())


if __name__ == "__main__":
    unittest.main()
