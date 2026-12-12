@echo off
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 goto python
py -3 server\shared_menu.py
goto done
:python
python server\shared_menu.py
:done
pause
