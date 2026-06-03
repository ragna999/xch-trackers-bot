@echo off
setlocal
cd /d "%~dp0.."
pm2.cmd resurrect
