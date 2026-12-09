@echo off
cd /d "%~dp0"

echo Lancement de l'editeur...
start http://localhost:5500
node editor-server.js

pause
