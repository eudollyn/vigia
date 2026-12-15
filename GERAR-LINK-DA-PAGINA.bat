@echo off
rem Gera um link de uso unico para abrir a pagina do Vigia (o anterior deixa de valer).
cd /d "%~dp0"
node scripts\novo-link-pagina.mjs %*
echo.
pause
