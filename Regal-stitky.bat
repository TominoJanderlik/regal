@echo off
rem Regal - tlac stitkov polic na Brother QL-700 bez okna tlace (Microsoft Edge)
rem Prve spustenie: otvori sa normalne okno tlace. Vyber Brother QL-700, papier 62 mm,
rem   okraje Ziadne a vytlac. Potom okno zatvor.
rem Dalsie spustenia: tlacidlo Tlacit vytlaci stitky hned, bez okna.
rem Znova nastavit tlaciaren: spusti "Regal-stitky.bat nastavit".

set "PROFIL=%LOCALAPPDATA%\Regal-tlac"
set "STRANKA=https://tominojanderlik.github.io/regal/stitky.html"

if /i "%~1"=="nastavit" del "%PROFIL%\nastavene.txt" 2>nul

if not exist "%PROFIL%\nastavene.txt" (
  if not exist "%PROFIL%" mkdir "%PROFIL%"
  echo nastavene> "%PROFIL%\nastavene.txt"
  start "" msedge --user-data-dir="%PROFIL%" --no-first-run --app="%STRANKA%?nastavenie=1"
  exit /b
)

start "" msedge --user-data-dir="%PROFIL%" --no-first-run --kiosk-printing --app="%STRANKA%"
