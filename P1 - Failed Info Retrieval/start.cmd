:; # Failed Product Information Retrieval launcher: detects the operating system and starts the matching server.
:; #   Windows: double-click start.cmd, or run  .\start.cmd   -> server.ps1 (Windows PowerShell)
:; #   macOS:   run  sh start.cmd                             -> server.pl  (the Perl that ships with macOS)
:; # Options such as  -Port 5081  are passed through to the server.
:; # cmd.exe treats the lines that start with a colon as labels and skips them; sh runs them and exits before the
:; # Windows section. Each shell line ends in # so it still runs if this file gets Windows (CRLF) line endings.
:; cd "$(dirname "$0")" || exit 1 #
:; os="$(uname -s)" #
:; case "$os" in Darwin|Linux) exec perl ./server.pl "$@" ;; MINGW*|MSYS*|CYGWIN*) exec powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./server.ps1 "$@" ;; esac #
:; echo "Unsupported operating system: $os. Start server.ps1 (Windows) or server.pl (macOS) directly." >&2 #
:; exit 1 #
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" %*
exit /b %ERRORLEVEL%
