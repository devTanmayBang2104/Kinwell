@echo off
cd /d "%~dp0"
node server/local.mjs
if errorlevel 1 pause