<#
.SYNOPSIS
  Lance MLC Centrale en local sur Windows 11, pour une session de travail.
  Rien ne reste actif : PostgreSQL est arrêté à la fin, sauf -KeepPostgres.

.DESCRIPTION
  Séquence : contrôle des prérequis -> démarrage PostgreSQL (Docker) ->
  migrations -> serveur au premier plan. À la sortie (Ctrl+C ou arrêt),
  le serveur s'arrête puis PostgreSQL est arrêté.

  Aucun secret n'est affiché : le fichier d'environnement est lu, jamais échoé.

.PARAMETER EnvFile
  Fichier KEY=VALUE hors du dépôt. Défaut :
  %LOCALAPPDATA%\mlc-centrale\dev.env

.PARAMETER Host
  Adresse d'écoute. Défaut 127.0.0.1. Une valeur non-loopback exige TLS.

.PARAMETER Port
  Port d'écoute. Défaut 8780.

.PARAMETER KeepPostgres
  Laisse PostgreSQL démarré après l'arrêt du serveur.

.PARAMETER PrepareOnly
  Démarre PostgreSQL et applique les migrations, puis rend la main
  (PostgreSQL reste actif) sans lancer le serveur.

.PARAMETER DryRun
  Affiche le plan, ne touche à rien.

.PARAMETER DockerExe
.PARAMETER NpmExe
  Points d'entrée remplaçables (utilisés par les tests).

.EXAMPLE
  pwsh -NoProfile -File scripts\lancer-mlc-centrale.ps1

.EXAMPLE
  pwsh -NoProfile -File scripts\lancer-mlc-centrale.ps1 -Host 0.0.0.0 -Port 8780
#>
[CmdletBinding()]
param(
  [string]$EnvFile = (Join-Path $env:LOCALAPPDATA 'mlc-centrale\dev.env'),
  [Alias('Host')][string]$ListenHost = '127.0.0.1',
  [int]$Port = 8780,
  [switch]$KeepPostgres,
  [switch]$PrepareOnly,
  [switch]$DryRun,
  [string]$DockerExe = 'docker',
  [string]$NpmExe = 'npm',
  [scriptblock]$PortProbe = { param($port) Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue }
)

$ErrorActionPreference = 'Stop'
# Sortie redirigée (pipe, journal) : forcer UTF-8 pour éviter le mélange
# d'encodages. En console, ne rien toucher : la page de codes locale est correcte.
if ([Console]::IsOutputRedirected) { try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { } }
$script:PostgresStarted = $false
$script:InfluxStarted = $false

function Write-Step([string]$Message) { Write-Host "[mlc-centrale] $Message" }
function Write-Failure([string]$Message) {
  Write-Host "[mlc-centrale] ERREUR: $Message" -ForegroundColor Red
  exit 1
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ComposeFile = Join-Path $RepoRoot 'deploy\docker\compose.yaml'
$InfluxComposeFile = Join-Path $RepoRoot 'deploy\docker\compose.influx.yaml'
$TlsKeys = @(
  'MLC_HTTPS_SERVER_CERTIFICATE_FILE',
  'MLC_HTTPS_SERVER_PRIVATE_KEY_FILE',
  'MLC_ENROLLMENT_CA_CERTIFICATE_FILE',
  'MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE'
)
$LoopbackHosts = @('127.0.0.1', '::1', 'localhost')

# --- Préflight : fichier d'environnement -------------------------------------
if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
  Write-Failure "fichier d'environnement absent: $EnvFile (créer un fichier KEY=VALUE hors du dépôt)"
}
$EnvFullPath = (Resolve-Path -LiteralPath $EnvFile).Path
if ($EnvFullPath.StartsWith($RepoRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Failure "le fichier d'environnement ne doit pas être dans le dépôt: $EnvFullPath"
}

$Settings = @{}
foreach ($line in Get-Content -LiteralPath $EnvFullPath) {
  $trimmed = $line.Trim()
  if ($trimmed -eq '' -or $trimmed.StartsWith('#')) { continue }
  $index = $trimmed.IndexOf('=')
  if ($index -lt 1) { continue }
  $Settings[$trimmed.Substring(0, $index).Trim()] = $trimmed.Substring($index + 1).Trim()
}

foreach ($required in @('MLC_DATABASE_URL', 'MLC_OPERATOR_CREDENTIALS_FILE', 'MLC_ARTIFACT_STORAGE_ROOT', 'MLC_POSTGRES_PASSWORD_FILE')) {
  if (-not $Settings.ContainsKey($required) -or [string]::IsNullOrWhiteSpace($Settings[$required])) {
    Write-Failure "clé absente ou vide dans $EnvFullPath : $required"
  }
}

if (-not (Test-Path -LiteralPath $ComposeFile -PathType Leaf)) {
  Write-Failure "compose PostgreSQL absent: $ComposeFile"
}
$InfluxReferenceKeys = @('MLC_INFLUX_ADMIN_PASSWORD_FILE', 'MLC_INFLUX_EVENTS_TOKEN_FILE')
$InfluxMissingKeys = @($InfluxReferenceKeys | Where-Object { -not $Settings.ContainsKey($_) -or [string]::IsNullOrWhiteSpace($Settings[$_]) })
$InfluxConfigured = $InfluxMissingKeys.Count -eq 0
if ($InfluxConfigured -and -not (Test-Path -LiteralPath $InfluxComposeFile -PathType Leaf)) {
  Write-Failure "compose InfluxDB absent: $InfluxComposeFile"
}

# --- Préflight : exposition réseau ------------------------------------------
if ($LoopbackHosts -notcontains $ListenHost) {
  $missingTls = @($TlsKeys | Where-Object { -not $Settings.ContainsKey($_) -or [string]::IsNullOrWhiteSpace($Settings[$_]) })
  if ($missingTls.Count -gt 0) {
    Write-Failure "bind non-loopback ($ListenHost) sans TLS: renseigner $($missingTls -join ', ')"
  }
}
$Protocol = if ($Settings.ContainsKey('MLC_HTTPS_SERVER_CERTIFICATE_FILE')) { 'https' } else { 'http' }

# --- Plan --------------------------------------------------------------------
$ComposeEnv = @{ MLC_POSTGRES_PASSWORD_FILE = $Settings['MLC_POSTGRES_PASSWORD_FILE'] }
Write-Step "dépôt          : $RepoRoot"
Write-Step "environnement  : $EnvFullPath (valeurs non affichées)"
Write-Step "écoute          : ${Protocol}://${ListenHost}:${Port}"
Write-Step "postgres       : docker compose up -d postgres  ($ComposeFile)"
if ($InfluxConfigured) {
  Write-Step 'InfluxDB       : tentative séparée après PostgreSQL ; état conteneur contrôlé, API non vérifiée'
} else {
  Write-Step "InfluxDB       : mode dégradé - InfluxDB non démarré ; références absentes ou incomplètes: $($InfluxMissingKeys -join ', ')"
}
Write-Step "migrations     : npm run db:migrate"
if ($PrepareOnly) {
  Write-Step "serveur        : NON lancé (-PrepareOnly) ; PostgreSQL laissé actif"
} else {
  Write-Step "serveur        : npm start (premier plan, Ctrl+C pour arrêter)"
  if ($KeepPostgres) {
    Write-Step "arrêt          : serveur seulement (-KeepPostgres)"
  } else {
    Write-Step "arrêt          : serveur puis docker compose stop postgres"
  }
}

if ($DryRun) {
  Write-Step 'PLAN SEUL - aucune commande exécutée.'
  exit 0
}

# --- Fonctions ----------------------------------------------------------------
function Invoke-Compose([switch]$WithInflux, [string[]]$Arguments) {
  $previous = $env:MLC_POSTGRES_PASSWORD_FILE
  $previousInfluxAdmin = $env:MLC_INFLUX_ADMIN_PASSWORD_FILE
  $previousInfluxToken = $env:MLC_INFLUX_EVENTS_TOKEN_FILE
  $env:MLC_POSTGRES_PASSWORD_FILE = $Settings['MLC_POSTGRES_PASSWORD_FILE']
  try {
    $composeArguments = @('compose', '-f', $ComposeFile)
    if ($WithInflux) {
      $env:MLC_INFLUX_ADMIN_PASSWORD_FILE = $Settings['MLC_INFLUX_ADMIN_PASSWORD_FILE']
      $env:MLC_INFLUX_EVENTS_TOKEN_FILE = $Settings['MLC_INFLUX_EVENTS_TOKEN_FILE']
      $composeArguments += @('-f', $InfluxComposeFile)
    }
    & $DockerExe @composeArguments @Arguments
    if ($LASTEXITCODE -ne 0) { throw "docker compose $($Arguments -join ' ') a échoué (code $LASTEXITCODE)" }
  } finally {
    $env:MLC_POSTGRES_PASSWORD_FILE = $previous
    $env:MLC_INFLUX_ADMIN_PASSWORD_FILE = $previousInfluxAdmin
    $env:MLC_INFLUX_EVENTS_TOKEN_FILE = $previousInfluxToken
  }
}

function Start-Postgres {
  Write-Step 'démarrage PostgreSQL'
  Invoke-Compose @('up', '-d', 'postgres')
  $script:PostgresStarted = $true
  Write-Step 'attente de la disponibilité PostgreSQL'
  for ($attempt = 1; $attempt -le 40; $attempt++) {
    $state = (& $DockerExe compose -f $ComposeFile ps --format '{{.Health}}' postgres 2>$null) -join ''
    if ($state -match 'healthy') { Write-Step 'PostgreSQL prêt'; return }
    Start-Sleep -Milliseconds 750
  }
  throw 'PostgreSQL non disponible après 30 secondes'
}

function Start-Influx {
  if (-not $InfluxConfigured) { return }
  Write-Step 'tentative de démarrage InfluxDB'
  try {
    Invoke-Compose -WithInflux @('up', '-d', 'influxdb')
  } catch {
    Write-Host '[mlc-centrale] avertissement: mode dégradé - échec de démarrage InfluxDB; Centrale continue.' -ForegroundColor Yellow
    return
  }
  $state = (& $DockerExe compose -f $ComposeFile -f $InfluxComposeFile ps --format '{{.State}}' influxdb 2>$null) -join ''
  if ($state -notmatch 'running') {
    Write-Host '[mlc-centrale] avertissement: mode dégradé - conteneur InfluxDB non actif; Centrale continue.' -ForegroundColor Yellow
    return
  }
  $script:InfluxStarted = $true
  Write-Step 'InfluxDB actif; disponibilité API non vérifiée'
}

function Stop-Postgres {
  if ($KeepPostgres -or $PrepareOnly) { Write-Step 'PostgreSQL laissé actif'; return }
  if ($script:InfluxStarted) {
    Write-Step 'arrêt PostgreSQL et InfluxDB (volumes conservés)'
    try { Invoke-Compose -WithInflux @('stop', 'postgres', 'influxdb') } catch { Write-Host "[mlc-centrale] avertissement: arrêt de la stack incomplet ($($_.Exception.Message))" -ForegroundColor Yellow }
    return
  }
  Write-Step 'arrêt PostgreSQL'
  try { Invoke-Compose @('stop', 'postgres') } catch { Write-Host "[mlc-centrale] avertissement: arrêt PostgreSQL incomplet ($($_.Exception.Message))" -ForegroundColor Yellow }
}

# --- Application des variables pour les processus enfants ---------------------
foreach ($key in $Settings.Keys) { Set-Item -Path "env:$key" -Value $Settings[$key] }
$env:MLC_HTTP_HOST = $ListenHost
# Chemin du fichier que l'interface réécrit (port, planification).
$env:MLC_ENV_FILE = $EnvFile
$env:MLC_HTTP_PORT = "$Port"

try {
  if (-not (Get-Command $DockerExe -ErrorAction SilentlyContinue)) { throw "docker introuvable: $DockerExe" }
  if (-not (Get-Command $NpmExe -ErrorAction SilentlyContinue)) { throw "npm introuvable: $NpmExe" }

  # Un serveur déjà lié au port fait échouer le bind : autant le dire clairement
  # plutôt que laisser remonter une pile Node illisible. Comparer l'adresse :
  # un bind sur 127.0.0.1:8780 ne gêne pas un bind sur 192.168.1.94:8780.
  $busy = & $PortProbe $Port |
    Where-Object { $_.LocalAddress -eq '0.0.0.0' -or $_.LocalAddress -eq '::' -or $_.LocalAddress -eq $ListenHost }
  if ($busy) {
    throw "un serveur écoute déjà sur ${Protocol}://${ListenHost}:${Port} (PID $($busy[0].OwningProcess)). Arrêter cette instance avant de relancer."
  }

  Start-Postgres
  Start-Influx

  Write-Step 'application des migrations'
  & $NpmExe run db:migrate
  if ($LASTEXITCODE -ne 0) { throw "npm run db:migrate a échoué (code $LASTEXITCODE)" }

  if ($PrepareOnly) {
    Write-Step "préparation terminée - lancer le serveur avec : npm start (${Protocol}://${ListenHost}:${Port})"
    exit 0
  }

  do {
    Write-Step "démarrage du serveur sur ${Protocol}://${ListenHost}:${Port} (Ctrl+C pour arrêter)"
    & $NpmExe start
    $exitCode = $LASTEXITCODE
    # 75 = redémarrage demandé depuis l'interface d'administration : on relance
    # sans quitter, sinon le bouton « redémarrer » éteindrait tout, base comprise.
    if ($exitCode -eq 75) {
      Write-Step 'redémarrage demandé - administration'
      Start-Sleep -Seconds 2
      continue
    }
    # 76 = la configuration a changé (port) : le script se relance pour relire
    # dev.env, puisqu'il n'est lu qu'au démarrage.
    if ($exitCode -eq 76) {
      Write-Step 'reconfiguration demandée - rechargement de dev.env'
      $script:PostgresStarted = $false
      Start-Sleep -Seconds 2
      & $PSCommandPath -EnvFile $EnvFile -ListenHost $ListenHost
      exit $LASTEXITCODE
    }
    if ($exitCode -ne 0) {
      Write-Host "[mlc-centrale] le serveur s'est arrêté avec le code $exitCode" -ForegroundColor Yellow
      # Propager l'échec : sinon le lanceur affiche « code 0 » et le .cmd croit
      # que tout s'est bien passé.
      $script:Failed = $true
    }
    break
  } while ($true)
} catch {
  Write-Host "[mlc-centrale] ERREUR: $($_.Exception.Message)" -ForegroundColor Red
  $script:Failed = $true
} finally {
  if ($script:PostgresStarted) { Stop-Postgres }
}

if ($script:Failed) { exit 1 }
Write-Step 'session terminée'
