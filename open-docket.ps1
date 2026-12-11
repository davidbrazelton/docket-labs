# Opens Docket in its own window, like an app, so Docket's own Start menu entry is the only one anybody needs:
# it starts Docket and gives it a window of its own, with no browser tabs or address bar. Chrome, Edge, Brave and
# Vivaldi do that with --app, so the default browser opens it that way when it is one of them, in one set profile so
# the window always has the app ID the Start menu Docket.lnk carries (app-window.ps1). Any other default
# browser (Firefox, say) gets a normal tab in that same browser: never a browser the person does not use, which on a
# new computer may first show its own welcome screens.
# -Print says what it would run instead of running it (for tests and for checking a computer by hand).
param([int]$Port = 4400, [switch]$Print)
$url = "http://localhost:$Port"
. "$PSScriptRoot\app-window.ps1"

$browser = DocketAppBrowser
if ($browser) { $appArgs = "--app=$url", "--profile-directory=`"$(BrowserProfile (BrowserUserData $browser))`"" }
if ($Print) { if ($browser) { "$browser $($appArgs -join ' ')" } else { $url }; return }
if ($browser) { Start-Process -FilePath $browser -ArgumentList $appArgs } else { Start-Process $url }
