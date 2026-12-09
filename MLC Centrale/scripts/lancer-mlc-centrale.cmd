@echo off
REM lancer-mlc-centrale.cmd — double-clic : PKI puis demarrage du Central.
REM Aucun terminal a maitriser : une seule question (l'IP LAN), une seule fois.

setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0.."

set "PKI=%LOCALAPPDATA%\mlc-centrale\pki"
set "ENVFILE=%LOCALAPPDATA%\mlc-centrale\dev.env"
set "LOG=%LOCALAPPDATA%\mlc-centrale\lancer.log"

where node >nul 2>&1
if errorlevel 1 (
  echo [ERREUR] Node.js introuvable dans le PATH.
  pause
  exit /b 1
)

if exist "%ENVFILE%" goto haveenv
echo [INFO] Fichier d'environnement absent : %ENVFILE%
echo [INFO] Creez-le d'abord avec MLC_DATABASE_URL, MLC_OPERATOR_CREDENTIALS_FILE,
echo [INFO] MLC_ARTIFACT_STORAGE_ROOT et MLC_POSTGRES_PASSWORD_FILE.
pause
exit /b 1

:haveenv
if exist "%PKI%\server-cert.pem" goto readhost

echo.
echo Aucune PKI detectee. Une seule question, une seule fois.
echo.
set /p IPLAN=Adresse IP LAN de ce poste (ex. 192.168.1.50) : 
if "%IPLAN%"=="" (
  echo [ERREUR] Adresse vide.
  pause
  exit /b 1
)

node scripts\generer-pki-centrale.mjs --ip %IPLAN% --write-env "%ENVFILE%" >>"%LOG%" 2>&1
if errorlevel 1 (
  echo [ERREUR] Generation de la PKI refusee.
  echo          Detail dans : %LOG%
  pause
  exit /b 1
)

echo.
echo [OK] PKI generee et lignes TLS ajoutees a dev.env.
echo [OK] Sauvegardez %PKI%\ca-key.pem : sans elle, plus aucun nouvel enrolement.
echo.
set "LISTEN=%IPLAN%"
goto start

REM Le lanceur force 127.0.0.1 par defaut et ignore MLC_HTTP_HOST du fichier
REM d'environnement : l'adresse d'ecoute doit lui etre passee explicitement.
:readhost
set "LISTEN="
for /f "tokens=1,* delims==" %%A in ('findstr /b /c:"MLC_HTTP_HOST=" "%ENVFILE%"') do set "LISTEN=%%B"
if not defined LISTEN (
  echo.
  echo [ERREUR] MLC_HTTP_HOST absent de dev.env : interface d'ecoute inconnue.
  pause
  exit /b 1
)

:start
echo.
echo [INFO] Ecoute demandee : https://%LISTEN%:8780
echo [INFO] Journal complet : %LOG%
echo.
where pwsh >nul 2>&1
if errorlevel 1 (
  echo [ERREUR] PowerShell 7 introuvable : installer pwsh 7.
  pause
  exit /b 1
)
pwsh -NoProfile -File scripts\lancer-mlc-centrale.ps1 -ListenHost %LISTEN% >>"%LOG%" 2>&1
set "CODE=%ERRORLEVEL%"
echo.
echo [INFO] Serveur arrete (code %CODE%). Journal : %LOG%

REM 0 = arret normal. 3221225786 = Ctrl+C. Tout autre code = echec reel.
if "%CODE%"=="0" goto done
if "%CODE%"=="3221225786" goto done
echo [ERREUR] Demarrage en echec : ouvrir le journal ci-dessus.

:done
pause
