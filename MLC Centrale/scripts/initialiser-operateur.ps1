<#
.SYNOPSIS
  Initialise ou remplace le compte opérateur local de MLC Centrale.

.DESCRIPTION
  Demande deux fois le mot de passe, sans l'afficher ni le placer dans
  l'historique PowerShell. Le hash est ensuite écrit par le script Node dans
  le fichier externe operator.json.

  -PasswordInputFile est réservé aux tests automatisés : ce fichier externe
  contient exactement les deux saisies, une par ligne, et ne doit jamais être
  utilisé pour une recette manuelle.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[^\x00-\x1f\x7f]{1,64}$')]
  [string]$Login,
  [string]$CredentialsFile = (Join-Path $env:LOCALAPPDATA 'mlc-centrale\secrets\operator.json'),
  [string]$NodeExe = 'node',
  [string]$PasswordInputFile
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Initializer = Join-Path $RepoRoot 'scripts\initialize-operator-credentials.mjs'

if (-not (Test-Path -LiteralPath $Initializer -PathType Leaf)) {
  Write-Error "Initialiseur Node introuvable."
  exit 1
}

$env:MLC_OPERATOR_CREDENTIALS_FILE = $CredentialsFile

if ($PasswordInputFile) {
  if (-not (Test-Path -LiteralPath $PasswordInputFile -PathType Leaf)) {
    Write-Error 'Fichier de saisies de test absent.'
    exit 2
  }
  $payload = [System.IO.File]::ReadAllText((Resolve-Path -LiteralPath $PasswordInputFile).Path)
} else {
  $password = Read-Host 'Mot de passe opérateur' -AsSecureString
  $confirmation = Read-Host 'Confirmer le mot de passe' -AsSecureString
  $passwordBstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($password)
  $confirmationBstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($confirmation)
  try {
    $payload = "{0}`n{1}" -f `
      [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordBstr), `
      [Runtime.InteropServices.Marshal]::PtrToStringBSTR($confirmationBstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordBstr)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($confirmationBstr)
  }
}

try {
  $payload = $payload.TrimEnd("`r", "`n")
  $payload | & $NodeExe $Initializer $Login
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Write-Host '[mlc-centrale] Compte opérateur initialisé.'
} finally {
  Remove-Item Env:MLC_OPERATOR_CREDENTIALS_FILE -ErrorAction SilentlyContinue
  Remove-Variable payload -ErrorAction SilentlyContinue
}
