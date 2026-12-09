# Helper privilégié Network Manager

## Installation sur le Pi

Depuis `/opt/ServerCOM` :

```bash
sudo sh tools/net-config-api/privileged/install-helper.sh
```

## Vérification sans mutation

```bash
sudo -n /usr/local/sbin/mlc-networkctl wifi-enable --dry-run
sudo -n /usr/local/sbin/mlc-networkctl wifi-disable --dry-run
sudo -n /usr/local/sbin/mlc-networkctl wifi-status
```

Le backend Node n’obtient jamais un shell root. Le fichier sudoers autorise uniquement les actions explicites. `wifi-status` ne retourne qu’une vue expurgée de `hostapd.conf` : SSID, canal, pays, visibilité et indicateur de passphrase configurée ; la passphrase n’est jamais transmise au service `servercom`.

## Fichiers réseau

- actif : `/etc/systemd/network/40-wifi.network`
- désactivé : `/etc/systemd/network/40-wifi.network.disabled`

La désactivation stoppe et désactive `hostapd` et `dnsmasq`, retire l’adresse de `wlan0`, puis met l’interface down. L’activation restaure le fichier networkd, relève l’interface et réactive les services.
